#ifndef _LIGHT_H
#define _LIGHT_H

#include "system.h"

/*
 * 板载光敏电阻：PF8 -> ADC3_IN6
 * 普中板电路为光越强阻值越小、ADC 读数越小；light_percent() 已换算成
 * 0（全暗）~ 100（很亮）的环境亮度。
 */
void light_init(void);
u16  light_raw(void);                  /* 16 次平均后的 12 位原始值 0~4095 */
u8   light_percent(u16 raw);           /* 原始值 -> 环境亮度百分比 */

/* 开机探测板载 I2C 总线（PB6 SCL / PB7 SDA）上的器件，打印到调试串口 */
void probe_i2c_scan(void);

#endif
