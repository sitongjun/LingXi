#include "esp01.h"
#include "bsp.h"
#include "home.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define ESP_RX_SIZE  512

static volatile u8  rx_buf[ESP_RX_SIZE];
static volatile u16 rx_head = 0, rx_tail = 0;

static char line_buf[256];
static u16  line_len = 0;

enum {
	ST_PROBE = 0,
	ST_ATE0,
	ST_CWMODE,
	ST_CWJAP,
	ST_MQTTCLEAN,
	ST_MQTTCFG,
	ST_MQTTCONN,
	ST_MQTTSUB,
	ST_ONLINE,
};

static u8  state = ST_PROBE;
static u8  at_seen = 0;
static u8  mqtt_ok = 0;
static u32 state_ms = 0;
static u32 pub_ms = 0;
static u32 rx_bytes = 0;
static u32 cur_baud = 115200;

/* 公共 EMQX 节点：首选连不上时轮换下一个 */
static const char *const mqtt_hosts[] = { ESP_MQTT_HOST, ESP_MQTT_HOST_ALT };
#define MQTT_HOST_NUM  (sizeof(mqtt_hosts) / sizeof(mqtt_hosts[0]))
static u8   host_idx = 0;
static char client_id[24];

/* 各步骤等待应答的超时：连热点、连 MQTT 都可能要十几秒 */
static u32 state_timeout(u8 st)
{
	if (st == ST_CWJAP)    return 25000;
	if (st == ST_MQTTCONN) return 30000;
	return 8000;
}

void UART4_IRQHandler(void)
{
	if (UART4->SR & (USART_FLAG_RXNE | USART_FLAG_ORE))
	{
		u8 c = (u8)UART4->DR;
		u16 next = (u16)((rx_head + 1) % ESP_RX_SIZE);
		rx_bytes++;
		if (next != rx_tail)
		{
			rx_buf[rx_head] = c;
			rx_head = next;
		}
	}
}

static char pub_buf[192];
static u16  pub_len = 0;
static u8   pub_wait = 0;
static u8   pub_soon = 0;
static u32  soon_at = 0;
static u16  pub_ok = 0, pub_fail = 0, pub_busy = 0, pub_noprompt = 0;   /* 每 10s 打印一次上报统计 */
static u32  stat_ms = 0;
#define PUB_PERIOD_MS  1000           /* 常规上报周期 */

static void uart4_puts(const char *s)
{
	while (*s)
	{
		while (USART_GetFlagStatus(UART4, USART_FLAG_TXE) == RESET);
		USART_SendData(UART4, (u8)*s++);
	}
}

static void send_cmd(const char *cmd)
{
	printf("[ESP01 s=%u] -> %s\r\n", state, cmd);
	uart4_puts(cmd);
	uart4_puts("\r\n");
	state_ms = millis();
}

static void set_uart4_baud(u32 baud)
{
	USART_InitTypeDef us;
	USART_Cmd(UART4, DISABLE);
	USART_StructInit(&us);
	us.USART_BaudRate = baud;
	us.USART_Mode = USART_Mode_Tx | USART_Mode_Rx;
	USART_Init(UART4, &us);
	USART_Cmd(UART4, ENABLE);
	cur_baud = baud;
}

void esp01_init(void)
{
	GPIO_InitTypeDef gpio;
	USART_InitTypeDef us;
	NVIC_InitTypeDef nvic;

	RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOC, ENABLE);
	RCC_APB1PeriphClockCmd(RCC_APB1Periph_UART4, ENABLE);

	gpio.GPIO_Pin = GPIO_Pin_10;
	gpio.GPIO_Mode = GPIO_Mode_AF_PP;
	gpio.GPIO_Speed = GPIO_Speed_50MHz;
	GPIO_Init(GPIOC, &gpio);

	gpio.GPIO_Pin = GPIO_Pin_11;
	gpio.GPIO_Mode = GPIO_Mode_IPU;
	GPIO_Init(GPIOC, &gpio);

	USART_StructInit(&us);
	us.USART_BaudRate = 115200;
	us.USART_Mode = USART_Mode_Tx | USART_Mode_Rx;
	USART_Init(UART4, &us);
	USART_ITConfig(UART4, USART_IT_RXNE, ENABLE);

	nvic.NVIC_IRQChannel = UART4_IRQn;
	nvic.NVIC_IRQChannelPreemptionPriority = 2;
	nvic.NVIC_IRQChannelSubPriority = 1;
	nvic.NVIC_IRQChannelCmd = ENABLE;
	NVIC_Init(&nvic);
	USART_Cmd(UART4, ENABLE);

	{
		/* 芯片 96 位唯一 ID 折叠成 32 位，避免公共服务器上客户端 ID 撞号 */
		const u32 *uid = (const u32 *)0x1FFFF7E8;
		snprintf(client_id, sizeof(client_id), "lingxi_%08lX", (unsigned long)(uid[0] ^ uid[1] ^ uid[2]));
	}
	state = ST_PROBE;
	send_cmd("AT");
}

