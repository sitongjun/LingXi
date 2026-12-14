#include "light.h"
#include "SysTick.h"
#include <stdio.h>

/* 标定端点：实测后可调整（原始值越小越亮） */
#define LIGHT_RAW_BRIGHT   200
#define LIGHT_RAW_DARK     3900

void light_init(void)
{
	GPIO_InitTypeDef gpio;
	ADC_InitTypeDef adc;

	RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOF | RCC_APB2Periph_ADC3, ENABLE);
	RCC_ADCCLKConfig(RCC_PCLK2_Div6);          /* 72MHz / 6 = 12MHz，不超过 14MHz */

	gpio.GPIO_Pin = GPIO_Pin_8;
	gpio.GPIO_Mode = GPIO_Mode_AIN;
	gpio.GPIO_Speed = GPIO_Speed_50MHz;
	GPIO_Init(GPIOF, &gpio);

	ADC_DeInit(ADC3);
	adc.ADC_Mode = ADC_Mode_Independent;
	adc.ADC_ScanConvMode = DISABLE;
	adc.ADC_ContinuousConvMode = DISABLE;
	adc.ADC_ExternalTrigConv = ADC_ExternalTrigConv_None;
	adc.ADC_DataAlign = ADC_DataAlign_Right;
	adc.ADC_NbrOfChannel = 1;
	ADC_Init(ADC3, &adc);
	ADC_Cmd(ADC3, ENABLE);

	ADC_ResetCalibration(ADC3);
	while (ADC_GetResetCalibrationStatus(ADC3));
	ADC_StartCalibration(ADC3);
	while (ADC_GetCalibrationStatus(ADC3));
	ADC_RegularChannelConfig(ADC3, ADC_Channel_6, 1, ADC_SampleTime_239Cycles5);
}

u16 light_raw(void)
{
	u32 sum = 0;
	u8 i;
	for (i = 0; i < 16; i++)
	{
		ADC_SoftwareStartConvCmd(ADC3, ENABLE);
		while (!ADC_GetFlagStatus(ADC3, ADC_FLAG_EOC));
		sum += ADC_GetConversionValue(ADC3);
	}
	return (u16)(sum / 16);
}

u8 light_percent(u16 raw)
{
	if (raw <= LIGHT_RAW_BRIGHT) return 100;
	if (raw >= LIGHT_RAW_DARK) return 0;
	return (u8)((u32)(LIGHT_RAW_DARK - raw) * 100 / (LIGHT_RAW_DARK - LIGHT_RAW_BRIGHT));
}

/* ---------------- I2C 探测（软件模拟，仅开机使用一次） ---------------- */

#define SCL_H()  GPIO_SetBits(GPIOB, GPIO_Pin_6)
#define SCL_L()  GPIO_ResetBits(GPIOB, GPIO_Pin_6)
#define SDA_H()  GPIO_SetBits(GPIOB, GPIO_Pin_7)
#define SDA_L()  GPIO_ResetBits(GPIOB, GPIO_Pin_7)
#define SDA_IN() GPIO_ReadInputDataBit(GPIOB, GPIO_Pin_7)

static void i2c_start(void) { SDA_H(); SCL_H(); delay_us(5); SDA_L(); delay_us(5); SCL_L(); }
static void i2c_stop(void)  { SCL_L(); SDA_L(); delay_us(5); SCL_H(); delay_us(5); SDA_H(); delay_us(5); }

/* 发送一个字节，返回 1 表示收到 ACK */
static u8 i2c_write(u8 b)
{
	u8 i, ack;
	for (i = 0; i < 8; i++)
	{
		if (b & 0x80) SDA_H(); else SDA_L();
		b <<= 1;
		delay_us(3); SCL_H(); delay_us(5); SCL_L(); delay_us(2);
	}
	SDA_H(); delay_us(3);
	SCL_H(); delay_us(3);
	ack = !SDA_IN();
	delay_us(2);
	SCL_L();
	return ack;
}

static const char *i2c_name(u8 a)
{
	if (a >= 0x50 && a <= 0x57) return "AT24Cxx EEPROM";
	if (a == 0x68 || a == 0x69) return "MPU6050 6-axis";
	if (a == 0x1E) return "HMC5883 compass";
	if (a == 0x76 || a == 0x77) return "BMP/BME280";
	return "unknown";
}

void probe_i2c_scan(void)
{
	GPIO_InitTypeDef gpio;
	u8 a, found = 0;

	RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOB, ENABLE);
	gpio.GPIO_Pin = GPIO_Pin_6 | GPIO_Pin_7;
	gpio.GPIO_Mode = GPIO_Mode_Out_OD;
	gpio.GPIO_Speed = GPIO_Speed_50MHz;
	GPIO_Init(GPIOB, &gpio);
	SCL_H(); SDA_H();
	delay_us(10);

	printf("[PROBE] I2C PB6/PB7 scan:");
	for (a = 0x08; a < 0x78; a++)
	{
		u8 ack;
		i2c_start();
		ack = i2c_write((u8)(a << 1));
		i2c_stop();
		if (ack)
		{
			printf(" 0x%02X(%s)", a, i2c_name(a));
			found++;
		}
	}
	printf(found ? "\r\n" : " none\r\n");
}
