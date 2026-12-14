const model = require('./model');
const mqtt = require('./mqtt');
const KEY = 'lingxi.demo.v1';
const CONNECTION = 'lingxi.connection.v1';
function connection() { return wx.getStorageSync(CONNECTION) || { mode: 'demo', baseUrl: '', token: '' }; }
function saveConnection(config) {
  if (!['demo', 'api', 'mqtt'].includes(config.mode)) throw new Error('连接模式无效');
  const baseUrl = String(config.baseUrl || '').trim().replace(/\/$/, '');
  if (config.mode === 'api' && !/^https?:\/\/[^\s?#]+$/.test(baseUrl)) throw new Error('请填写完整的服务地址，以 http:// 或 https:// 开头');
  if (config.mode === 'mqtt' && baseUrl && !/^wss?:\/\/[^\s?#]+$/.test(baseUrl)) throw new Error('EMQX 地址请以 wss:// 或 ws:// 开头');
  wx.setStorageSync(CONNECTION, { mode: config.mode, baseUrl: config.mode === 'mqtt' ? (baseUrl || mqtt.DEFAULT_BROKER) : baseUrl, token: String(config.token || '').trim() });
}
function request(path, method = 'GET', data) {
  const config = connection();
  return new Promise((resolve, reject) => wx.request({
    url: config.baseUrl + '/v1' + path, method, data, timeout: 10000,
    header: { 'content-type': 'application/json', Authorization: 'Bearer ' + config.token },
    success(res) {
      if (res.statusCode >= 200 && res.statusCode < 300 && res.data && res.data.data) resolve(res.data.data);
      else reject(new Error(res.data && res.data.message || '服务返回异常（' + res.statusCode + '）'));
    },
    fail() { reject(new Error('暂时无法连接服务，请检查网络和服务地址')); }
  }));
}
function demoState() {
  const s = wx.getStorageSync(KEY);
  if (s && s.schema === 1) {
    if (s.online && s.sensorOk) {
      const now = Date.now();
      s.updatedAt = now;
      if (!s.history.length || now - s.history[s.history.length - 1].at >= 60000) {
        s.history.push({ at: now, temperature: s.temperature, humidity: s.humidity });
        s.history = s.history.slice(-168);
      }
      wx.setStorageSync(KEY, s);
    }
    return s;
  }
  const fresh = model.seed(); wx.setStorageSync(KEY, fresh); return fresh;
}
function snapshot() {
  const c = connection();
  if (c.mode === 'api') return request('/snapshot');
  if (c.mode === 'mqtt') return mqtt.snapshot(c.baseUrl);
  return Promise.resolve(model.copy(demoState()));
}
function mutate(action, input) {
  const c = connection();
  if (c.mode === 'api') return request('/actions', 'POST', { action, input });
  if (c.mode === 'mqtt') return mqtt.mutate(c.baseUrl, action, input);
  try {
    const next = model.apply(demoState(), action, input);
    wx.setStorageSync(KEY, next); return Promise.resolve(model.copy(next));
  } catch (err) { return Promise.reject(err); }
}
function resetDemo() { wx.setStorageSync(KEY, model.seed()); }
/* 云端模式下设备每秒上报，页面据此即时刷新；其他模式返回空的取消函数 */
function onUpdate(cb) { return connection().mode === 'mqtt' ? mqtt.onUpdate(cb) : () => {}; }
/* 拖动滑块实时调光（仅云端模式），返回 false 表示需走普通 mutate */
function dim(level, final) { const c = connection(); return c.mode === 'mqtt' ? mqtt.dim(c.baseUrl, level, final) : false; }
module.exports = { connection, saveConnection, snapshot, mutate, resetDemo, onUpdate, dim };