static u8 wifi_ok = 0;

static void send_mqtt_cfg(void)
{
	char cmd[128];
	snprintf(cmd, sizeof(cmd), "AT+MQTTUSERCFG=0,1,\"%s\",\"\",\"\",0,0,\"\"", client_id);
	send_cmd(cmd);
}

/* 清理旧 MQTT 连接后重新配置并连接（MQTTCLEAN 返回 OK 或 ERROR 都继续） */
static void mqtt_restart(void)
{
	mqtt_ok = 0;
	pub_wait = 0;
	state = ST_MQTTCLEAN;
	send_cmd("AT+MQTTCLEAN=0");
}

static void mqtt_connect(void)
{
	char cmd[128];
	state = ST_MQTTCONN;
	printf("[ESP01] connecting EMQX %s:%d as %s\r\n", mqtt_hosts[host_idx], ESP_MQTT_PORT, client_id);
	snprintf(cmd, sizeof(cmd), "AT+MQTTCONN=0,\"%s\",%d,0", mqtt_hosts[host_idx], ESP_MQTT_PORT);
	send_cmd(cmd);
}

static void mqtt_conn_failed(const char *why)
{
	printf("[ESP01] EMQX %s failed (%s), try next broker\r\n", mqtt_hosts[host_idx], why);
	host_idx = (u8)((host_idx + 1) % MQTT_HOST_NUM);
	mqtt_restart();
}

/* 解析 +MQTTSUBRECV:0,"lingxi/home/cmd",len,{"id":1,"v":1} */
static void handle_mqtt_msg(const char *line)
{
	const char *p = strchr(line, '{');
	const char *pid, *pv;
	u8 id;
	s16 val;
	if (!p) return;
	pid = strstr(p, "\"id\":");
	pv = strstr(p, "\"v\":");
	if (!pid || !pv) return;
	id = (u8)atoi(pid + 5);
	val = (s16)atoi(pv + 4);
	home_set_remote(id, val);
	pub_soon = 1;                       /* 灯光 50ms 内生效，稍等后立刻上报一次，让小程序马上看到结果 */
	soon_at = millis();
	printf("[ESP01] MQTT cmd id=%u val=%d\r\n", id, val);
}

static void handle_line(const char *line)
{
	if (!*line) return;
	if (strncmp(line, "+MQTTSUBRECV:", 13) == 0)
	{
		handle_mqtt_msg(line);
		return;
	}
	if (state != ST_ONLINE || strstr(line, "ERROR") || strstr(line, "FAIL") || strstr(line, "DISCONN"))
		printf("[ESP01 s=%u] <- %s\r\n", state, line);
	if (strncmp(line, "+MQTTPUB:", 9) == 0)
	{
		if (strstr(line, "OK")) pub_ok++; else pub_fail++;
		return;
	}
	if (strstr(line, "busy")) { if (state == ST_ONLINE) pub_busy++; return; }   /* 模块忙，等它把上一条做完 */
	if (strncmp(line, "+MQTTCONNECTED:", 15) == 0) return; /* 以 MQTTCONN 的 OK 为准 */
	if (strstr(line, "MQTTDISCONNECTED"))
	{
		if (state == ST_ONLINE)
		{
			printf("[ESP01] EMQX disconnected, reconnecting\r\n");
			mqtt_restart();
		}
		return;
	}
	if (strcmp(line, "ERROR") == 0 || strstr(line, "FAIL"))
	{
		if (state == ST_MQTTCLEAN)      { state = ST_MQTTCFG; send_mqtt_cfg(); }
		else if (state == ST_MQTTCONN)  mqtt_conn_failed("ERROR");
		else if (state == ST_MQTTSUB)   { state = ST_ONLINE; mqtt_ok = 1; printf("[ESP01] EMQX connected (sub kept)\r\n"); }
		else if (state == ST_CWJAP)     { state_ms = millis() - state_timeout(ST_CWJAP) + 3000; } /* 3s 后重试 */
		return;
	}
	if (strcmp(line, "OK") == 0)
	{
		if (!at_seen)
		{
			at_seen = 1;
			printf("[ESP01] AT ready on UART4 (PC10/PC11)\r\n");
		}
		if (state == ST_PROBE)
		{
			state = ST_ATE0; send_cmd("ATE0");
		}
		else if (state == ST_ATE0)   { state = ST_CWMODE;  send_cmd("AT+CWMODE=1"); }
		else if (state == ST_CWMODE) {
			char cmd[128];
			state = ST_CWJAP;
			snprintf(cmd, sizeof(cmd), "AT+CWJAP=\"%s\",\"%s\"", ESP_WIFI_SSID, ESP_WIFI_PASS);
			send_cmd(cmd);
		}
		else if (state == ST_CWJAP)     { wifi_ok = 1; mqtt_restart(); }
		else if (state == ST_MQTTCLEAN) { state = ST_MQTTCFG; send_mqtt_cfg(); }
		else if (state == ST_MQTTCFG)   mqtt_connect();
		else if (state == ST_MQTTCONN) {
			char cmd[96];
			state = ST_MQTTSUB;
			snprintf(cmd, sizeof(cmd), "AT+MQTTSUB=0,\"%s\",1", ESP_TOPIC_SUB);
			send_cmd(cmd);
		}
		else if (state == ST_MQTTSUB) {
			state = ST_ONLINE;
			mqtt_ok = 1;
			printf("[ESP01] EMQX connected: %s\r\n", mqtt_hosts[host_idx]);
		}
	}
	else if (strstr(line, "WIFI DISCONNECT") && state > ST_CWJAP)
	{
		wifi_ok = 0;
	}
	else if (strstr(line, "WIFI GOT IP"))
	{
		wifi_ok = 1;
	}
}

