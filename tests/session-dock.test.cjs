'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { build } = require('esbuild');
const { defaults } = require('../src/main/config.cjs');

test('original GlassTabs dock switches ports and closes any tab without remounting the active session', async () => {
  const bundle = await build({
    entryPoints: ['src/renderer/browser.jsx'], alias: {'@': path.resolve('src/renderer')}, jsx: 'automatic',
    bundle: true, platform: 'browser', write: false, minify: true,
  });
  const dom = new JSDOM(await fs.readFile('src/renderer/index.html', 'utf8'), {
    runScripts: 'outside-only', url: 'https://local.invalid/', pretendToBeVisual: true,
  });
  const w = dom.window, q = s => w.document.querySelector(s);
  const radios = () => [...w.document.querySelectorAll('[data-control=sessions] [role=radio]')];
  const selected = () => q('[data-control=sessions] [aria-checked=true]')?.textContent;
  const close = n => q('[data-kit-session-close="session-' + n + '"]');
  async function until(predicate) {
    const deadline = Date.now() + 4000;
    while (!predicate()) {
      assert(Date.now() < deadline, 'Timed out waiting for the dock to update');
      await new Promise(r => setTimeout(r, 20));
    }
  }
  const config = defaults(), calls = [];
  let batch, release;
  config.devices = ['COM5','COM8','COM9','COM11'].map((device, n) => ({
    id: 'session-' + n, path: device, baud: 115200, receiveEncoding: 'utf-8',
  }));
  w.TextDecoder = TextDecoder;
  Object.defineProperty(w.document,'fonts',{value:{ready:Promise.resolve(),check:()=>true}});
  w.HTMLCanvasElement.prototype.getContext = () => null; // Kit's own no-WebGL fallback.
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.ResizeObserver = class { observe(){} unobserve(){} disconnect(){} };
  w.IntersectionObserver = w.ResizeObserver;
  w.matchMedia = () => ({matches:false,addEventListener(){},removeEventListener(){}});
  const errors = [];
  w.addEventListener('error', e => errors.push(e.error));
  const status = (id,o) => ({id,path:o.path,baudRate:o.baudRate,status:'connected',rx:0,tx:0,recorded:0,errors:0,capture:false});
  const impl = {
    initialize: async () => ({config,version:'0.5.1', platform:'win32'}),
    listPorts: async () => config.devices.map(d => ({path:d.path})),
    preview: async () => ({bytes:[]}),
    open: async (id,o) => { calls.push(['open',id]);return status(id,o); },
    remove: async id => {
      calls.push(['remove',id]);
      if(id==='session-1')await new Promise(resolve=>release=resolve);
    },
    onBatch:fn=>batch=fn, onClosing(){},
  };
  w.serialAPI = new Proxy(impl,{get:(t,k)=>t[k]||(async()=>({}))});
  try {
    w.eval(bundle.outputFiles[0].text);
    await until(() => radios().length === 4);
    assert.equal(selected(),'COM5');
    const lens = q('[data-control=sessions] canvas');
    q('[data-control=connect] button').click();
    await until(() => /COM5 · 已连接/.test(radios()[0].getAttribute('aria-label')));
    radios()[1].click();
    await until(() => selected() === 'COM8');
    assert.equal(q('#su2-workspace').getAttribute('aria-labelledby'),'su-kit-port-session-1');
    assert.equal(q('[data-control=sessions] canvas'),lens);
    radios()[1].dispatchEvent(new w.KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}));
    await until(() => selected() === 'COM5');
    assert.deepEqual(calls,[['open','session-0']]);
    assert.equal(w.document.querySelectorAll('[data-kit-session-close]').length,4);
    assert.equal(radios().some(r=>r.querySelector('button')),false,'close buttons are not inside radios');

    // Open the middle port, then close it without changing COM5's active view.
    radios()[1].click();
    await until(() => selected() === 'COM8');
    q('[data-control=connect] button').click();
    await until(() => /COM8 · 已连接/.test(radios()[1].getAttribute('aria-label')));
    radios()[0].click();
    await until(() => selected() === 'COM5');
    const input=q('[data-el="input"]'), screen=q('[data-el="screen"]');
    input.value='keep this draft'; input.setSelectionRange(4,4); screen.scrollTop=77;
    batch({events:[{id:'session-0',type:'record',record:{seq:1,time:new Date(0).toISOString(),direction:'RX',dataBase64:btoa('keep log\n'),length:9}}],states:[]});
    await until(() => q('[data-el="logs"] .su-log-row'));
    screen.scrollTop=77;
    const log=q('[data-el="logs"] .su-log-row');
    close(1).click();
    await until(() => release);
    close(2).click(); // A second close while native remove is pending must not race.
    assert.equal(radios().length,4);
    release();
    await until(() => radios().length===3);
    assert.equal(selected(),'COM5');
    assert.equal(input.value,'keep this draft');
    assert.equal(input.selectionStart,4);
    assert.equal(screen.scrollTop,77);
    assert.equal(q('[data-el="logs"] .su-log-row'),log);
    assert.deepEqual(calls,[['open','session-0'],['open','session-1'],['remove','session-1']]);

    // Delete is local to the focused radio. A middle removal chooses its right neighbor.
    radios()[1].click();
    await until(() => selected() === 'COM9');
    radios()[1].focus();
    radios()[1].dispatchEvent(new w.KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));
    await until(() => selected() === 'COM11');
    assert.equal(radios().length,2);
    assert.equal(q('[data-control=sessions] canvas'),lens);
    q('[data-control=connect] button').click();
    await until(() => /COM11 · 已连接/.test(radios()[1].getAttribute('aria-label')));
    batch({events:[],states:[{...status('session-3',{path:'COM11',baudRate:115200}),capture:true}]});
    close(3).click();
    assert.match(q('[data-el=dialog-title]').textContent,/COM11/);
    assert.match(q('[data-el=dialog-body]').textContent,/已落盘的日志文件不会删除/);
    q('[data-el=dialog-body] [data-action=close-dialog]').click();
    assert.equal(radios().length,2);
    assert.equal(calls.filter(([verb])=>verb==='remove').length,1);
    close(3).click();
    q('[data-confirm-close-session]').click();
    await until(() => selected() === 'COM5'); // Last selected tab falls back left.
    assert.equal(radios().length,1);
    assert.equal(q('[data-kit-session-close]'),null);
    assert(!radios()[0].hasAttribute('aria-keyshortcuts'));
    assert.deepEqual(calls,[['open','session-0'],['open','session-1'],['remove','session-1'],['open','session-3'],['remove','session-3']]);
    assert.deepEqual(errors,[]);
  } finally {
    w.close();
  }
});
