'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom'),{build}=require('esbuild');
const {defaults}=require('../src/main/config.cjs');

test('memory heartbeat only reports counts, never serial contents or user input',async()=>{
  const bundle=await build({entryPoints:['src/renderer/app.mjs'],bundle:true,write:false,format:'iife',platform:'browser'});
  const dom=new JSDOM(fs.readFileSync('src/renderer/index.html','utf8'),{runScripts:'outside-only',url:'https://local.invalid/'}),w=dom.window;
  let sample,batch;
  const reports=[];
  const set=w.setInterval.bind(w);
  w.setInterval=(fn,ms,...args)=>{if(ms===15000)sample=fn;return set(fn,ms,...args);};
  w.TextDecoder=TextDecoder;
  w.serialAPI={initialize:async()=>({config:defaults(),version:'test'}),listPorts:async()=>[],setAlwaysOnTop:async()=>{},preview:async()=>({bytes:[]}),onClosing:()=>{},saveConfig:async()=>{},onBatch:f=>batch=f,ack:async()=>{},diag:async text=>{if(text.startsWith('memory '))reports.push(text);}};
  try{
    w.eval(bundle.outputFiles[0].text);await new Promise(r=>setTimeout(r,40));
    sample();assert.equal(reports.length,0);
    const id=w.document.querySelector('[data-session]').dataset.session;
    const data=Buffer.from('secret-payload\n'),dataBase64=data.toString('base64');
    batch({events:[{id,type:'record',record:{seq:1,time:new Date().toISOString(),direction:'RX',length:data.length,dataBase64}}],states:[{id,status:'connected',path:'secret-path',baudRate:115200,rx:data.length,tx:0,errors:0}]});
    w.document.querySelector('[data-el="input"]').value='secret-draft';
    sample();
    assert.equal(reports.length,1);assert.match(reports[0],/^memory renderer( [a-zA-Z]+=-?\d+)+$/);
    assert.match(reports[0],/ rows=1 parts=1 /);assert(!reports[0].includes(dataBase64));
  }finally{w.close();}
});
