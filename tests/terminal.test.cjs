'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {JSDOM} = require('jsdom');
const {build} = require('esbuild');
const {defaults} = require('../src/main/config.cjs');
const {payload} = require('../src/main/payload.cjs');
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
  let batch, unblock, hold = false;
  w.serialAPI = {
    initialize:async () => ({version:'0.5.0',config:{...defaults(),devices}}),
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
  const input = el('terminal-input'), toggle = el('terminal-toggle');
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
  assert.ok(toggle.disabled);
  await connect();
  assert.ok(!toggle.disabled);
  t.after(() => assert.deepEqual(errors,[]));
  return {w,q,el,change,input,toggle,key,writes,connect,type:text => change(input,text,'input'),
    hold:() => {hold=true;}, release:() => {hold=false;unblock();},
    snapshot:s => batch({events:[],states:[{...snapshot('session-a'),...s}]})};
}

test('terminal sends only committed text, bare Tab and selected Enter in order; local draft is untouched', async t => {
  const {q,el,input,toggle,change,type,key,writes,hold,release} = await setup(t);
  change(el('input'),'draft','input');
  toggle.click();
  assert.equal(input.ownerDocument.activeElement,input);
  assert.equal(q('[data-send-mode="text"]').getAttribute('aria-pressed'),'false');
  assert.ok(el('periodic').disabled && q('[data-command-send]').disabled);
  hold();
  type('h'); type('e');
  assert.ok(key('Tab'));
  key('Tab',{repeat:true});
  assert.ok(!key('Tab',{shiftKey:true}));
  key('Enter');
  key('Enter',{repeat:true});
  assert.deepEqual(writes,[['session-a','68']]);
  release();
  await tick();
  assert.deepEqual(writes.map(x=>x[1]),['68','65','09','0d0a']);
  change(el('ending'),'none');
  input.focus();
  key('Backspace'); key('Enter');
  await tick();
  assert.deepEqual(writes.slice(-2).map(x=>x[1]),['08','0d']);
  key('Escape');
  assert.ok(input.hidden);
  assert.equal(el('input').value,'draft');
  assert.equal(el('history').options.length,1);
});

test('terminal IME commits once, ignores confirmation and rejects control paste or oversize paste',async t => {
  const {w,input,toggle,key,writes} = await setup(t);
  toggle.click();
  input.dispatchEvent(new w.CompositionEvent('compositionstart'));
  input.value='zh';
  input.dispatchEvent(new w.InputEvent('input',{isComposing:true}));
  key('Enter'); key('Tab',{isComposing:true});
  assert.equal(writes.length,0);
  input.dispatchEvent(new w.CompositionEvent('compositionend',{data:'中'}));
  input.value='中';
  input.dispatchEvent(new w.InputEvent('input',{inputType:'insertFromComposition'}));
  key('Enter',{keyCode:229});
  for (const text of ['ps\r\n','\x03','a'.repeat(513),' -h']) {
    const e = new w.Event('paste',{cancelable:true});
    e.clipboardData={getData:()=>text};
    input.dispatchEvent(e);
    assert.ok(e.defaultPrevented);
  }
  await tick();
  assert.deepEqual(writes.map(x=>x[1]),['e4b8ad','202d68']);
});

test('HEX, disconnect, periodic and session switch discard queued keys; read-only RTT never enables',async t => {
  const {q,el,input,toggle,type,key,writes,hold,release,snapshot,connect} = await setup(t);
  for (const action of [()=>q('[data-send-mode="hex"]').click(),()=>snapshot({status:'disconnected'}),
    ()=>snapshot({periodic:{count:1,skipped:0}}),()=>q('[data-session="session-b"]').click()]) {
    toggle.click();
    hold();
    type('a'); key('Tab'); key('Enter');
    action();
    assert.ok(input.hidden);
    assert.ok(toggle.disabled);
    release();
    await tick();
    q('[data-session="session-a"]').click();
    snapshot({});
    q('[data-send-mode="text"]').click();
    assert.ok(!toggle.disabled);
  }
  q('[data-session="session-r"]').click();
  await connect();
  assert.ok(toggle.disabled && el('send').disabled);
  assert.deepEqual(writes,Array.from({length:4},()=>['session-a','61']));
});

test('queue saturation and encoding errors fail closed and do not submit a trailing Enter',async t => {
  const {el,input,toggle,type,key,writes,hold,release,change} = await setup(t);
  toggle.click();
  hold();
  for (let n=0;n<70;n++) type('x');
  assert.ok(input.hidden);
  release();
  await tick();
  change(el('encoding'),'ascii');
  toggle.click();
  type('中文'); key('Enter');
  await tick();
  assert.ok(input.hidden);
  assert.match(el('notice').textContent,/写入失败/);
  assert.deepEqual(writes,[['session-a','78']]);
});
