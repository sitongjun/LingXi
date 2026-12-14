const { test } = require('node:test');
const assert = require('node:assert/strict');
const { seed, apply, validateLimits, validateProfile } = require('../services/model');
test('invalid thresholds rejected, including blanks, decimals and NaN', () => {
 for (const value of ['', null, true, 9, 51, 30.5, 'abc']) assert.throws(()=>validateLimits({temperature:value,humidity:70}));
 assert.throws(()=>validateLimits({temperature:30,humidity:96}));
 assert.deepEqual(validateLimits({temperature:'30',humidity:'70'}), {temperature:30,humidity:70});
});
test('device changes are immutable and reject invalid or unavailable IDs', () => {
 const s=seed(); const n=apply(s,'device',{id:'living_light',on:false});
 assert.equal(s.devices[0].on,true);assert.equal(n.devices[0].on,false);
 assert.throws(()=>apply(s,'device',{id:'fan',on:true}));
 assert.throws(()=>apply(s,'device',{id:'living_light',on:'false'}));
});
test('offline controller rejects commands and thresholds but allows message acknowledgements',()=>{
 const s=apply(seed(),'simulate',{id:'offline'});
 for(const action of ['device','limits','scene'])assert.throws(()=>apply(s,action,{}),/离线/);
 assert.equal(apply(s,'ack',{id:s.alerts[0].id}).alerts[0].acknowledged,true);
});
test('alarm latches, silences, recovers and re-arms without duplicate alerts',()=>{
 let s=apply(seed(),'simulate',{id:'hot'},1000);
 assert.equal(s.over,true);assert.equal(s.devices[2].on,true);
 const count=s.alerts.length;
 s=apply(s,'simulate',{id:'hot'},2000);assert.equal(s.alerts.length,count);
 s=apply(s,'device',{id:'alarm',on:false});assert.equal(s.silenced,true);assert.equal(s.over,true);
 s=apply(s,'simulate',{id:'hot'});assert.equal(s.devices[2].on,false);
 s=apply(s,'simulate',{id:'normal'});assert.equal(s.over,false);assert.equal(s.silenced,false);
 s=apply(s,'simulate',{id:'humid'});assert.equal(s.devices[2].on,true);
});
test('temperature and humidity hysteresis retained separately',()=>{
 let s=apply(seed(),'simulate',{id:'hot'});
 s.temperature=29.5;s.humidity=69;
 s=apply(s,'limits',{temperature:30,humidity:70});assert.equal(s.over,true);
 s.temperature=29;s=apply(s,'limits',{temperature:30,humidity:70});assert.equal(s.over,false);
});
test('scene does not disable environmental alarm',()=>{
 const s=apply(seed(),'simulate',{id:'hot'});
 const n=apply(s,'scene',{id:'sleep'});
 assert.equal(n.devices[0].on,false);assert.equal(n.devices[1].on,false);assert.equal(n.devices[2].on,true);
});
test('marking read does not silence or resolve an alarm',()=>{
 const s=apply(seed(),'simulate',{id:'hot'});
 const n=apply(s,'ack',{id:s.alerts[0].id});
 assert.equal(n.devices[2].on,true);assert.equal(n.over,true);assert.equal(n.alerts[0].acknowledged,true);
});
test('profile validation handles contact fields and does not invent a number',()=>{
 assert.equal(seed().profile.phone,'');
 assert.throws(()=>validateProfile({homeName:''}));
 assert.throws(()=>validateProfile({homeName:'家',phone:'bad'}));
 assert.throws(()=>validateProfile({homeName:'家',phone:'13800000000'}));
 assert.equal(validateProfile({homeName:' 家 ',contactName:'家人',phone:'13800000000'}).homeName,'家');
});
test('auto_light and brightness actions update dimming state',()=>{
 let s=seed();
 s=apply(s,'brightness',{level:45});
 assert.equal(s.brightness,45);assert.equal(s.autoLight,false);
 s=apply(s,'auto_light',{on:true});
 assert.equal(s.autoLight,true);
 assert.throws(()=>apply(s,'brightness',{level:120}));
});
