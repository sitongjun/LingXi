// 家庭资料、成员与历史记录：保存在手机本地（wx storage），与连接模式无关。
// 纯函数部分（validate / portrait / mergeHistory）也供 node:test 直接调用。
const FAMILY_KEY = 'lingxi.family.v2';
const HISTORY_PREFIX = 'lingxi.history.v1.';   // + 连接模式，演示数据不会混进真实设备历史
const JOURNAL_PREFIX = 'lingxi.journal.v1.';
const HISTORY_MAX = 2016;                     // 7 天 × 每 5 分钟一条
const HISTORY_GAP = 5 * 60000;
const JOURNAL_MAX = 300;

const RELATIONS = ['长辈本人', '老伴', '儿子', '女儿', '儿媳', '女婿', '孙辈', '邻居', '护工', '其他'];
const AVATARS = ['👵', '👴', '👩', '👨', '👧', '👦', '🧑‍⚕️', '🐱'];
const COLORS = ['#F08A5D', '#F6B352', '#E56B8C', '#8C7AE6', '#4FA3A5', '#6FAE6B'];

function uid() { return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function defaultFamily() {
  return {
    schema: 2,
    homeName: '温暖的家',
    motto: '一家人，常相伴',
    largeText: false,
    since: Date.now(),
    members: []
  };
}

function validateMember(input) {
  const m = {
    id: String(input.id || uid()),
    name: String(input.name || '').trim(),
    relation: String(input.relation || '').trim(),
    phone: String(input.phone || '').trim(),
    avatar: AVATARS.includes(input.avatar) ? input.avatar : AVATARS[0],
    color: COLORS.includes(input.color) ? input.color : COLORS[0],
    emergency: !!input.emergency,
    note: String(input.note || '').trim()
  };
  if (!m.name || m.name.length > 12) throw new Error('称呼请填写 1–12 个字');
  if (!RELATIONS.includes(m.relation)) throw new Error('请选择与家的关系');
  if (m.phone && !/^\+?[0-9][0-9 -]{5,19}$/.test(m.phone)) throw new Error('请填写有效的电话号码');
  if (m.emergency && !m.phone) throw new Error('紧急联系人需要填写电话');
  if (m.note.length > 40) throw new Error('备注不超过 40 个字');
  return m;
}

function validateFamily(input) {
  const f = {
    homeName: String(input.homeName || '').trim(),
    motto: String(input.motto || '').trim(),
    largeText: !!input.largeText
  };
  if (!f.homeName || f.homeName.length > 20) throw new Error('家庭名称请填写 1–20 个字');
  if (f.motto.length > 24) throw new Error('家庭寄语不超过 24 个字');
  return f;
}

/* 按时间合并历史采样：同一 5 分钟窗口只留一条，最多 HISTORY_MAX 条 */
function mergeHistory(saved, incoming) {
  const all = (saved || []).concat(incoming || [])
    .filter(p => p && Number.isFinite(p.at) && Number.isFinite(p.temperature) && Number.isFinite(p.humidity))
    .sort((a, b) => a.at - b.at);
  const out = [];
  for (const p of all) {
    const last = out[out.length - 1];
    if (last && p.at - last.at < HISTORY_GAP) continue;
    out.push({ at: p.at, temperature: p.temperature, humidity: p.humidity });
  }
  return out.slice(-HISTORY_MAX);
}

function mergeJournal(saved, incoming) {
  const seen = {};
  const all = (saved || []).concat(incoming || []).filter(e => e && e.at && e.title);
  const out = [];
  for (const e of all.sort((a, b) => b.at - a.at)) {
    const key = e.at + '|' + e.title;
    if (seen[key]) continue;
    seen[key] = 1;
    out.push({ at: e.at, title: e.title, kind: e.kind || 'log', level: e.level || 'info' });
  }
  return out.slice(0, JOURNAL_MAX);
}

function comfortable(p) {
  return p.temperature >= 18 && p.temperature <= 28 && p.humidity >= 35 && p.humidity <= 70;
}

/* 家庭画像：只用真实记录推导，没有数据时明确说"还在了解" */
function portrait(family, history, journal, now = Date.now()) {
  const week = (history || []).filter(p => p.at >= now - 7 * 86400000);
  const comfort = week.length ? Math.round(week.filter(comfortable).length / week.length * 100) : null;
  const hours = new Array(24).fill(0);
  (journal || []).forEach(e => { if (e.kind === 'log') hours[new Date(e.at).getHours()]++; });
  const busiest = hours.indexOf(Math.max(...hours));
  const actions = hours.reduce((a, b) => a + b, 0);
  const rhythm = !actions ? '还在了解家里的作息'
    : busiest < 6 ? '夜里也有人照应' : busiest < 11 ? '习惯早起，清晨最热闹'
    : busiest < 14 ? '午间时光最常活动' : busiest < 19 ? '午后与傍晚最有烟火气' : '晚上一家人最常在一起';
  const members = family.members || [];
  const days = Math.max(1, Math.ceil((now - (family.since || now)) / 86400000));
  const tags = [];
  if (members.length >= 3) tags.push('大家庭');
  if (members.some(m => m.emergency)) tags.push('有紧急联系人');
  if (comfort != null && comfort >= 80) tags.push('环境舒适');
  if (comfort != null && comfort < 50) tags.push('需多关注温湿度');
  if (actions >= 20) tags.push('常用灵犀');
  if (members.some(m => m.relation === '孙辈')) tags.push('三代同堂');
  return {
    days, memberCount: members.length, comfort, comfortText: comfort == null ? '—' : comfort + '%',
    rhythm, actions, tags: tags.length ? tags : ['新的开始'],
    samples: week.length
  };
}

function hasWx() { return typeof wx !== 'undefined' && wx.getStorageSync; }

function load() {
  const f = hasWx() && wx.getStorageSync(FAMILY_KEY);
  if (f && f.schema === 2) return f;
  const fresh = defaultFamily();
  // 迁移旧版单联系人资料
  const old = hasWx() && wx.getStorageSync('lingxi.demo.v1');
  if (old && old.profile) {
    fresh.homeName = old.profile.homeName || fresh.homeName;
    fresh.largeText = !!old.profile.largeText;
    if (old.profile.contactName && old.profile.phone) {
      fresh.members.push({ id: uid(), name: old.profile.contactName, relation: '其他', phone: old.profile.phone,
        avatar: AVATARS[2], color: COLORS[0], emergency: true, note: '' });
    }
  }
  if (hasWx()) wx.setStorageSync(FAMILY_KEY, fresh);
  return fresh;
}

function save(f) { wx.setStorageSync(FAMILY_KEY, f); return f; }

function saveInfo(input) { const f = load(); Object.assign(f, validateFamily(input)); return save(f); }

function saveMember(input) {
  const f = load();
  const m = validateMember(input);
  const i = f.members.findIndex(x => x.id === m.id);
  if (i >= 0) f.members[i] = m;
  else {
    if (f.members.length >= 12) throw new Error('最多添加 12 位家人');
    f.members.push(m);
  }
  // 紧急联系人放在最前，方便一键呼叫
  f.members.sort((a, b) => (b.emergency ? 1 : 0) - (a.emergency ? 1 : 0));
  return save(f);
}

function removeMember(id) { const f = load(); f.members = f.members.filter(m => m.id !== id); return save(f); }

function history(mode) { return (hasWx() && wx.getStorageSync(HISTORY_PREFIX + mode)) || []; }
function journal(mode) { return (hasWx() && wx.getStorageSync(JOURNAL_PREFIX + mode)) || []; }

/* 每次读到新状态时调用：把有效采样、操作和提醒合并进本地历史 */
function record(mode, s) {
  if (!hasWx() || !s) return { history: history(mode), journal: journal(mode) };
  const incoming = (s.history || []).slice();
  if (s.online && s.sensorOk && s.updatedAt) incoming.push({ at: s.updatedAt, temperature: s.temperature, humidity: s.humidity });
  const h = mergeHistory(history(mode), incoming);
  const j = mergeJournal(journal(mode),
    (s.logs || []).map(l => ({ at: l.at, title: l.title, kind: 'log' }))
      .concat((s.alerts || []).map(a => ({ at: a.at, title: a.title, kind: 'alert', level: a.level }))));
  // 只在真的有新内容时写存储：云端模式每秒都会刷新，避免反复写入几十 KB
  const sig = h.length + ':' + (h.length ? h[h.length - 1].at : 0) + '|' + j.length + ':' + (j.length ? j[0].at + j[0].title : '');
  if (written[mode] !== sig) {
    wx.setStorageSync(HISTORY_PREFIX + mode, h);
    wx.setStorageSync(JOURNAL_PREFIX + mode, j);
    written[mode] = sig;
  }
  return { history: h, journal: j };
}

const written = {};
function clearHistory(mode) { delete written[mode]; wx.setStorageSync(HISTORY_PREFIX + mode, []); wx.setStorageSync(JOURNAL_PREFIX + mode, []); }

module.exports = {
  RELATIONS, AVATARS, COLORS, defaultFamily, validateMember, validateFamily, mergeHistory, mergeJournal, portrait,
  load, saveInfo, saveMember, removeMember, history, journal, record, clearHistory
};
