const { test } = require('node:test');
const assert = require('node:assert/strict');
const storage = new Map();
global.wx = { getStorageSync: k => storage.get(k), setStorageSync: (k, v) => storage.set(k, JSON.parse(JSON.stringify(v))) };
const family = require('../services/family');
const { decorate } = require('../services/page');
const { seed } = require('../services/model');

test('members: add, edit, sort emergency first, remove', () => {
  storage.clear();
  let f = family.saveMember({ name: '奶奶', relation: '长辈本人' });
  assert.equal(f.members.length, 1);
  f = family.saveMember({ name: '小明', relation: '儿子', phone: '13800000000', emergency: true });
  assert.equal(f.members[0].name, '小明');
  const id = f.members[1].id;
  f = family.saveMember(Object.assign({}, f.members[1], { note: '爱听戏' }));
  assert.equal(f.members.length, 2);
  assert.equal(f.members.find(m => m.id === id).note, '爱听戏');
  f = family.removeMember(id);
  assert.deepEqual(f.members.map(m => m.name), ['小明']);
});

test('member validation rejects bad input', () => {
  assert.throws(() => family.validateMember({ name: '', relation: '儿子' }), /称呼/);
  assert.throws(() => family.validateMember({ name: '小明', relation: '外星人' }), /关系/);
  assert.throws(() => family.validateMember({ name: '小明', relation: '儿子', phone: 'abc' }), /电话/);
  assert.throws(() => family.validateMember({ name: '小明', relation: '儿子', emergency: true }), /紧急/);
  assert.throws(() => family.validateFamily({ homeName: '' }), /家庭名称/);
});

test('old single contact migrates into a member', () => {
  storage.clear();
  storage.set('lingxi.demo.v1', { profile: { homeName: '老家', contactName: '女儿', phone: '13900000000', largeText: true } });
  const f = family.load();
  assert.equal(f.homeName, '老家');
  assert.equal(f.largeText, true);
  assert.equal(f.members[0].phone, '13900000000');
  assert.equal(f.members[0].emergency, true);
});

test('history keeps one sample per 5 minutes and is separated by mode', () => {
  storage.clear();
  const t0 = Date.now() - 3600000;
  const s = Object.assign(seed(t0), { history: [] });
  for (let i = 0; i < 12; i++) family.record('mqtt', Object.assign({}, s, { updatedAt: t0 + i * 60000, temperature: 20 + i }));
  assert.equal(family.history('mqtt').length, 3);          // 0, 5, 10 分钟
  assert.equal(family.history('demo').length, 0);
  family.clearHistory('mqtt');
  assert.equal(family.history('mqtt').length, 0);
});

test('journal merges logs and alerts without duplicates', () => {
  storage.clear();
  const s = seed();
  s.logs = [{ title: '客厅灯已开启', at: 1000 }];
  family.record('demo', s);
  family.record('demo', s);
  const j = family.journal('demo');
  assert.equal(j.filter(e => e.title === '客厅灯已开启').length, 1);
  assert.ok(j.some(e => e.kind === 'alert'));
});

test('portrait derives only from real records', () => {
  const now = Date.now();
  const empty = family.portrait(family.defaultFamily(), [], [], now);
  assert.equal(empty.comfort, null);
  assert.equal(empty.rhythm, '还在了解家里的作息');
  const hist = [{ at: now - 1000, temperature: 24, humidity: 50 }, { at: now - 2000, temperature: 35, humidity: 50 }];
  const f = Object.assign(family.defaultFamily(), { members: [{ relation: '孙辈' }, {}, { emergency: true }] });
  const p = family.portrait(f, hist, [], now);
  assert.equal(p.comfort, 50);
  assert.ok(p.tags.includes('三代同堂') && p.tags.includes('大家庭'));
});

test('decorate exposes members, greeting and profile from local family', () => {
  storage.clear();
  family.saveMember({ name: '奶奶', relation: '长辈本人' });
  family.saveMember({ name: '小红', relation: '女儿', phone: '13700000000' });
  const d = decorate(seed(), { family: family.load(), history: [], journal: [] });
  assert.equal(d.memberCount, 2);
  assert.ok(d.greeting.endsWith('奶奶'));
  assert.equal(d.profile.phone, '13700000000');
  assert.ok(d.portrait.days >= 1);
});
