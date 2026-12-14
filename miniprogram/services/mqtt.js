// Minimal MQTT 3.1.1 over WebSocket client for WeChat Mini Program (wx.connectSocket).
const DEFAULT_BROKER = 'wss://broker.emqx.io:8084/mqtt';
const TOPIC_TELEMETRY = 'lingxi/sitong_2026/telemetry';
const TOPIC_CMD = 'lingxi/sitong_2026/cmd';

const DEV_IDS = {
  living_light: 1,
  bedroom_light: 2,
  alarm: 3,
  temp_limit: 4,
  humi_limit: 5,
  light_level: 6,
  auto_light: 7,
};

function utf8(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return out;
}

function strBytes(str) {
  const b = utf8(str);
  return [(b.length >> 8) & 0xff, b.length & 0xff].concat(b);
}

function encodeVarInt(n) {
  const out = [];
  do {
    let d = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) d |= 0x80;
    out.push(d);
  } while (n > 0);
  return out;
}

function packet(type, body) {
  return new Uint8Array([type].concat(encodeVarInt(body.length), body)).buffer;
}

function decodeUtf8(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i++) {
    const b = u8[i];
    if (b < 0x80) s += String.fromCharCode(b);
    else if (b < 0xe0) s += String.fromCharCode(((b & 0x1f) << 6) | (u8[++i] & 0x3f));
    else s += String.fromCharCode(((b & 0x0f) << 12) | ((u8[++i] & 0x3f) << 6) | (u8[++i] & 0x3f));
  }
  return s;
}

let sock = null;
let connected = false;
let connecting = false;
let pingTimer = null;
let lastRxAt = 0;
let lastHistAt = 0;
let pktId = 1;
let lastOver = false;
const listeners = [];

/* 刚下发的命令在设备确认前先“占住”界面上的值，避免旧遥测把滑块/开关拉回去 */
const PENDING_MS = 4000;
const pending = {};
function hold(key, value) { pending[key] = { value, until: Date.now() + PENDING_MS }; }
function settle(key, reported) {
  const p = pending[key];
  if (!p) return reported;
  if (reported === p.value || Date.now() > p.until) { delete pending[key]; return reported; }
  return p.value;
}
function onUpdate(cb) { listeners.push(cb); return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; }

const state = {
  schema: 1,
  updatedAt: 0,
  online: false,
  sensorOk: false,
  temperature: 0,
  humidity: 0,
  ambient: 0,
  brightness: 80,
  autoLight: true,
  limits: { temperature: 30, humidity: 70 },
  profile: { homeName: '温暖的家', contactName: '', phone: '', largeText: false },
  devices: [
    { id: 'living_light', name: '客厅灯', room: '客厅', kind: 'light', on: false, available: false, detail: 'ESP-01 · EMQX' },
    { id: 'bedroom_light', name: '卧室灯', room: '卧室', kind: 'light', on: false, available: false, detail: 'ESP-01 · EMQX' },
    { id: 'alarm', name: '蜂鸣报警器', room: '客厅', kind: 'alarm', on: false, available: false, detail: 'ESP-01 · EMQX' },
  ],
  over: false,
  silenced: false,
  history: [],
  alerts: [],
  logs: [],
};

function sendBuf(buf) {
  if (sock) sock.send({ data: buf });
}

