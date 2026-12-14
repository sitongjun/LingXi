// Local browser preview of the actual WXML/WXSS and Page modules; not a WeChat runtime.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../miniprogram');
const port = Number(process.env.LINGXI_PREVIEW_PORT || 4173);
const server = http.createServer((req,res) => {
  const url = new URL(req.url, 'http://localhost');
  res.setHeader('Cache-Control','no-store');
  if (url.pathname === '/sources') {
    const files = {};
    function walk(dir) {
      for(const item of fs.readdirSync(dir,{withFileTypes:true})) {
        const file=path.join(dir,item.name);
        if(item.isDirectory() && !['tests','assets'].includes(item.name))walk(file);
        else if(item.isFile() && /\.(js|json|wxss|wxml)$/.test(item.name))files[path.relative(root,file).replaceAll('\\','/')]=fs.readFileSync(file,'utf8');
      }
    }
    walk(root);res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(files));return;
  }
  const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (!['index.html','runtime.js'].includes(name)) {res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type', name.endsWith('.js')?'application/javascript; charset=utf-8':'text/html; charset=utf-8');
  res.end(fs.readFileSync(path.join(__dirname,name)));
});
server.listen(port,'127.0.0.1',()=>console.log('LingXi browser preview: http://127.0.0.1:'+port+' (simulation only)'));