void esp01_tick(void)
{
	u32 now = millis();
	while (rx_tail != rx_head)
	{
		char c = (char)rx_buf[rx_tail];
		rx_tail = (u16)((rx_tail + 1) % ESP_RX_SIZE);
		if (c == '>' && pub_wait)
		{
			pub_wait = 0;
			uart4_puts(pub_buf);
			continue;
		}
		if (c == '\r') continue;
		if (c == '\n')
		{
			line_buf[line_len] = '\0';
			handle_line(line_buf);
			line_len = 0;
		}
		else if (line_len + 1 < sizeof(line_buf))
		{
			line_buf[line_len++] = c;
		}
	}

	now = millis();
	if (!at_seen && now - state_ms >= 5000)
	{
		printf("[ESP01] probing... baud=%lu rx_bytes=%lu\r\n", (unsigned long)cur_baud, (unsigned long)rx_bytes);
		set_uart4_baud(cur_baud == 115200 ? 9600 : 115200);
		send_cmd("AT");
	}
	else if (at_seen && state != ST_ONLINE && now - state_ms >= state_timeout(state))
	{
		if (state == ST_MQTTCONN)
			mqtt_conn_failed("timeout");
		else if (state >= ST_MQTTCLEAN && wifi_ok)
			mqtt_restart();
		else
		{
			/* 连热点或前面的步骤超时，退回重新探测 */
			wifi_ok = 0;
			state = ST_PROBE;
			send_cmd("AT");
		}
	}

	if (mqtt_ok && !pub_wait && ((pub_soon && now - soon_at >= 120) || now - pub_ms >= PUB_PERIOD_MS))
	{
		char cmd[96];
		const home_env_t *e = home_env();
		pub_ms = now;
		pub_soon = 0;
		pub_len = (u16)snprintf(pub_buf, sizeof(pub_buf),
		         "{\"temp\":%d.%d,\"humi\":%u,\"ok\":%u,\"amb\":%u,\"br\":%u,\"au\":%d,\"lv\":%d,\"l1\":%d,\"l2\":%d,\"al\":%d}",
		         e->temp_x10 / 10, (e->temp_x10 < 0 ? -e->temp_x10 : e->temp_x10) % 10,
		         e->humi, e->sensor_ok, e->ambient, e->brightness,
		         home_value("auto_light"), home_value("light_level"),
		         home_value("living_light"), home_value("bedroom_light"), home_value("alarm"));
		snprintf(cmd, sizeof(cmd), "AT+MQTTPUBRAW=0,\"%s\",%u,0,0", ESP_TOPIC_PUB, pub_len);
		pub_wait = 1;
		uart4_puts(cmd);
		uart4_puts("\r\n");
	}
	else if (pub_wait && now - pub_ms >= 2000)
	{
		pub_wait = 0;
		pub_noprompt++;
	}

	if (mqtt_ok && now - stat_ms >= 10000)
	{
		stat_ms = now;
		printf("[ESP01] pub ok=%u fail=%u busy=%u noprompt=%u (10s)\r\n", pub_ok, pub_fail, pub_busy, pub_noprompt);
		pub_ok = pub_fail = pub_busy = pub_noprompt = 0;
	}
}

u8 esp01_ready(void)       { return at_seen; }
u8 esp01_mqtt_online(void) { return mqtt_ok; }
u8 esp01_wifi_ok(void)     { return wifi_ok; }
