'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {JSDOM} = require('jsdom');
const {build} = require('esbuild');
const {defaults} = require('../src/main/config.cjs');
const {payload} = require('../src/main/payload.cjs');
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
const tick = () => new Promise(resolve => setImmediate(resolve));
let bundle;

async function setup(t) {
  bundle ||= (await build({entryPoints:['src/renderer/app.mjs'],bundle:true,write:false,platform:'browser',format:'iife'})).outputFiles[0].text;
  const dom = new JSDOM(await fs.readFile('src/renderer/index.html','utf8'),{runScripts:'outside-only',url:'https://local.invalid/'});
  t.after(() => dom.window.close());
  const w = dom.window, writes = [], errors = [];
  w.TextDecoder = TextDecoder;
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.addEventListener('error', e => errors.push(e.error));
  const devices = [{id:'session-a',path:'COM5'}, {id:'session-b',path:'COM8'}, {id:'session-r',path:'RTT',kind:'rtt',rtt:{backend:'logger'}}];
  const snapshot = (id,status='connected') => ({id,status,baudRate:115200,rx:0,tx:0,periodic:null});
  let batch, unblock, seq=0, hold = false;
  w.serialAPI = {
    initialize:async () => ({version:'0.5.1',config:{...defaults(),devices}}),
    listPorts:async () => devices.slice(0,2), setAlwaysOnTop:async () => {},
    preview:async c => ({bytes:[...payload(c)]}), saveConfig:async () => {},
    open:async id => snapshot(id), close:async id => snapshot(id,'disconnected'),
    send:async (id,c) => {
      writes.push([id, payload(c).toString('hex')]);
      if (hold) await new Promise(resolve => {unblock = resolve;});
      return {status:'submitted'};
    },
    onBatch:f => {batch=f;}, onClosing:() => {}, ack:async () => {}
  };
  w.eval(bundle);
  await tick();
  const q = s => w.document.querySelector(s), el = n => q('[data-el="'+n+'"]');
  const input = el('input');
  const change = (x,value,type='change') => {
    x.value = value;
    x.dispatchEvent(new w.Event(type,{bubbles:true}));
  };
  const key = (key,opts={}) => {
    const e = new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...opts});
    input.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const connect = async () => {el('connect').click();await tick();};
  assert.equal(el('terminal-toggle'),null);
  assert.equal(el('terminal-input'),null);
  await connect();
  input.focus();
  t.after(() => assert.deepEqual(errors,[]));
  const rx = (text,id='session-a') => batch({events:[{type:'record',id,record:{
    seq:++seq,direction:'RX',time:new Date().toISOString(),length:Buffer.byteLength(text),
    dataBase64:Buffer.from(text).toString('base64')}}],states:[]});
  return {w,q,el,change,input,key,writes,connect,rx,type:text => change(input,text,'input'),
    hold:() => {hold=true;}, release:() => {hold=false;unblock();},
    snapshot:s => batch({events:[],states:[{...snapshot('session-a'),...s}]})};
}

test('single focused composer keeps plain Tab; only explicit Tab requests MSH completion', async t => {
  const {w,q,el,input,key,type,change,writes,rx} = await setup(t);
  type('zzzw');
  assert.ok(key('Tab'));
  assert.ok(!key('Tab',{shiftKey:true}));
  assert.equal(w.document.activeElement,input);
  assert.equal(input.value,'zzzw');
  assert.deepEqual(writes,[]);
  change(el('send-mode'),'hex');
  type('aa');
  rx('\r\nmsh />');
  assert.ok(key('Tab'));
  assert.deepEqual(writes,[]);
  change(el('send-mode'),'text');
  rx('\r\n[D] background\n');
  type('he');
  assert.ok(!key('Tab',{isComposing:true}));
  assert.ok(!key('Tab',{keyCode:229}));
  assert.deepEqual(writes,[]);
  assert.ok(key('Tab'));
  key('Tab');key('Tab',{repeat:true});key('Enter');
  assert.ok(!input.hidden && input.readOnly);
  assert.ok(q('[data-command-send]').disabled && el('periodic').disabled);
  assert.deepEqual(writes,[['session-a','686509']]);
  rx('he\b\b\r\nm');
  rx('sh />hel');
  await wait(40);
  rx('p\r\n[I] background task\n');
  await wait(180);
  assert.equal(input.value,'help');
  assert.equal(w.document.activeElement,input);
  assert.ok(!input.readOnly);
  rx('\r\n[I] running\r\n');
  key('Enter');
  await tick();
  assert.deepEqual(writes,[['session-a','686509'],['session-a','0d0a']]);
  assert.equal(input.value,'');
  assert.match(el('history').textContent,/help/);
});