function handleMessage(ab) {
  const u8 = new Uint8Array(ab);
  let pos = 0;
  while (pos < u8.length) {
    const hdr = u8[pos++];
    let mult = 1, len = 0, d;
    do {
      if (pos >= u8.length) return;
      d = u8[pos++];
      len += (d & 0x7f) * mult;
      mult *= 128;
    } while (d & 0x80);
    const body = u8.subarray(pos, pos + len);
    pos += len;
    const type = hdr & 0xf0;
    if (type === 0x20) { // CONNACK
      connected = true;
      connecting = false;
      const id = pktId++;
      sendBuf(packet(0x82, [(id >> 8) & 0xff, id & 0xff].concat(strBytes(TOPIC_TELEMETRY), [0])));
    } else if (type === 0x30) { // PUBLISH
      const tlen = (body[0] << 8) | body[1];
      let p = 2 + tlen;
      if (hdr & 0x06) p += 2; // QoS > 0 packet id
      const txt = decodeUtf8(body.subarray(p));
      try {
        const t = JSON.parse(txt);
        const now = Date.now();
        lastRxAt = now;
        state.updatedAt = now;
        state.online = true;
        state.sensorOk = !!t.ok;
        if (state.sensorOk) {
          state.temperature = Number(t.temp || 0);
          state.humidity = Number(t.humi || 0);
          if (!lastHistAt || now - lastHistAt >= 60000) {
            lastHistAt = now;
            state.history.push({ at: now, temperature: state.temperature, humidity: state.humidity });
            state.history = state.history.slice(-168);
          }
        }
        state.ambient = Number(t.amb || 0);
        if (t.au !== undefined) state.autoLight = settle('auto', !!t.au);
        // 手动模式显示设定亮度（立即生效），自动模式显示实际输出亮度
        const br = Number(!state.autoLight && t.lv !== undefined ? t.lv : (t.br || 0));
        state.brightness = settle('br', br);
        state.devices[0].on = settle('living_light', !!t.l1); state.devices[0].available = true;
        state.devices[1].on = settle('bedroom_light', !!t.l2); state.devices[1].available = true;
        state.devices[2].on = settle('alarm', !!t.al); state.devices[2].available = true;
        state.devices[0].detail = 'ESP-01 · 亮度 ' + state.brightness + '%';
        state.devices[1].detail = 'ESP-01 · 亮度 ' + state.brightness + '%';
        const over = state.sensorOk && (state.temperature >= state.limits.temperature || state.humidity >= state.limits.humidity);
        if (over && !lastOver) {
          state.alerts.unshift({ id: String(now), title: '环境超出设定阈值', detail: '温度 ' + state.temperature + '°C · 湿度 ' + state.humidity + '%', level: 'warning', acknowledged: false, at: now });
          state.alerts = state.alerts.slice(0, 100);
        } else if (!over && lastOver) {
          state.alerts.unshift({ id: String(now), title: '环境已恢复正常', detail: '温湿度已回落，自动报警解除。', level: 'info', acknowledged: false, at: now });
          state.alerts = state.alerts.slice(0, 100);
        }
        lastOver = over;
        state.over = over;
        state.silenced = over && !state.devices[2].on;
        listeners.slice().forEach(cb => { try { cb(); } catch (e) {} });
      } catch (e) {}
    }
  }
}

let lastMsgAt = 0;      // 最近一次收到任何 MQTT 报文（遥测或心跳应答）
let curUrl = '';
const STALE_MS = 10000;  // 设备每秒上报，连这么久什么都没收到，说明连接已经“假死”

/* 主动丢弃当前连接（切后台、换网络后常出现服务器已断开但本地没收到 onClose） */
function drop(reason) {
  const old = sock;
  sock = null; connected = false; connecting = false;
  clearInterval(pingTimer);
  if (old) { try { old.close({ code: 1000, reason: reason || 'reconnect' }); } catch (e) {} }
}

function ensureConnected(brokerUrl) {
  const url = brokerUrl || DEFAULT_BROKER;
  if (connected && sock && (url !== curUrl || Date.now() - lastMsgAt > STALE_MS)) drop(url !== curUrl ? 'url changed' : 'stale');
  if (connected && sock) return Promise.resolve();
  if (connecting) {
    return new Promise((resolve, reject) => {
      const t = setInterval(() => {
        if (connected) { clearInterval(t); resolve(); }
        else if (!connecting) { clearInterval(t); reject(new Error('EMQX 连接失败，请检查网络')); }
      }, 150);
    });
  }
  connecting = true;
  curUrl = url;
  return new Promise((resolve, reject) => {
    const cid = 'lingxi_mp_' + Math.random().toString(16).slice(2, 8);
    let timer = null;
    const task = wx.connectSocket({
      url,
      protocols: ['mqtt'],
      fail: err => { if (sock === task) drop(); clearTimeout(timer); reject(new Error('无法连接 EMQX：' + ((err && err.errMsg) || '请开启手机端“打开调试”'))); }
    });
    sock = task;
    timer = setTimeout(() => {
      if (sock === task && !connected) { drop('timeout'); reject(new Error('连接 EMQX 超时，请检查网络')); }
    }, 8000);
    task.onOpen(() => {
      if (sock !== task) return;
      lastMsgAt = Date.now();
      const body = strBytes('MQTT').concat([4, 0x02, 0, 30], strBytes(cid));
      sendBuf(packet(0x10, body));
      clearInterval(pingTimer);
      pingTimer = setInterval(() => { if (connected && sock === task) sendBuf(new Uint8Array([0xc0, 0x00]).buffer); }, 15000);
    });
    task.onMessage(res => {
      if (sock !== task) return;           // 旧连接的迟到消息直接忽略
      lastMsgAt = Date.now();
      handleMessage(res.data);
      if (connected) { clearTimeout(timer); resolve(); }
    });
    // 只处理当前连接的关闭/出错，避免旧 socket 把新连接的状态清掉
    task.onClose(() => { if (sock === task) drop(); });
    task.onError(err => { if (sock === task) drop(); clearTimeout(timer); reject(new Error('无法连接 EMQX 服务器：' + ((err && err.errMsg) || '请确认已开启调试模式'))); });
  });
}

