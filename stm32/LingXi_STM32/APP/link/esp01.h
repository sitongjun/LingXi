#ifndef _ESP01_H
#define _ESP01_H

#include "system.h"

/*
 * ESP-01 / ESP8266 WiFi 模块驱动（UART4：PC10 TX / PC11 RX，115200 8N1）
 * 独立于 USART1（电脑调试/桥接）和 USART3（DNESP32S3 语音终端），互不冲突。
 *
 * 接线（3.3V 供电，切勿接 5V）：
 *   STM32 PC10 (UART4_TX) -> ESP-01 RX
 *   STM32 PC11 (UART4_RX) <- ESP-01 TX
 *   STM32 3V3             -> ESP-01 VCC (+ CH_PD/EN)
 *   STM32 GND             -> ESP-01 GND
 */

/* 热点名称和密码放在 wifi_config.h（不提交到 git）；
 * 第一次使用：复制 wifi_config.example.h 为 wifi_config.h 再填写 */
#include "wifi_config.h"
#define ESP_MQTT_HOST   "broker.emqx.io"
#define ESP_MQTT_HOST_ALT "broker-cn.emqx.io"   /* 首选连不上时轮换 */
#define ESP_MQTT_PORT   1883
#define ESP_TOPIC_PUB   "lingxi/sitong_2026/telemetry"
#define ESP_TOPIC_SUB   "lingxi/sitong_2026/cmd"

void esp01_init(void);
void esp01_tick(void);
u8   esp01_ready(void);        /* 收到过 ESP-01 的 AT 应答 */
u8   esp01_mqtt_online(void);  /* 已连上 EMQX */
u8   esp01_wifi_ok(void);      /* 已连上热点 */

#endif
