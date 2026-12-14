"""灵犀小程序 <-> STM32 串口桥接服务（HTTP v1）

通过板载 CH340 串口（USART1，115200 8N1）与 STM32 通信，对外提供小程序所需
的 `/v1/snapshot` 与 `/v1/actions` HTTP 接口，同时打印 STM32 调试输出。

用法:
  python tools/mini_bridge.py                # 自动寻找 CH340 串口，监听 0.0.0.0:8765
  python tools/mini_bridge.py --port COM3    # 指定串口
"""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import socket
import sqlite3
import struct
import sys
import threading
import time
import serial
import serial.tools.list_ports

CMD_PING = 0x01
CMD_GET_CAPS = 0x02
CMD_SET = 0x03
CMD_GET_STATE = 0x04
CMD_EVENT = 0x40

DEV_IDS = {
    'living_light': 1,
    'bedroom_light': 2,
    'alarm': 3,
    'temp_limit': 4,
    'humi_limit': 5,
    'light_level': 6,
    'auto_light': 7,
}

DEV_NAMES_CN = {
    'living_light': '客厅灯',
    'bedroom_light': '卧室灯',
    'alarm': '蜂鸣报警器',
    'temp_limit': '温度阈值',
    'humi_limit': '湿度阈值',
    'light_level': '灯光亮度',
    'auto_light': '自动调光',
}


def crc16(data, crc=0xFFFF):
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def build_frame(cmd, seq, payload=b''):
    body = struct.pack('<HBB', len(payload), cmd, seq) + payload
    return b'\xAA\x55' + body + struct.pack('<H', crc16(body))


def parse_int_in(val, lo, hi, label):
    if val is None or isinstance(val, bool) or (isinstance(val, str) and not val.strip()):
        raise ValueError(f'请填写{label}')
    try:
        num = float(val)
    except (TypeError, ValueError):
        raise ValueError(f'{label}应为 {lo}–{hi} 的整数')
    if not num.is_integer() or num < lo or num > hi:
        raise ValueError(f'{label}应为 {lo}–{hi} 的整数')
    return int(num)


def find_ch340_port():
    ports = list(serial.tools.list_ports.comports())
    for p in ports:
        desc = (p.description or '') + ' ' + (p.hwid or '')
        if 'CH340' in desc.upper() or '1A86:7523' in desc.upper():
            return p.device
    for p in ports:
        if '蓝牙' not in (p.description or ''):
            return p.device
    return None


