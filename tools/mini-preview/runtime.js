/* Thin WXML renderer for local visual/interaction review. The native sources are authoritative. */
(async function(){
const sources=await (await fetch('/sources')).json();
const css=sources['app.wxss'].replace(/([\d.]+)rpx/g,(_,n)=>(Number(n)*.5)+'px').replace(/^page\{/,'#app{');
document.querySelector('#app-style').textContent=css;
const modules={};let definition,current,route='',toastTimer,lastTab='home';
const errors=[];window.previewErrors=errors;
window.addEventListener('error',e=>errors.push(e.message));
window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
function normalize(base,rel){const parts=(base.split('/').slice(0,-1).join('/')+'/'+rel).split('/'),out=[];for(const p of parts){if(p==='..')out.pop();else if(p&&p!=='.')out.push(p);}return out.join('/');}
function requireFile(file){if(!file.endsWith('.js'))file+='.js';if(modules[file])return modules[file].exports;const module={exports:{}};modules[file]=module;new Function('require','module','exports','Page','App','wx',sources[file])((rel)=>requireFile(normalize(file,rel)),module,module.exports,d=>definition=d,()=>{},wx);return module.exports;}
function toast(title){const el=document.querySelector('#toast');el.textContent=title;el.style.display='block';clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.style.display='none',2200);}
const wx={
 getStorageSync:key=>JSON.parse(localStorage.getItem(key)||'null'),setStorageSync:(key,v)=>localStorage.setItem(key,JSON.stringify(v)),
 showToast:({title})=>toast(title),stopPullDownRefresh(){},
 showModal:o=>{const confirmed=o.showCancel===false?(alert(o.title+'\n\n'+o.content),true):confirm(o.title+'\n\n'+o.content);if(o.success)o.success({confirm:confirmed,cancel:!confirmed});},
 navigateTo:({url})=>navigate(url.split('/')[2],url.split('?')[1]),switchTab:({url})=>navigate(url.split('/')[2]),navigateBack:()=>navigate(lastTab),
 showActionSheet:o=>{const i=prompt(o.itemList.map((t,k)=>(k+1)+'. '+t).join('\n'),'1');const n=Number(i)-1;if(n>=0&&n<o.itemList.length&&o.success)o.success({tapIndex:n});},
 makePhoneCall:({phoneNumber})=>toast('浏览器不拨号：'+phoneNumber),
 request:o=>{fetch(o.url,{method:o.method||'GET',headers:o.header||{},body:o.data?JSON.stringify(o.data):undefined}).then(async r=>{let d=null;try{d=await r.json();}catch{}o.success&&o.success({statusCode:r.status,data:d});}).catch(()=>o.fail&&o.fail());},
 connectSocket:({url,protocols})=>{
   const ws=new WebSocket(url,protocols);ws.binaryType='arraybuffer';
   return {
     send:({data})=>ws.send(data),
     close:()=>ws.close(),
     onOpen:cb=>ws.addEventListener('open',()=>cb({})),
     onMessage:cb=>ws.addEventListener('message',e=>cb({data:e.data})),
     onClose:cb=>ws.addEventListener('close',()=>cb({})),
     onError:cb=>ws.addEventListener('error',e=>cb(e))
   };
 },
 createSelectorQuery:()=>{let selector,callback;const query={in(){return query;},select(s){selector=s;return query;},boundingClientRect(cb){callback=cb;return query;},exec(){callback(document.querySelector(selector)?.getBoundingClientRect());}};return query;},
 createCanvasContext:id=>{
   const c=document.getElementById(id);c.width=c.clientWidth*2;c.height=c.clientHeight*2;const ctx=c.getContext('2d');ctx.scale(2,2);
   return new Proxy(ctx,{get(t,p){if(p==='draw')return()=>{};if(p==='setFontSize')return v=>t.font=v+'px system-ui';const map={setTextAlign:'textAlign',setFillStyle:'fillStyle',setStrokeStyle:'strokeStyle',setLineWidth:'lineWidth'};if(map[p])return v=>t[map[p]]=v;return typeof t[p]==='function'?t[p].bind(t):t[p];}});
 }
};
function expr(code,data){try{return new Function('data','with(data){return ('+code+')}')(data);}catch{return undefined;}}
function binding(value,data){const full=value.match(/^{{([^{}]*)}}$/);if(full)return expr(full[1],data);return value.replace(/{{([\s\S]*?)}}/g,(_,code)=>expr(code,data)??'');}
function parse(xml){return new DOMParser().parseFromString('<body>'+xml.replace(/<([\w-]+)([^>]*?)\/>/g,'<$1$2></$1>')+'</body>','text/html').body;}
const common=parse(sources['templates/common.wxml']);
function renderNode(node,data,parent){
 if(node.nodeType===3){parent.appendChild(document.createTextNode(binding(node.textContent,data)??''));return;}
 if(node.nodeType!==1)return;
 const tag=node.tagName.toLowerCase();if(tag==='import')return;
 if(node.hasAttribute('wx:for')){const values=binding(node.getAttribute('wx:for'),data)||[];values.forEach((item,index)=>{const clone=node.cloneNode(true);clone.removeAttribute('wx:for');renderNode(clone,Object.assign({},data,{item,index}),parent);});return;}
 if(node.hasAttribute('wx:if')&&!binding(node.getAttribute('wx:if'),data))return;
 if(tag==='template'){const t=common.querySelector('template');if(t){Array.from(t.content.childNodes).forEach(n=>renderNode(n,data,parent));}return;}
 if(tag==='block'){Array.from(node.childNodes).forEach(n=>renderNode(n,data,parent));return;}
 const el=document.createElement((tag==='switch'||tag==='slider')?'input':tag);
 for(const attr of node.attributes){if(attr.name.startsWith('wx:')||attr.name.startsWith('bind'))continue;const v=binding(attr.value,data);if(['disabled','checked'].includes(attr.name)){el[attr.name]=!!v;}else if(attr.name==='value'){el.value=v??'';}else el.setAttribute(attr.name,v??'');}
 if(tag==='switch'){el.type='checkbox';el.className='wx-switch';}
 if(tag==='slider'){el.type='range';el.style.width='100%';}
 if(tag==='input'&&node.hasAttribute('password'))el.type='password';
 const events={bindtap:'click',bindinput:'input',bindchange:'change'};
 for(const [attr,type]of Object.entries(events)){const method=node.getAttribute(attr);if(method)el.addEventListener(type,event=>{const value=tag==='switch'?el.checked:(tag==='slider'?Number(el.value):el.value);current[method]({detail:{value},currentTarget:{dataset:{...el.dataset}},target:el});});}
 Array.from(node.childNodes).forEach(n=>renderNode(n,data,el));parent.appendChild(el);
}
function render(){
 const active=document.activeElement,field=active?.dataset?.field,start=active?.selectionStart,end=active?.selectionEnd;
 const app=document.querySelector('#app');app.replaceChildren();const tree=parse(sources['pages/'+route+'/index.wxml']);Array.from(tree.childNodes).forEach(n=>renderNode(n,current.data,app));
 if(field){const next=app.querySelector('[data-field="'+field+'"]');if(next){next.focus({preventScroll:true});try{next.setSelectionRange(start,end);}catch{}}}
}
const tabs=[['home','⌂','守护'],['devices','▦','设备'],['trends','⌁','环境'],['alerts','♧','消息'],['family','♡','家人']];
function navigate(name,query){
 if(tabs.some(t=>t[0]===name))lastTab=name;const options=Object.fromEntries(new URLSearchParams(query||''));
 if(current?.onUnload)current.onUnload();route=name;const file='pages/'+name+'/index.js';delete modules[file];definition=null;requireFile(file);current=definition;current.data=JSON.parse(JSON.stringify(current.data));
 current.setData=function(update,callback){for(const[k,v]of Object.entries(update)){const parts=k.split('.');let target=this.data;for(const p of parts.slice(0,-1)){target[p]=target[p]||{};target=target[p];}target[parts.at(-1)]=v;}render();if(callback)callback();};
 document.querySelector('#title').textContent=JSON.parse(sources['pages/'+name+'/index.json']).navigationBarTitleText;
 document.querySelector('#back').style.display=tabs.some(t=>t[0]===name)?'none':'block';
 document.querySelector('#tabs').replaceChildren();tabs.forEach(([key,icon,label])=>{const b=document.createElement('button');b.className=key===name?'selected':'';b.innerHTML='<span class="tab-icon">'+icon+'</span>'+label;b.onclick=()=>navigate(key);document.querySelector('#tabs').appendChild(b);});
 if(current.onLoad)current.onLoad(options);render();if(current.onShow)current.onShow();if(current.onReady)current.onReady();document.querySelector('#viewport').scrollTop=0;
}
document.querySelector('#back').onclick=()=>navigate(lastTab);window.previewNavigate=navigate;window.previewCurrent=()=>current;
navigate('home');
})();
