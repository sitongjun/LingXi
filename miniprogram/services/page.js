const api = require('./api');
const family = require('./family');

function pad(n) { return String(n).padStart(2, '0'); }
function time(at) {
  if (!at) return '暂无数据';
  const d = new Date(at);
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function dayLabel(at, now = Date.now()) {
  const d = new Date(at), today = new Date(now);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (at >= start) return '今天';
  if (at >= start - 86400000) return '昨天';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

/* 一天里的时段：决定问候语和首页主卡的配色 */
function dayPart(now = Date.now()) {
  const h = new Date(now).getHours();
  if (h < 5) return { key: 'night', greet: '夜深了', icon: '🌙', line: '灵犀替你守着家，安心睡吧' };
  if (h < 11) return { key: 'dawn', greet: '早上好', icon: '🌤', line: '新的一天，从一声问候开始' };
  if (h < 14) return { key: 'day', greet: '中午好', icon: '☀️', line: '记得午休，也记得喝水' };
  if (h < 19) return { key: 'dusk', greet: '下午好', icon: '🌇', line: '阳光正暖，家里一切都好' };
  return { key: 'night', greet: '晚上好', icon: '🌙', line: '灯光已备好，等家人回来' };
}

function comfortOf(s) {
  if (!s.sensorOk) return { text: '等待读数', tone: 'calm' };
  if (s.temperature >= 28) return { text: '有点热', tone: 'hot' };
  if (s.temperature < 18) return { text: '有点凉', tone: 'cold' };
  if (s.humidity >= 70) return { text: '有点潮', tone: 'humid' };
  if (s.humidity < 35) return { text: '有点干', tone: 'dry' };
  return { text: '很舒适', tone: 'cozy' };
}

function pct(v, max) { return Math.max(4, Math.min(100, Math.round(v / max * 100))); }

/* ctx：{ family, history, journal }，缺省时只做基础装饰（测试用） */
function decorate(s, ctx = {}) {
  const stale = !s.online || !s.sensorOk || Date.now() - s.updatedAt > 30000;
  const f = ctx.family || null;
  const part = dayPart();
  const members = f ? f.members.map((m, i) => Object.assign({}, m, { initial: m.name.slice(0, 1), delay: i * 0.35, relText: m.relation + (m.emergency ? ' · 紧急联系人' : '') })) : [];
  const elder = members.find(m => m.relation === '长辈本人');
  const caller = members.find(m => m.phone);
  const profile = f ? { homeName: f.homeName, motto: f.motto, largeText: f.largeText, contactName: caller ? caller.name : '', phone: caller ? caller.phone : '' } : s.profile;
  const history = ctx.history && ctx.history.length ? ctx.history : s.history;
  const journal = (ctx.journal || []).map(e => Object.assign({}, e, { time: time(e.at), day: dayLabel(e.at), clock: pad(new Date(e.at).getHours()) + ':' + pad(new Date(e.at).getMinutes()) }));
  journal.forEach((e, i) => { e.showDay = i === 0 || journal[i - 1].day !== e.day; });
  const comfort = comfortOf(s);
  const alarmOn = (s.devices.find(d => d.id === 'alarm') || {}).on;
  const lightsOn = s.devices.filter(d => d.kind === 'light' && d.on).length;
  return Object.assign({}, s, {
    stale, profile, history,
    temperatureText: stale ? '—' : s.temperature, humidityText: stale ? '—' : s.humidity,
    tempBar: stale ? 4 : pct(s.temperature, s.limits.temperature), humiBar: stale ? 4 : pct(s.humidity, s.limits.humidity),
    ambientText: s.online && s.ambient != null ? String(s.ambient) : '—',
    brightnessText: s.online && s.brightness != null ? String(s.brightness) : '—',
    status: !s.online ? '暂时联系不上家里' : (!s.sensorOk && s.ambient == null) ? '传感器待检查' : s.over ? '家里环境需要关注' : '此刻，家中很安好',
    mood: !s.online ? 'off' : s.over ? 'alert' : 'calm',
    comfort, alarmOn, lightsOn,
    part, greeting: part.greet + (elder ? '，' + elder.name : ''),
    members, memberCount: members.length,
    unread: s.alerts.filter(a => !a.acknowledged).length,
    alertList: s.alerts.map(a => Object.assign({}, a, { time: time(a.at) })),
    logList: s.logs.map(l => Object.assign({}, l, { time: time(l.at) })),
    journal, journalCount: journal.length, historyCount: history.length,
    portrait: f ? family.portrait(f, history, ctx.journal || []) : null,
    devices: s.devices.map(d => Object.assign({}, d, { icon: d.kind === 'light' ? '💡' : '🔔' })),
    updatedText: time(s.updatedAt), onlineCount: s.online ? s.devices.filter(d => d.available).length : 0
  });
}

function context(s) {
  const mode = api.connection().mode;
  const rec = family.record(mode, s);
  return { family: family.load(), history: rec.history, journal: rec.journal };
}

function page(extra = {}) {
  const defaults = {
    data: { state: null, loading: true, busy: false, error: '', mode: 'demo' },
    onShow() {
      this._active = true; this.refresh();
      // 云端模式 5 秒检查一次：连接假死时能尽快发现并重连
      this._timer = setInterval(() => this.refresh(true), api.connection().mode === 'mqtt' ? 5000 : 15000);
      // 云端模式：设备一上报就刷新界面（最多每 0.8 秒一次）
      if (this._off) this._off();
      this._off = api.onUpdate(() => {
        const now = Date.now();
        if (!this._active || now - (this._pushAt || 0) < 800) return;
        this._pushAt = now; this.refresh(true);
      });
    },
    onHide() { this._active = false; clearInterval(this._timer); if (this._off) { this._off(); this._off = null; } },
    onUnload() { this._active = false; clearInterval(this._timer); if (this._off) { this._off(); this._off = null; } },
    onPullDownRefresh() { this.refresh().finally(() => wx.stopPullDownRefresh()); },
    async refresh(silent = false) {
      if (this._reading || this.data.busy) return;
      this._reading = true;
      const revision = this._revision || 0;
      if (!silent) this.setData({ loading: !this.data.state });
      try {
        const s = await api.snapshot();
        if ((this._revision || 0) !== revision) return;
        this._raw = s;
        this.setData({ state: decorate(s, context(s)), mode: api.connection().mode, error: '', loading: false });
        if (this.afterRefresh) this.afterRefresh(s);
      } catch (e) { this.setData({ error: e.message, loading: false }); }
      finally { this._reading = false; }
    },
    /* 本地家庭资料变化后，不必等设备即可重绘 */
    redecorate() {
      if (!this.data.state) return;
      const raw = this._raw || this.data.state;
      this.setData({ state: decorate(raw, { family: family.load(), history: family.history(this.data.mode), journal: family.journal(this.data.mode) }) });
    },
    async act(action, input, success = '已完成') {
      if (this.data.busy) return false;
      this._revision = (this._revision || 0) + 1;
      this.setData({ busy: true });
      try {
        const s = await api.mutate(action, input);
        this._raw = s;
        this.setData({ state: decorate(s, context(s)), error: '' });
        if (this.afterRefresh) this.afterRefresh(s);
        wx.showToast({ title: success, icon: 'success' }); return true;
      } catch (e) { wx.showModal({ title: '操作未完成', content: e.message, showCancel: false }); return false; }
      finally { this.setData({ busy: false }); }
    },
    go(e) { wx.navigateTo({ url: '/pages/' + e.currentTarget.dataset.page + '/index' + (e.currentTarget.dataset.query || '') }); },
    tab(e) { wx.switchTab({ url: '/pages/' + e.currentTarget.dataset.page + '/index' }); },
    dial(name, phone) {
      wx.showModal({ title: '给' + name + '打个电话', content: '将拨打 ' + phone, confirmText: '拨打', success: res => {
        if (res.confirm) wx.makePhoneCall({ phoneNumber: phone, fail() { wx.showToast({ title: '未拨出电话', icon: 'none' }); } });
      } });
    },
    callMember(e) { this.dial(e.currentTarget.dataset.name, e.currentTarget.dataset.phone); },
    callFamily() {
      const list = family.load().members.filter(m => m.phone);
      if (!list.length) {
        wx.showModal({ title: '先添加一位家人', content: '在“家人”页面添加成员和电话，就能一键联系。', confirmText: '去添加', success: r => { if (r.confirm) wx.switchTab({ url: '/pages/family/index' }); } });
        return;
      }
      if (list.length === 1) { this.dial(list[0].name, list[0].phone); return; }
      const shown = list.slice(0, 6);
      wx.showActionSheet({
        itemList: shown.map(m => m.avatar + ' ' + m.name + '（' + m.relation + (m.emergency ? '·紧急' : '') + '）'),
        success: res => { const m = shown[res.tapIndex]; if (m) this.dial(m.name, m.phone); }
      });
    }
  };
  return Object.assign(defaults, extra, { data: Object.assign({}, defaults.data, extra.data || {}) });
}
module.exports = { page, time, decorate, dayPart };