class Stm32Bridge:
    def __init__(self, port):
        self.port = port
        self.ser = None
        self.lock = threading.Lock()
        self.buf = bytearray()
        self.text_buf = bytearray()
        self.seq = 0

        self.online = False
        self.last_ok_ms = 0
        self.raw_state = {}
        self.history = []
        self.alerts = []
        self.logs = []
        self.profile = {
            'homeName': '温暖的家',
            'contactName': '',
            'phone': '',
            'largeText': False,
        }
        self._last_hist_at = 0
        self._last_over = False
        self._db_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), '.tmp', 'lingxi.db')
        self._init_db()

    def _init_db(self):
        os.makedirs(os.path.dirname(self._db_path), exist_ok=True)
        with sqlite3.connect(self._db_path) as conn:
            conn.execute('''CREATE TABLE IF NOT EXISTS user_info (
                id INTEGER PRIMARY KEY,
                home_name TEXT NOT NULL,
                contact_name TEXT NOT NULL,
                phone TEXT NOT NULL,
                large_text INTEGER NOT NULL,
                temp_limit INTEGER NOT NULL,
                humi_limit INTEGER NOT NULL
            )''')
            conn.execute('''CREATE TABLE IF NOT EXISTS sensor_readings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                sampled_at INTEGER NOT NULL,
                temperature REAL,
                humidity INTEGER
            )''')
            row = conn.execute('SELECT home_name, contact_name, phone, large_text FROM user_info WHERE id=1').fetchone()
            if row:
                self.profile = {
                    'homeName': row[0],
                    'contactName': row[1],
                    'phone': row[2],
                    'largeText': bool(row[3]),
                }
            else:
                conn.execute('INSERT INTO user_info VALUES (1, ?, ?, ?, ?, 30, 70)',
                             (self.profile['homeName'], '', '', 0))
            rows = conn.execute('SELECT sampled_at, temperature, humidity FROM sensor_readings ORDER BY sampled_at DESC LIMIT 168').fetchall()
            self.history = [{'at': r[0], 'temperature': r[1], 'humidity': r[2]} for r in reversed(rows)]

    def _save_user_info(self, temp_limit=None, humi_limit=None):
        with sqlite3.connect(self._db_path) as conn:
            conn.execute(
                'UPDATE user_info SET home_name=?, contact_name=?, phone=?, large_text=? WHERE id=1',
                (self.profile['homeName'], self.profile['contactName'], self.profile['phone'], int(self.profile['largeText']))
            )
            if temp_limit is not None and humi_limit is not None:
                conn.execute('UPDATE user_info SET temp_limit=?, humi_limit=? WHERE id=1', (int(temp_limit), int(humi_limit)))

    def open(self):
        s = serial.Serial()
        s.port = self.port
        s.baudrate = 115200
        s.timeout = 0.05
        s.dtr = False
        s.rts = False
        s.open()
        self.ser = s
        print(f'[BRIDGE] 已打开串口 {self.port} (115200)')

    def _flush_text(self):
        while b'\n' in self.text_buf:
            idx = self.text_buf.index(b'\n')
            line = bytes(self.text_buf[:idx]).decode('utf-8', 'replace').strip()
            del self.text_buf[:idx + 1]
            if line:
                print(f'[STM32] {line}')

    def _drain_frames(self):
        if not self.ser:
            return []
        chunk = self.ser.read(1024)
        if chunk:
            self.buf += chunk
        frames = []
        while True:
            i = self.buf.find(b'\xAA\x55')
            if i < 0:
                keep = 1 if self.buf.endswith(b'\xAA') else 0
                if len(self.buf) > keep:
                    self.text_buf += self.buf[:len(self.buf) - keep]
                    del self.buf[:len(self.buf) - keep]
                self._flush_text()
                break
            if i > 0:
                self.text_buf += self.buf[:i]
                del self.buf[:i]
                self._flush_text()
            if len(self.buf) < 8:
                break
            ln, cmd, seq = struct.unpack_from('<HBB', self.buf, 2)
            if ln > 2048:
                del self.buf[:2]
                continue
            if len(self.buf) < 8 + ln:
                break
            body = bytes(self.buf[2:6 + ln])
            crc_rx, = struct.unpack_from('<H', self.buf, 6 + ln)
            del self.buf[:8 + ln]
            if crc16(body) == crc_rx:
                frames.append((cmd, seq, body[4:]))
        return frames

    def _handle_event(self, payload):
        now = int(time.time() * 1000)
        try:
            ev = json.loads(payload.decode('utf-8'))
        except Exception:
            return
        dev = ev.get('dev', '')
        label = ev.get('label') or DEV_NAMES_CN.get(dev, dev)
        val = ev.get('value', 0)
        src = {'voice': '语音', 'key': '按键', 'auto': '自动', 'app': '小程序'}.get(ev.get('src'), '板端')
        title = f'[{src}] {label}' + ('已开启' if val else '已关闭')
        self.logs.insert(0, {'title': title, 'at': now})
        self.logs = self.logs[:50]
        if ev.get('src') == 'auto' and dev == 'alarm':
            if val:
                self._add_alert('环境超出设定阈值', f'板端触发自动报警（{label}已开启）', 'warning', now)
            else:
                self._add_alert('环境已恢复正常', '温湿度已回落，自动报警解除。', 'info', now)
        print(f'[EVENT] {ev}')

    def _add_alert(self, title, detail, level, now):
        self.alerts.insert(0, {
            'id': f'{now}-{len(self.alerts)}',
            'title': title,
            'detail': detail,
            'level': level,
            'acknowledged': False,
            'at': now,
        })
        self.alerts = self.alerts[:100]

    def _request(self, cmd, payload=b'', timeout=0.6):
        with self.lock:
            if not self.ser or not self.ser.is_open:
                raise ConnectionError('串口未连接')
            for c, sq, data in self._drain_frames():
                if c == CMD_EVENT:
                    self._handle_event(data)
            self.seq = (self.seq + 1) & 0xFF
            seq = self.seq
            self.ser.write(build_frame(cmd, seq, payload))
            t0 = time.time()
            while time.time() - t0 < timeout:
                for c, sq, data in self._drain_frames():
                    if c == CMD_EVENT:
                        self._handle_event(data)
                    elif c == (cmd | 0x80) and sq == seq:
                        return data
                time.sleep(0.01)
        raise TimeoutError(f'STM32 应答超时 (cmd=0x{cmd:02X})')

    def poll_state(self):
        try:
            data = self._request(CMD_GET_STATE, timeout=0.6)
            st = json.loads(data.decode('utf-8'))
            now = int(time.time() * 1000)
            self.raw_state = st
            self.online = True
            self.last_ok_ms = now

            sensor_ok = bool(st.get('sensor_ok', False))
            over = bool(st.get('over_temp') or st.get('over_humi'))
            if sensor_ok and (not self.history or now - self._last_hist_at >= 60000):
                self._last_hist_at = now
                t_val = float(st.get('temperature', 0))
                h_val = int(st.get('humidity', 0))
                self.history.append({
                    'at': now,
                    'temperature': t_val,
                    'humidity': h_val,
                })
                self.history = self.history[-168:]
                with sqlite3.connect(self._db_path) as conn:
                    conn.execute('INSERT INTO sensor_readings (sampled_at, temperature, humidity) VALUES (?, ?, ?)',
                                 (now, t_val, h_val))

            if over and not self._last_over:
                self._add_alert(
                    '环境超出设定阈值',
                    f"温度 {st.get('temperature', '--')}°C · 湿度 {st.get('humidity', '--')}%",
                    'warning',
                    now,
                )
            elif not over and self._last_over:
                self._add_alert('环境已恢复正常', '温湿度已回落至恢复范围，自动报警解除。', 'info', now)
            self._last_over = over
            return True
        except Exception:
            if time.time() * 1000 - self.last_ok_ms > 5000:
                self.online = False
            return False

    def set_dev(self, dev_id, value):
        data = self._request(CMD_SET, struct.pack('<Bh', dev_id, int(value)), timeout=0.8)
        st, did, val = struct.unpack('<BBh', data)
        if st != 0:
            raise ValueError(f'板端拒绝操作（状态码 {st}）')
        return val

    def snapshot(self):
        now = int(time.time() * 1000)
        st = self.raw_state
        sensor_ok = bool(st.get('sensor_ok', False))
        age_ms = int(st.get('sensor_age_ms', 0)) if sensor_ok else 0
        updated_at = max(0, self.last_ok_ms - age_ms) if (self.online and sensor_ok) else (self.last_ok_ms if self.online else 0)
        over = bool(st.get('over_temp') or st.get('over_humi'))
        alarm_on = bool(st.get('alarm', 0))
        auto_light = bool(st.get('auto_light', 1))
        ambient = int(st.get('ambient', 0))
        brightness = int(st.get('brightness', st.get('light_level', 80)))

        return {
            'schema': 1,
            'updatedAt': updated_at,
            'online': self.online,
            'sensorOk': sensor_ok,
            'temperature': float(st.get('temperature', 0)) if sensor_ok else 0,
            'humidity': int(st.get('humidity', 0)) if sensor_ok else 0,
            'ambient': ambient,
            'ambientRaw': int(st.get('ambient_raw', 0)),
            'brightness': brightness,
            'autoLight': auto_light,
            'limits': {
                'temperature': int(st.get('temp_limit', 30)),
                'humidity': int(st.get('humi_limit', 70)),
            },
            'profile': dict(self.profile),
            'devices': [
                {
                    'id': 'living_light',
                    'name': '客厅灯',
                    'room': '客厅',
                    'kind': 'light',
                    'on': bool(st.get('living_light', 0)),
                    'available': self.online,
                    'detail': f"STM32 · DS0 · 亮度 {brightness}%",
                },
                {
                    'id': 'bedroom_light',
                    'name': '卧室灯',
                    'room': '卧室',
                    'kind': 'light',
                    'on': bool(st.get('bedroom_light', 0)),
                    'available': self.online,
                    'detail': f"STM32 · DS1 · 亮度 {brightness}%",
                },
                {
                    'id': 'alarm',
                    'name': '蜂鸣报警器',
                    'room': '客厅',
                    'kind': 'alarm',
                    'on': alarm_on,
                    'available': self.online,
                    'detail': 'STM32 · 蜂鸣器',
                },
            ],
            'over': over,
            'silenced': bool(over and not alarm_on),
            'history': list(self.history),
            'alerts': list(self.alerts),
            'logs': list(self.logs),
        }

    def apply_action(self, action, inp):
        now = int(time.time() * 1000)
        if action in ('device', 'scene', 'limits', 'brightness', 'auto_light') and not self.online:
            raise ConnectionAbortedError('设备离线，操作未执行')

        if action == 'device':
            dev = inp.get('id')
            if dev not in ('living_light', 'bedroom_light', 'alarm', 'auto_light'):
                raise ValueError('未知设备')
            on = inp.get('on')
            if not isinstance(on, bool):
                raise ValueError('开关参数无效')
            self.set_dev(DEV_IDS[dev], 1 if on else 0)
            self.logs.insert(0, {'title': f"{DEV_NAMES_CN[dev]}" + ('已开启' if on else '已关闭'), 'at': now})

        elif action == 'auto_light':
            on = inp.get('on')
            if not isinstance(on, bool):
                raise ValueError('自动调光参数无效')
            self.set_dev(DEV_IDS['auto_light'], 1 if on else 0)
            self.logs.insert(0, {'title': '自动调光' + ('已开启' if on else '已关闭'), 'at': now})

        elif action == 'brightness':
            lvl = parse_int_in(inp.get('level'), 0, 100, '灯光亮度')
            self.set_dev(DEV_IDS['light_level'], lvl)
            self.logs.insert(0, {'title': f'灯光亮度设为 {lvl}%', 'at': now})

        elif action == 'limits':
            t = parse_int_in(inp.get('temperature'), 10, 50, '温度阈值')
            h = parse_int_in(inp.get('humidity'), 20, 95, '湿度阈值')
            self.set_dev(DEV_IDS['temp_limit'], t)
            self.set_dev(DEV_IDS['humi_limit'], h)
            self._save_user_info(t, h)
            self.logs.insert(0, {'title': '更新温湿度阈值', 'at': now})

        elif action == 'scene':
            sid = inp.get('id')
            if sid == 'home':
                self.set_dev(DEV_IDS['living_light'], 1)
                self.set_dev(DEV_IDS['bedroom_light'], 1)
                label = '回家'
            elif sid in ('sleep', 'away'):
                self.set_dev(DEV_IDS['living_light'], 0)
                self.set_dev(DEV_IDS['bedroom_light'], 0)
                label = '入睡' if sid == 'sleep' else '离家'
            else:
                raise ValueError('场景不存在')
            self.logs.insert(0, {'title': f'已切换至{label}场景', 'at': now})

        elif action == 'ack':
            aid = inp.get('id')
            item = next((a for a in self.alerts if a['id'] == aid), None)
            if not item:
                raise ValueError('消息不存在')
            item['acknowledged'] = True

        elif action == 'profile':
            home_name = str(inp.get('homeName', '')).strip()
            contact = str(inp.get('contactName', '')).strip()
            phone = str(inp.get('phone', '')).strip()
            if not home_name or len(home_name) > 20:
                raise ValueError('家庭名称请填写 1–20 个字')
            if len(contact) > 20:
                raise ValueError('联系人姓名不能超过 20 个字')
            if phone and not contact:
                raise ValueError('请同时填写联系人姓名')
            self.profile = {
                'homeName': home_name,
                'contactName': contact,
                'phone': phone,
                'largeText': bool(inp.get('largeText', False)),
            }
            self._save_user_info()

        else:
            raise ValueError('不支持的操作')

        self.logs = self.logs[:50]
        if action in ('device', 'scene', 'limits', 'brightness', 'auto_light'):
            self.poll_state()
        return self.snapshot()


