const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const storage=new Map();
global.wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,JSON.parse(JSON.stringify(v)))};
const api=require('../services/api');
const {decorate}=require('../services/page');
const {seed}=require('../services/model');
test('native project routes, icons, template conditions, event handlers and JS parse',()=>{
 const app=JSON.parse(fs.readFileSync(path.join(root,'app.json')));
 for(const tab of app.tabBar.list){assert.ok(app.pages.includes(tab.pagePath));for(const icon of [tab.iconPath,tab.selectedIconPath])assert.ok(fs.existsSync(path.join(root,icon)));}
 for(const route of app.pages){
   const js=fs.readFileSync(path.join(root,route+'.js'),'utf8');new vm.Script(js);
   JSON.parse(fs.readFileSync(path.join(root,route+'.json')));
   let definition;global.Page=d=>definition=d;require(path.join(root,route+'.js'));
   const wxml=fs.readFileSync(path.join(root,route+'.wxml'),'utf8');
   for(const match of wxml.matchAll(/bind(?:tap|input|change)="([^"]+)"/g))assert.equal(typeof definition[match[1]],'function',route+': '+match[1]);
   for(const match of wxml.matchAll(/wx:if="([^"]+)"/g))assert.ok(match[1].startsWith('{{')&&match[1].endsWith('}}'),route+': expression must be bound');
 }
});
test('demo persistence, reset and fresh samples without resurrecting offline readings',async()=>{
 api.saveConnection({mode:'demo'});api.resetDemo();
 await api.mutate('device',{id:'living_light',on:false});
 assert.equal((await api.snapshot()).devices[0].on,false);
 await api.mutate('simulate',{id:'offline'});
 const offline=await api.snapshot();assert.equal(decorate(offline).temperatureText,'—');
 api.resetDemo();assert.equal((await api.snapshot()).devices[0].on,true);
});
test('API failure never falls back to invented demo success',async()=>{
 api.saveConnection({mode:'api',baseUrl:'http://127.0.0.1:9999',token:'local-test'});
 global.wx.request=o=>o.fail();
 await assert.rejects(()=>api.snapshot(),/无法连接/);
 await assert.rejects(()=>api.mutate('device',{id:'living_light',on:true}),/无法连接/);
 global.wx.request=o=>o.success({statusCode:401,data:{message:'未登录'}});
 await assert.rejects(()=>api.snapshot(),/未登录/);
});
test('API sends the expected path, authorization and action body',async()=>{
 let captured;global.wx.request=o=>{captured=o;o.success({statusCode:200,data:{data:seed()}});};
 await api.mutate('limits',{temperature:31,humidity:72});
 assert.equal(captured.url,'http://127.0.0.1:9999/v1/actions');
 assert.equal(captured.header.Authorization,'Bearer local-test');
 assert.deepEqual(captured.data,{action:'limits',input:{temperature:31,humidity:72}});
 api.saveConnection({mode:'demo'});
});
test('stale readings never appear as current environmental measurements',()=>{
 const s=seed(Date.now()-60000);assert.equal(decorate(s).temperatureText,'—');
 s.updatedAt=Date.now();s.sensorOk=false;assert.equal(decorate(s).humidityText,'—');
});