function publishCmd(id, val) {
  const payload = JSON.stringify({ id, v: Math.round(val) });
  sendBuf(packet(0x30, strBytes(TOPIC_CMD).concat(utf8(payload))));
}

async function snapshot(brokerUrl) {
  await ensureConnected(brokerUrl);
  state.online = lastRxAt > 0 && (Date.now() - lastRxAt < 15000);
  if (!state.online) {
    state.devices.forEach(d => { d.available = false; });
  }
  return JSON.parse(JSON.stringify(state));
}

async function mutate(brokerUrl, action, input = {}) {
  await ensureConnected(brokerUrl);
  const now = Date.now();
  if (['device', 'scene', 'limits', 'brightness', 'auto_light'].includes(action) && (!lastRxAt || now - lastRxAt >= 15000)) {
    throw new Error('STM32 尚未上报数据，请确认 ESP-01 已连上热点');
  }
  if (action === 'device') {
    const dev = state.devices.find(d => d.id === input.id);
    if (!dev) throw new Error('未知设备');
    publishCmd(DEV_IDS[input.id], input.on ? 1 : 0);
    dev.on = !!input.on; hold(input.id, dev.on);
    state.logs.unshift({ title: dev.name + (dev.on ? '已开启' : '已关闭'), at: now });
  } else if (action === 'auto_light') {
    publishCmd(DEV_IDS.auto_light, input.on ? 1 : 0);
    state.autoLight = !!input.on; hold('auto', state.autoLight);
    state.logs.unshift({ title: '自动调光' + (state.autoLight ? '已开启' : '已关闭'), at: now });
  } else if (action === 'brightness') {
    const lvl = Number(input.level);
    if (!Number.isInteger(lvl) || lvl < 0 || lvl > 100) throw new Error('亮度应为 0–100 整数');
    publishCmd(DEV_IDS.light_level, lvl);
    state.brightness = lvl; hold('br', lvl);
    state.autoLight = false; hold('auto', false);
    state.logs.unshift({ title: '灯光亮度设为 ' + lvl + '%', at: now });
  } else if (action === 'limits') {
    const t = Number(input.temperature), h = Number(input.humidity);
    if (!Number.isInteger(t) || t < 10 || t > 50) throw new Error('温度阈值应为 10–50 的整数');
    if (!Number.isInteger(h) || h < 20 || h > 95) throw new Error('湿度阈值应为 20–95 的整数');
    publishCmd(DEV_IDS.temp_limit, t);
    publishCmd(DEV_IDS.humi_limit, h);
    state.limits = { temperature: t, humidity: h };
    state.logs.unshift({ title: '更新温湿度阈值', at: now });
  } else if (action === 'scene') {
    const on = input.id === 'home' ? 1 : 0;
    publishCmd(DEV_IDS.living_light, on);
    publishCmd(DEV_IDS.bedroom_light, on);
    state.devices[0].on = !!on; hold('living_light', !!on);
    state.devices[1].on = !!on; hold('bedroom_light', !!on);
    state.logs.unshift({ title: (on ? '回家' : '离家/入睡') + '场景已执行', at: now });
  } else if (action === 'ack') {
    const item = state.alerts.find(a => a.id === input.id);
    if (item) item.acknowledged = true;
  } else if (action === 'profile') {
    state.profile = Object.assign({}, state.profile, input);
  }
  state.logs = state.logs.slice(0, 50);
  return JSON.parse(JSON.stringify(state));
}

/* 拖动滑块时的轻量调光：只发命令、不弹提示，由调用方节流 */
function dim(brokerUrl, level, final) {
  if (!connected || !lastRxAt || Date.now() - lastRxAt >= 15000) return false;
  publishCmd(DEV_IDS.light_level, level);
  state.brightness = level; hold('br', level);
  state.autoLight = false; hold('auto', false);
  if (final) { state.logs.unshift({ title: '灯光亮度设为 ' + level + '%', at: Date.now() }); state.logs = state.logs.slice(0, 50); }
  return true;
}

module.exports = { DEFAULT_BROKER, snapshot, mutate, onUpdate, dim };