def lan_ips():
    ips = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith('127.') and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    return ips


def make_handler(bridge, token):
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

        def _auth_ok(self):
            if not token:
                return True
            return self.headers.get('Authorization', '') == f'Bearer {token}'

        def do_OPTIONS(self):
            self._send(200, {'ok': True})

        def do_GET(self):
            if self.path == '/':
                html = (
                    '<!doctype html><meta charset="utf-8"><title>灵犀硬件桥接服务</title>'
                    '<body style="font-family:system-ui;max-width:520px;margin:48px auto;padding:0 16px">'
                    '<h2>灵犀 STM32 串口桥接服务运行中</h2>'
                    f'<p>串口：<b>{bridge.port}</b> · 主控在线：<b>{"是" if bridge.online else "否"}</b></p>'
                    '<p>这里只是后台数据接口（<code>/v1/snapshot</code>）。请打开 App 界面进行操作：</p>'
                    '<p><a href="http://127.0.0.1:4173" style="display:inline-block;padding:10px 18px;background:#2f6b4f;color:#fff;border-radius:8px;text-decoration:none">打开灵犀 App 界面 (http://127.0.0.1:4173)</a></p>'
                    '</body>'
                ).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(html)))
                self.end_headers()
                self.wfile.write(html)
            elif self.path == '/v1/snapshot':
                if not self._auth_ok():
                    self._send(401, {'message': '访问令牌无效'})
                    return
                bridge.poll_state()
                self._send(200, {'data': bridge.snapshot()})
            elif self.path == '/health':
                self._send(200, {'online': bridge.online, 'port': bridge.port})
            else:
                self._send(404, {'message': '接口不存在'})

        def do_POST(self):
            if self.path != '/v1/actions':
                self._send(404, {'message': '接口不存在'})
                return
            if not self._auth_ok():
                self._send(401, {'message': '访问令牌无效'})
                return
            try:
                length = int(self.headers.get('Content-Length', 0))
                raw = self.rfile.read(length) if length > 0 else b'{}'
                body = json.loads(raw.decode('utf-8'))
                action = body.get('action')
                inp = body.get('input') or {}
                snap = bridge.apply_action(action, inp)
                self._send(200, {'data': snap})
            except ConnectionAbortedError as e:
                self._send(409, {'message': str(e)})
            except TimeoutError as e:
                self._send(504, {'message': str(e)})
            except ValueError as e:
                self._send(400, {'message': str(e)})
            except Exception as e:
                self._send(500, {'message': f'服务端错误：{e}'})

    return Handler


