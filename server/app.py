"""灵犀云端/局域网后端服务（EMQX + MySQL -> 小程序 HTTP v1）

配合 server/docker-compose.yml（EMQX 5.8 + MySQL 8.0）使用：
- 订阅 ESP-01 上报的 MQTT 遥测主题 `lingxi/home/telemetry`
- 接收小程序 `/v1/actions`，发布 MQTT 控制命令 `lingxi/home/cmd`
- 将用户信息与安全阈值持久化到 MySQL `user_info` 表

安装依赖（需在网络环境下执行）：
  pip install paho-mqtt pymysql

启动：
  python server/app.py
"""
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import paho.mqtt.client as mqtt
import pymysql

MQTT_HOST = os.getenv('LINGXI_MQTT_HOST', '127.0.0.1')
MQTT_PORT = int(os.getenv('LINGXI_MQTT_PORT', '1883'))
TOPIC_SUB = 'lingxi/home/telemetry'
TOPIC_PUB = 'lingxi/home/cmd'

MYSQL_HOST = os.getenv('LINGXI_MYSQL_HOST', '127.0.0.1')
MYSQL_PORT = int(os.getenv('LINGXI_MYSQL_PORT', '3306'))
MYSQL_USER = os.getenv('LINGXI_MYSQL_USER', 'root')
MYSQL_PASS = os.getenv('LINGXI_MYSQL_PASSWORD', 'lingxi123456')
MYSQL_DB = os.getenv('LINGXI_MYSQL_DB', 'lingxi')

DEV_IDS = {
    'living_light': 1,
    'bedroom_light': 2,
    'alarm': 3,
    'temp_limit': 4,
    'humi_limit': 5,
    'light_level': 6,
    'auto_light': 7,
}


def db_conn():
    return pymysql.connect(
        host=MYSQL_HOST, port=MYSQL_PORT, user=MYSQL_USER,
        password=MYSQL_PASS, database=MYSQL_DB, charset='utf8mb4',
        autocommit=True,
    )


class CloudState:
    def __init__(self):
        self.lock = threading.Lock()
        self.last_rx = 0
        self.telemetry = {}
        self.alerts = []
        self.logs = []
        self.mqtt_client = mqtt.Client()
        self.mqtt_client.on_connect = self._on_connect
        self.mqtt_client.on_message = self._on_message

    def start(self):
        self.mqtt_client.connect(MQTT_HOST, MQTT_PORT, keepalive=30)
        self.mqtt_client.loop_start()

    def _on_connect(self, client, userdata, flags, rc):
        print(f'[MQTT] 已连接 EMQX ({MQTT_HOST}:{MQTT_PORT}) rc={rc}')
        client.subscribe(TOPIC_SUB)

    def _on_message(self, client, userdata, msg):
        try:
            data = json.loads(msg.payload.decode('utf-8'))
        except Exception:
            return
        now = int(time.time() * 1000)
        with self.lock:
            self.telemetry = data
            self.last_rx = now
        try:
            with db_conn() as conn, conn.cursor() as cur:
                cur.execute(
                    'INSERT INTO sensor_readings (temperature, humidity, ambient, brightness, sampled_at) VALUES (%s,%s,%s,%s,%s)',
                    (data.get('temp'), data.get('humi'), data.get('amb'), data.get('br'), now),
                )
        except Exception as e:
            print(f'[MYSQL] 写入采样失败: {e}')

    def send_cmd(self, dev_id, value):
        payload = json.dumps({'id': dev_id, 'v': int(value)})
        info = self.mqtt_client.publish(TOPIC_PUB, payload, qos=1)
        info.wait_for_publish(timeout=3)

    def snapshot(self):
        now = int(time.time() * 1000)
        with self.lock:
            t = dict(self.telemetry)
            online = self.last_rx > 0 and (now - self.last_rx < 15000)
            updated_at = self.last_rx

        profile = {'homeName': '温暖的家', 'contactName': '', 'phone': '', 'largeText': False}
        limits = {'temperature': 30, 'humidity': 70}
        history = []
        try:
            with db_conn() as conn, conn.cursor() as cur:
                cur.execute('SELECT home_name, contact_name, phone, large_text, temp_limit, humi_limit FROM user_info WHERE id=1')
                row = cur.fetchone()
                if row:
                    profile = {'homeName': row[0], 'contactName': row[1], 'phone': row[2], 'largeText': bool(row[3])}
                    limits = {'temperature': int(row[4]), 'humidity': int(row[5])}
                cur.execute('SELECT sampled_at, temperature, humidity FROM sensor_readings WHERE temperature IS NOT NULL ORDER BY sampled_at DESC LIMIT 168')
                history = [{'at': r[0], 'temperature': float(r[1]), 'humidity': int(r[2])} for r in reversed(cur.fetchall())]
        except Exception as e:
            print(f'[MYSQL] 查询失败: {e}')

        sensor_ok = bool(t.get('ok', 0))
        temp = float(t.get('temp', 0)) if sensor_ok else 0
        humi = int(t.get('humi', 0)) if sensor_ok else 0
        over = sensor_ok and (temp >= limits['temperature'] or humi >= limits['humidity'])
        alarm_on = bool(t.get('al', 0))
        br = int(t.get('br', 80))

        return {
            'schema': 1,
            'updatedAt': updated_at,
            'online': online,
            'sensorOk': sensor_ok,
            'temperature': temp,
            'humidity': humi,
            'ambient': int(t.get('amb', 0)),
            'brightness': br,
            'autoLight': True,
            'limits': limits,
            'profile': profile,
            'devices': [
                {'id': 'living_light', 'name': '客厅灯', 'room': '客厅', 'kind': 'light', 'on': bool(t.get('l1', 0)), 'available': online, 'detail': f'ESP-01 · 亮度 {br}%'},
                {'id': 'bedroom_light', 'name': '卧室灯', 'room': '卧室', 'kind': 'light', 'on': bool(t.get('l2', 0)), 'available': online, 'detail': f'ESP-01 · 亮度 {br}%'},
                {'id': 'alarm', 'name': '蜂鸣报警器', 'room': '客厅', 'kind': 'alarm', 'on': alarm_on, 'available': online, 'detail': 'ESP-01 · 蜂鸣器'},
            ],
            'over': over,
            'silenced': bool(over and not alarm_on),
            'history': history,
            'alerts': self.alerts,
            'logs': self.logs,
        }


