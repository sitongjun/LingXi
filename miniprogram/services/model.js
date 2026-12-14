// Pure domain model: also exercised by node:test. Demo state never represents hardware.
const copy = value => JSON.parse(JSON.stringify(value));
function seed(now = Date.now()) {
  return {
    schema: 1, updatedAt: now, online: true, sensorOk: true,
    temperature: 25.4, humidity: 56, ambient: 65, brightness: 35, autoLight: true,
    limits: { temperature: 30, humidity: 70 },
    profile: { homeName: '温暖的家', contactName: '', phone: '', largeText: false },
    devices: [
      { id: 'living_light', name: '客厅灯', room: '客厅', kind: 'light', on: true, available: true, detail: 'STM32 · DS0' },
      { id: 'bedroom_light', name: '卧室灯', room: '卧室', kind: 'light', on: false, available: true, detail: 'STM32 · DS1' },
      { id: 'alarm', name: '蜂鸣报警器', room: '客厅', kind: 'alarm', on: false, available: true, detail: 'STM32 · 蜂鸣器' }
    ],
    alerts: [{ id: 'demo-welcome', title: '欢迎来到灵犀', detail: '当前为演示数据。你可以试着控制灯光、修改阈值，或在设置里模拟温湿度超限。', level: 'info', acknowledged: false, at: now }],
    over: false, silenced: false,
    history: Array.from({ length: 24 }, (_, i) => ({ at: now - (23 - i) * 3600000, temperature: Number((24.5 + Math.sin(i / 3) * 1.2).toFixed(1)), humidity: Math.round(54 + Math.cos(i / 3) * 5) })),
    logs: []
  };
}
function numberIn(value, low, high, label, integer = false) {
  if (value === '' || value == null || typeof value === 'boolean') throw new Error('请填写' + label);
  const n = Number(value);
  if (!Number.isFinite(n) || n < low || n > high || (integer && !Number.isInteger(n))) throw new Error(label + '应为 ' + low + '–' + high + (integer ? ' 的整数' : ' 之间的数值'));
  return n;
}
function validateLimits(input) {
  return { temperature: numberIn(input.temperature, 10, 50, '温度阈值', true), humidity: numberIn(input.humidity, 20, 95, '湿度阈值', true) };
}
function validateProfile(input) {
  const p = { homeName: String(input.homeName || '').trim(), contactName: String(input.contactName || '').trim(), phone: String(input.phone || '').trim(), largeText: !!input.largeText };
  if (!p.homeName || p.homeName.length > 20) throw new Error('家庭名称请填写 1–20 个字');
  if (p.contactName.length > 20) throw new Error('联系人姓名不能超过 20 个字');
  if (p.phone && !/^\+?[0-9][0-9 -]{5,19}$/.test(p.phone)) throw new Error('请填写有效的联系电话');
  if (p.phone && !p.contactName) throw new Error('请同时填写联系人姓名');
  return p;
}
function log(s, title, now) {
  s.logs.unshift({ title, at: now }); s.logs = s.logs.slice(0, 50);
}
function alert(s, title, detail, level, now) {
  s.alerts.unshift({ id: String(now) + '-' + s.alerts.length, title, detail, level, acknowledged: false, at: now });
  s.alerts = s.alerts.slice(0, 100);
}
function evaluate(s, now) {
  if (!s.sensorOk) return;
  const previous = s.over;
  // Keep separate hysteresis latches, matching the STM32 thresholds.
  s.overTemp = s.temperature >= s.limits.temperature || (!!s.overTemp && s.temperature > s.limits.temperature - 1);
  s.overHumi = s.humidity >= s.limits.humidity || (!!s.overHumi && s.humidity > s.limits.humidity - 3);
  s.over = s.overTemp || s.overHumi;
  const alarm = s.devices.find(d => d.id === 'alarm');
  if (s.over && !previous) {
    s.silenced = false; alarm.on = true;
    alert(s, '环境超出设定阈值', '温度 ' + s.temperature + '°C · 湿度 ' + s.humidity + '%，请查看居家环境。', 'warning', now);
  } else if (!s.over && previous) {
    s.silenced = false; alarm.on = false;
    alert(s, '环境已恢复正常', '温湿度已回落至恢复范围，自动报警解除。', 'info', now);
  }
}
function apply(state, action, input = {}, now = Date.now()) {
  const s = copy(state);
  if (['device', 'scene', 'limits', 'brightness', 'auto_light'].includes(action) && !s.online) throw new Error('设备离线，操作未执行');
  if (action === 'device') {
    const d = s.devices.find(item => item.id === input.id);
    if (!d || !d.available) throw new Error('设备尚未接入');
    if (typeof input.on !== 'boolean') throw new Error('开关参数无效');
    d.on = input.on;
    if (d.id === 'alarm') s.silenced = !input.on && s.over;
    log(s, d.name + (input.on ? '已开启' : (d.id === 'alarm' && s.over ? '已静音' : '已关闭')), now);
  } else if (action === 'auto_light') {
    if (typeof input.on !== 'boolean') throw new Error('自动调光参数无效');
    s.autoLight = input.on;
    if (input.on) s.brightness = Math.max(5, 100 - (s.ambient != null ? s.ambient : 50));
    log(s, '自动调光' + (input.on ? '已开启' : '已关闭'), now);
  } else if (action === 'brightness') {
    const level = numberIn(input.level, 0, 100, '灯光亮度', true);
    s.brightness = level;
    s.autoLight = false;
    log(s, '灯光亮度设为 ' + level + '%', now);
  } else if (action === 'limits') {
    s.limits = validateLimits(input); evaluate(s, now); log(s, '更新温湿度阈值', now);
  } else if (action === 'profile') {
    s.profile = validateProfile(input);
  } else if (action === 'ack') {
    const item = s.alerts.find(a => a.id === input.id);
    if (!item) throw new Error('消息不存在');
    item.acknowledged = true;
  } else if (action === 'scene') {
    const scenes = { home: [true, true], sleep: [false, false], away: [false, false] };
    const values = scenes[input.id];
    if (!values) throw new Error('场景不存在');
    s.devices.find(d => d.id === 'living_light').on = values[0];
    s.devices.find(d => d.id === 'bedroom_light').on = values[1];
    log(s, ({ home: '温暖回家', sleep: '安心入睡', away: '离家节能' })[input.id] + '场景已执行', now);
  } else if (action === 'simulate') {
    if (!['normal', 'hot', 'humid', 'offline', 'sensor'].includes(input.id)) throw new Error('未知模拟场景');
    s.online = input.id !== 'offline'; s.sensorOk = input.id !== 'sensor';
    if (s.online && s.sensorOk) {
      s.temperature = input.id === 'hot' ? 36 : 24;
      s.humidity = input.id === 'humid' ? 85 : 50;
      s.updatedAt = now;
      s.history.push({ at: now, temperature: s.temperature, humidity: s.humidity });
      s.history = s.history.slice(-168); evaluate(s, now);
    } else {
      alert(s, s.online ? '温湿度传感器离线' : '家居主控离线', '读数已停止更新，请检查供电及连接。', 'warning', now);
    }
  } else throw new Error('不支持的操作');
  return s;
}
module.exports = { seed, apply, validateLimits, validateProfile, copy };