def main():
    ap = argparse.ArgumentParser(description='灵犀小程序 <-> STM32 串口桥接服务')
    ap.add_argument('--port', default='', help='STM32 串口号，如 COM3（默认自动识别 CH340）')
    ap.add_argument('--host', default='0.0.0.0', help='HTTP 监听地址')
    ap.add_argument('--http-port', type=int, default=8765, help='HTTP 端口')
    ap.add_argument('--token', default='', help='可选访问令牌')
    args = ap.parse_args()

    port = args.port or find_ch340_port()
    if not port:
        sys.exit('未找到可用串口，请检查 USB 连接或用 --port 指定。')

    bridge = Stm32Bridge(port)
    bridge.open()

    def poller():
        while True:
            bridge.poll_state()
            time.sleep(1.5)

    t = threading.Thread(target=poller, daemon=True)
    t.start()

    server = ThreadingHTTPServer((args.host, args.http_port), make_handler(bridge, args.token))
    print(f'[BRIDGE] HTTP 服务已启动: http://127.0.0.1:{args.http_port}')
    for ip in lan_ips():
        print(f'[BRIDGE] 局域网地址（手机同 WiFi 测试用）: http://{ip}:{args.http_port}')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n[BRIDGE] 已停止')


if __name__ == '__main__':
    main()