def make_handler(cloud):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def _send(self, code, obj):
            body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self._send(200, {'ok': True})

        def do_GET(self):
            if self.path == '/v1/snapshot':
                self._send(200, {'data': cloud.snapshot()})
            else:
                self._send(404, {'message': '接口不存在'})

        def do_POST(self):
            if self.path != '/v1/actions':
                self._send(404, {'message': '接口不存在'})
                return
            length = int(self.headers.get('Content-Length', 0))
            body = json.loads((self.rfile.read(length) if length else b'{}').decode('utf-8'))
            action = body.get('action')
            inp = body.get('input') or {}
            if action == 'device' and inp.get('id') in DEV_IDS:
                cloud.send_cmd(DEV_IDS[inp['id']], 1 if inp.get('on') else 0)
            elif action == 'limits':
                t, h = int(inp['temperature']), int(inp['humidity'])
                with db_conn() as conn, conn.cursor() as cur:
                    cur.execute('UPDATE user_info SET temp_limit=%s, humi_limit=%s WHERE id=1', (t, h))
                cloud.send_cmd(DEV_IDS['temp_limit'], t)
                cloud.send_cmd(DEV_IDS['humi_limit'], h)
            elif action == 'profile':
                with db_conn() as conn, conn.cursor() as cur:
                    cur.execute(
                        'UPDATE user_info SET home_name=%s, contact_name=%s, phone=%s, large_text=%s WHERE id=1',
                        (inp.get('homeName', '温暖的家'), inp.get('contactName', ''), inp.get('phone', ''), int(bool(inp.get('largeText', False)))),
                    )
            elif action == 'brightness':
                cloud.send_cmd(DEV_IDS['light_level'], int(inp['level']))
            elif action == 'auto_light':
                cloud.send_cmd(DEV_IDS['auto_light'], 1 if inp.get('on') else 0)
            elif action == 'scene':
                on = 1 if inp.get('id') == 'home' else 0
                cloud.send_cmd(DEV_IDS['living_light'], on)
                cloud.send_cmd(DEV_IDS['bedroom_light'], on)
            self._send(200, {'data': cloud.snapshot()})

    return Handler


if __name__ == '__main__':
    c = CloudState()
    c.start()
    srv = ThreadingHTTPServer(('0.0.0.0', 8766), make_handler(c))
    print('[CLOUD] EMQX + MySQL HTTP 服务运行在 http://0.0.0.0:8766')
    srv.serve_forever()
