const { test } = require('node:test');
const assert = require('node:assert/strict');

// mqtt.js 内有心跳定时器，测试里让它们不阻止进程退出
for (const k of ['setInterval', 'setTimeout']) { const raw = global[k]; global[k] = (...a) => { const t = raw(...a); if (t && t.unref) t.unref(); return t; }; }

let task;
global.wx = {
  connectSocket() {
    const cbs = {};
    task = { sent: [], send({ data }) { this.sent.push(data); }, close() {}, cbs,
      onOpen: f => cbs.open = f, onMessage: f => cbs.message = f, onClose: f => cbs.close = f, onError: f => cbs.error = f };
    return task;
  }
};
const mqtt = require('../services/mqtt');

function publish(obj) {
  const topic = Buffer.from('lingxi/sitong_2026/telemetry');
  const body = Buffer.concat([Buffer.from([topic.length >> 8, topic.length & 255]), topic, Buffer.from(JSON.stringify(obj))]);
  const u8 = new Uint8Array(Buffer.concat([Buffer.from([0x30, body.length]), body]));
  task.cbs.message({ data: u8.buffer });
}
const tel = (br, lv, au) => ({ temp: 24, humi: 50, ok: 1, amb: 40, br, lv, au, l1: 1, l2: 0, al: 0 });

test('pending dimming value survives stale telemetry, then settles', async () => {
  const p = mqtt.snapshot('wss://x');
  task.cbs.open();
  task.cbs.message({ data: new Uint8Array([0x20, 2, 0, 0]).buffer });   // CONNACK
  await p;
  let pushes = 0;
  const off = mqtt.onUpdate(() => pushes++);
  publish(tel(60, 80, 1));
  let s = await mqtt.snapshot('wss://x');
  assert.equal(s.autoLight, true);
  assert.equal(s.brightness, 60);                 // 自动模式显示实际输出亮度
  assert.equal(mqtt.dim('wss://x', 20, true), true);
  publish(tel(60, 80, 1));                        // 设备还没执行：旧遥测
  s = await mqtt.snapshot('wss://x');
  assert.equal(s.brightness, 20);
  assert.equal(s.autoLight, false);
  publish(tel(20, 20, 0));                        // 设备确认
  s = await mqtt.snapshot('wss://x');
  assert.equal(s.brightness, 20);
  publish(tel(25, 25, 0));                        // 确认后跟随真实值
  s = await mqtt.snapshot('wss://x');
  assert.equal(s.brightness, 25);
  assert.ok(pushes >= 4);
  assert.equal(s.logs[0].title, '灯光亮度设为 20%');
  off();
});

test('silently dead socket is dropped and a new one is opened', async () => {
  const first = task;
  const realNow = Date.now;
  Date.now = () => realNow() + 20000;           // 20 秒没有任何报文
  try {
    const p = mqtt.snapshot('wss://x');
    assert.notEqual(task, first);               // 已新建连接
    task.cbs.open();
    task.cbs.message({ data: new Uint8Array([0x20, 2, 0, 0]).buffer });
    const s = await p;
    assert.equal(s.online, false);              // 重连后等新遥测才算在线
    publish(tel(30, 30, 0));
    assert.equal((await mqtt.snapshot('wss://x')).online, true);
    first.cbs.close();                          // 旧连接迟到的关闭事件不影响新连接
    assert.equal((await mqtt.snapshot('wss://x')).online, true);
  } finally { Date.now = realNow; }
});