test('MSH no-match, positive empty prompt cancel, and suffix-only execution',async t => {
  const {el,input,key,writes,rx,type} = await setup(t);
  rx('msh />');type('qw');key('Tab');
  rx('qw\b\b\r\nqw_foo\r\nqw_bar\r\nmsh />qw');await wait(170);
  assert.equal(input.value,'qw');
  assert.doesNotMatch(el('shell-status').textContent,/未确认/);
  type('other');
  key('Enter');
  assert.deepEqual(writes.map(x=>x[1]),['717709']);
  key('Escape');
  assert.deepEqual(writes.map(x=>x[1]),['717709','080809']);
  rx('\b \b\b \b\r\nmsh />');await wait(170);
  assert.equal(input.value,'other','cancel only clears the device line');
  assert.ok(el('shell-status').hidden);
  type('he');key('Tab');rx('\b\b\r\nmsh />help ');await wait(170);
  type('help details');key('Enter');await tick();
  assert.deepEqual(writes.slice(-2).map(x=>x[1]),['686509',Buffer.from('details\r\n').toString('hex')]);
});

test('unrelated redraws and timeouts cannot execute a trailing or different command',async t => {
  const {input,key,writes,rx,type,el} = await setup(t);
  rx('msh />');type('he');key('Tab');
  rx('he\b\b\r\nmsh />help');await wait(170);
  rx('\r\nmsh />another');await tick();
  key('Enter');
  assert.match(el('shell-status').textContent,/未确认/);
  assert.deepEqual(writes.map(x=>x[1]),['686509']);
  key('Escape');rx('\r\nmsh />');await wait(170);
  assert.ok(el('shell-status').hidden);
  type('hw');key('Tab');rx('different\r\nmsh />hw_write');
  await wait(1900);key('Enter');
  assert.equal(input.value,'hw');
  assert.match(el('shell-status').textContent,/未确认/);
  assert.deepEqual(writes.map(x=>x[1]),['686509','08'.repeat(96)+'09','687709']);
});

test('device completion never crosses a switched session or reconnect; read-only RTT never writes',async t => {
  const {q,el,input,key,writes,hold,release,snapshot,rx,type,connect} = await setup(t);
  rx('msh />');type('he');hold();key('Tab');
  q('[data-session="session-b"]').click();
  rx('he\b\b\r\nmsh />help');
  assert.equal(input.value,'');
  snapshot({status:'disconnected'});
  q('[data-session="session-a"]').click();
  await connect();
  key('Enter');key('Escape');
  assert.equal(input.value,'he');
  assert.deepEqual(writes,[['session-a','686509']]);
  release();
  rx('\r\nmsh />');await wait(170);
  assert.ok(el('shell-status').hidden);
  q('[data-session="session-r"]').click();await connect();
  rx('msh />','session-r');type('qq');key('Tab');key('Enter');
  assert.deepEqual(writes,[['session-a','686509']]);
});

test('no false MSH prompt from busy RX, in-line mentions, or truncated logger prefixes',async()=>{
  const {createShellCompletion} = await import('../src/renderer/shell-completion.mjs');
  const writes=[], s={id:'stress',status:'connected'};
  const shell=createShellCompletion({send:async(id,c)=>{writes.push(c.content);return{status:'submitted'};},
    changed(){},notice(){},adopt(){}});
  const rx=text=>shell.receive(s,Buffer.from(text).toString('base64'));
  for(let i=0;i<1500;i++)rx('I/driver: loading diagnostic instructions: msh />\n'.repeat(40));
  rx('Z'.repeat(4000)+'msh />'+' '.repeat(2042));
  assert.equal(shell.request(s,'qw',0),false);
  rx('\r\n\u001b[31mm\u001b[32ms');rx('h />\u001b[0m');
  assert.equal(shell.request(s,'qw',0),true);
  assert.deepEqual(writes,['qw\t']);
  shell.reset(s);
});
