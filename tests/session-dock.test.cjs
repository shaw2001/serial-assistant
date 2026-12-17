'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { build } = require('esbuild');
const { defaults } = require('../src/main/config.cjs');

test('original GlassTabs dock switches ports without opening/closing; explicit close affects only current session', async () => {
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
  async function until(predicate) {
    const deadline = Date.now() + 4000;
    while (!predicate()) {
      assert(Date.now() < deadline, 'Timed out waiting for the dock to update');
      await new Promise(r => setTimeout(r, 20));
    }
  }
  const config = defaults(), calls = [];
  config.devices = ['COM5','COM8','COM9'].map((device, n) => ({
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
    remove: async id => { calls.push(['remove',id]); },
    onBatch(){}, onClosing(){},
  };
  w.serialAPI = new Proxy(impl,{get:(t,k)=>t[k]||(async()=>({}))});
  try {
    w.eval(bundle.outputFiles[0].text);
    await until(() => radios().length === 3);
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
    q('[data-kit-session-close]').click();
    await until(() => selected() === 'COM8');
    assert.equal(radios().length,2);
    assert.equal(q('[data-control=sessions] canvas'),lens);
    assert.deepEqual(calls,[['open','session-0'],['remove','session-0']]);
    assert.deepEqual(errors,[]);
  } finally {
    w.close();
  }
});
