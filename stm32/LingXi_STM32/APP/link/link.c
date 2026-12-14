#include "link.h"
#include "bsp.h"

#define RX_BUF_SIZE       2048
#define FRAME_TIMEOUT_MS  50          /* 帧内字节间隔超时，超时则丢弃半帧 */

typedef struct {
	USART_TypeDef *usart;
	volatile u8    buf[RX_BUF_SIZE];
	volatile u16   head, tail;
	/* 解析状态 */
	u8  state;
	u16 idx, crc_rx;
	u32 last_ms;
} link_port_t;

static link_port_t ports[LINK_PORTS];
static u32 crc_errors = 0;

static void port_irq(link_port_t *p)
{
	/* 读 SR 再读 DR 可同时清除 RXNE 与 ORE */
	if (p->usart->SR & (USART_FLAG_RXNE | USART_FLAG_ORE))
	{
		u8 c = (u8)p->usart->DR;
		u16 next = (u16)((p->head + 1) % RX_BUF_SIZE);
		if (next != p->tail)
		{
			p->buf[p->head] = c;
			p->head = next;
		}
	}
}

void USART3_IRQHandler(void) { port_irq(&ports[LINK_ESP]); }
void USART1_IRQHandler(void) { port_irq(&ports[LINK_PC]); }

static void enable_rx_irq(USART_TypeDef *u, u8 irqn)
{
	NVIC_InitTypeDef nvic;
	USART_ITConfig(u, USART_IT_RXNE, ENABLE);
	nvic.NVIC_IRQChannel = irqn;
	nvic.NVIC_IRQChannelPreemptionPriority = 1;
	nvic.NVIC_IRQChannelSubPriority = 0;
	nvic.NVIC_IRQChannelCmd = ENABLE;
	NVIC_Init(&nvic);
}

void link_init(u32 baud)
{
	GPIO_InitTypeDef gpio;
	USART_InitTypeDef us;

	ports[LINK_ESP].usart = USART3;
	ports[LINK_PC].usart = USART1;

	/* USART3：PB10 TX / PB11 RX */
	RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOB, ENABLE);
	RCC_APB1PeriphClockCmd(RCC_APB1Periph_USART3, ENABLE);
	gpio.GPIO_Pin = GPIO_Pin_10;
	gpio.GPIO_Mode = GPIO_Mode_AF_PP;
	gpio.GPIO_Speed = GPIO_Speed_50MHz;
	GPIO_Init(GPIOB, &gpio);
	gpio.GPIO_Pin = GPIO_Pin_11;
	gpio.GPIO_Mode = GPIO_Mode_IPU;
	GPIO_Init(GPIOB, &gpio);

	USART_StructInit(&us);
	us.USART_BaudRate = baud;
	us.USART_Mode = USART_Mode_Tx | USART_Mode_Rx;
	USART_Init(USART3, &us);
	enable_rx_irq(USART3, USART3_IRQn);
	USART_Cmd(USART3, ENABLE);

	/* USART1 已在 bsp 中初始化（调试打印），这里只打开接收中断 */
	enable_rx_irq(USART1, USART1_IRQn);
}

u16 link_crc16(u16 crc, const u8 *d, u16 n)
{
	u8 i;
	while (n--)
	{
		crc ^= (u16)(*d++) << 8;
		for (i = 0; i < 8; i++)
			crc = (crc & 0x8000) ? (u16)((crc << 1) ^ 0x1021) : (u16)(crc << 1);
	}
	return crc;
}

u32 link_crc_errors(void)
{
	return crc_errors;
}

static void uart_put(USART_TypeDef *u, u8 c)
{
	while (USART_GetFlagStatus(u, USART_FLAG_TXE) == RESET);
	USART_SendData(u, c);
}

void link_send(u8 port, u8 cmd, u8 seq, const u8 *data, u16 len)
{
	USART_TypeDef *u;
	u8 hdr[4];
	u16 crc, i;

	if (port >= LINK_PORTS) return;
	u = ports[port].usart;
	hdr[0] = (u8)(len & 0xFF);
	hdr[1] = (u8)(len >> 8);
	hdr[2] = cmd;
	hdr[3] = seq;
	crc = link_crc16(0xFFFF, hdr, 4);
	crc = link_crc16(crc, data, len);

	uart_put(u, 0xAA);
	uart_put(u, 0x55);
	for (i = 0; i < 4; i++) uart_put(u, hdr[i]);
	for (i = 0; i < len; i++) uart_put(u, data[i]);
	uart_put(u, (u8)(crc & 0xFF));
	uart_put(u, (u8)(crc >> 8));
}

/* 帧解析状态机 */
enum { S_H0, S_H1, S_LEN0, S_LEN1, S_CMD, S_SEQ, S_DATA, S_CRC0, S_CRC1 };

u8 link_poll(u8 port, link_frame_t *f)
{
	link_port_t *p;
	u8 c, hdr[4];

	if (port >= LINK_PORTS) return 0;
	p = &ports[port];
	if (p->state != S_H0 && millis() - p->last_ms > FRAME_TIMEOUT_MS)
		p->state = S_H0;

	while (p->tail != p->head)
	{
		c = p->buf[p->tail];
		p->tail = (u16)((p->tail + 1) % RX_BUF_SIZE);
		p->last_ms = millis();

		switch (p->state)
		{
		case S_H0:   if (c == 0xAA) p->state = S_H1; break;
		case S_H1:   p->state = (c == 0x55) ? S_LEN0 : (c == 0xAA ? S_H1 : S_H0); break;
		case S_LEN0: f->len = c; p->state = S_LEN1; break;
		case S_LEN1:
			f->len |= (u16)c << 8;
			p->state = (f->len > LINK_MAX_PAYLOAD) ? S_H0 : S_CMD;
			break;
		case S_CMD:  f->cmd = c; p->state = S_SEQ; break;
		case S_SEQ:
			f->seq = c; p->idx = 0;
			p->state = f->len ? S_DATA : S_CRC0;
			break;
		case S_DATA:
			f->data[p->idx++] = c;
			if (p->idx >= f->len) p->state = S_CRC0;
			break;
		case S_CRC0: p->crc_rx = c; p->state = S_CRC1; break;
		case S_CRC1:
			p->crc_rx |= (u16)c << 8;
			p->state = S_H0;
			hdr[0] = (u8)(f->len & 0xFF); hdr[1] = (u8)(f->len >> 8);
			hdr[2] = f->cmd; hdr[3] = f->seq;
			if (link_crc16(link_crc16(0xFFFF, hdr, 4), f->data, f->len) == p->crc_rx)
				return 1;
			crc_errors++;
			break;
		}
	}
	return 0;
}
