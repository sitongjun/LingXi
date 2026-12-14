-- 灵犀居家安全管家 MySQL 数据库表结构（对应 2026 大作业第 5 条要求）
CREATE DATABASE IF NOT EXISTS lingxi DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE lingxi;

-- 用户信息与个性化安全阈值表
CREATE TABLE IF NOT EXISTS user_info (
  id           INT PRIMARY KEY AUTO_INCREMENT,
  home_name    VARCHAR(64) NOT NULL DEFAULT '温暖的家',
  contact_name VARCHAR(64) NOT NULL DEFAULT '',
  phone        VARCHAR(32) NOT NULL DEFAULT '',
  large_text   TINYINT(1)  NOT NULL DEFAULT 0,
  temp_limit   INT         NOT NULL DEFAULT 30,
  humi_limit   INT         NOT NULL DEFAULT 70,
  updated_at   TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

INSERT INTO user_info (id, home_name, temp_limit, humi_limit)
VALUES (1, '温暖的家', 30, 70)
ON DUPLICATE KEY UPDATE id = id;

-- 温湿度与光照采样历史表
CREATE TABLE IF NOT EXISTS sensor_readings (
  id          BIGINT PRIMARY KEY AUTO_INCREMENT,
  temperature DECIMAL(4,1) NULL,
  humidity    INT          NULL,
  ambient     INT          NULL,
  brightness  INT          NULL,
  sampled_at  BIGINT       NOT NULL,
  INDEX idx_sampled_at (sampled_at)
);

-- 设备控制与报警记录表
CREATE TABLE IF NOT EXISTS device_logs (
  id         BIGINT PRIMARY KEY AUTO_INCREMENT,
  title      VARCHAR(128) NOT NULL,
  level      VARCHAR(16)  NOT NULL DEFAULT 'info',
  created_at BIGINT       NOT NULL,
  INDEX idx_created_at (created_at)
);
