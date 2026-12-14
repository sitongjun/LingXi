/*
 * LingXi_STM32 —— 灵犀居家管家 STM32 家居主控
 * M1：通过 USART3 与 DNESP32S3 通信，接收大模型下发的控制命令
 * M2：DHT11 温湿度采集、超阈值自动报警、3.5 寸彩屏状态面板
 * M2+：光敏自动调光、USART1 同协议对接电脑桥接服务（微信小程序）
 */
#include "system.h"
#include "SysTick.h"
#include "bsp.h"
#include "link.h"
#include "esp01.h"
#include "home.h"
#include "lcd.h"
#include "ui.h"
#include "light.h"
#include <stdio.h>

static link_frame_t rx_frame[LINK_PORTS];   /* 每个端口 2KB 缓冲，放在全局区避免栈溢出 */

int main(void)
{
	u16 lcd_id;
	u8 p;

	SysTick_Init(72);
	bsp_init();
	link_init(115200);
	esp01_init();
	lcd_id = lcd_init();
	home_init();
	ui_init();

	printf("\r\n=== LingXi_STM32 M2+ ===\r\n");
	printf("link: USART3 PB10/PB11 (ESP32) + USART1 (PC bridge) 115200, LCD ID 0x%04X\r\n", lcd_id);
	probe_i2c_scan();
	BEEP = 1; delay_ms(80); BEEP = 0;

	while (1)
	{
		for (p = 0; p < LINK_PORTS; p++)
			while (link_poll(p, &rx_frame[p]))
				home_handle_frame(p, &rx_frame[p]);
		home_tick();
		esp01_tick();
		ui_tick();
	}
}
