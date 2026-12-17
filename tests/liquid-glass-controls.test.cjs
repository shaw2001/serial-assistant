'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { JSDOM, VirtualConsole } = require('jsdom');
const { build } = require('esbuild');
const { defaults } = require('../src/main/config.cjs');

// Official upstream files copied byte-for-byte from eb79ea775ff7f099145a2731c4468dc756337fbf.
const originals = {
  'Switch.tsx': '68242fa544831deb1a6b0469a8b35d9588f4d8c0077181864bf5946b9d77a7eb',
  'Checkbox.tsx': '3e81f40eddb35b868473ef1c316ae33ec906f7c5dc17280822b3e2ae1e600a97',
  'shared.ts': '937b517cdb394f49d508c33f4ae6c18e31dd4d1cae79e9290ee8dfb46ab3e362',
  'glass/draw.ts': '3252e6996a439af0179579173fafc39cddfd588be8d803f188ad64fa4859ee69',
  'glass/physics.ts': 'bff75e98981989b20adf305e28983ed0adccee2223ef97573b109749f16c62f4',
  'glass/runtime.ts': '0517c1c8b9eb28d8d0a87bd345e4500f957ed098923a269559b01ca18ed803f1',
  'glass/tokens.ts':
    'c627c1be17e2ef26489eba8df7559d3acecf9e7da202f7e66b8df76c373a2d84',
  'glass/useGlassCanvas.ts': '7b3a969204b9b573e116cf65b97d612168729e4187f9d43e02d6823742162926',
};
test('Liquid Glass switches, checkboxes and rendering helpers are original upstream sources', () => {
  for (const [name,hash] of Object.entries(originals)) {
    const bytes = fs.readFileSync('src/renderer/components/liquid-glass/controls/'+name);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), hash, name);
  }
});

test('fixed original controls forward actions and survive missing WebGL or rejected capture', async () => {
  const bundle = await build({entryPoints:['src/renderer/browser.jsx'],alias:{'@':path.resolve('src/renderer')},
    jsx:'automatic',bundle:true,platform:'browser',minify:true,write:false});
  const dom = new JSDOM(fs.readFileSync('src/renderer/index.html','utf8'), {
    runScripts:'outside-only',url:'https://local.invalid/',pretendToBeVisual:true,virtualConsole:new VirtualConsole(),
  });
  const w=dom.window,q=s=>w.document.querySelector(s);
  const control=(key,role='button')=>q('[data-primary-kit="'+key+'"] '+(role==='button'?'button':'[role="'+role+'"]'));
  const checked=(key,role='switch')=>control(key,role)?.getAttribute('aria-checked');
  const config=defaults(),errors=[],captures=[],top=[];
  config.devices=[{id:'session-test',path:'COM5'}];
  w.TextDecoder=TextDecoder;
  w.HTMLCanvasElement.prototype.getContext=()=>null;
  w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.ResizeObserver=class {observe(){} unobserve(){} disconnect(){}};
  w.IntersectionObserver=w.ResizeObserver;
  w.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
  Object.defineProperty(w.document,'fonts',{value:{ready:Promise.resolve(),check:()=>true}});
  w.addEventListener('error',e=>errors.push(e.error));
  const connected={id:'session-test',path:'COM5',status:'connected',rx:0,tx:0,errors:0,capture:false};
  let failCapture=false;
  w.serialAPI=new Proxy({
    initialize:async()=>({config,version:'0.5.1',platform:'win32'}),
    listPorts:async()=>[{path:'COM5'}],preview:async()=>({bytes:[]}),
    open:async()=>connected,
    setCapture:async(id,on)=>{captures.push(on);if(failCapture)throw Error('capture blocked');return {...connected,capture:on};},
    setAlwaysOnTop:async on=>top.push(on),onBatch(){},onClosing(){},
  },{get:(impl,key)=>impl[key]|| (async()=>({}))});
  const until=async test=>{const stop=Date.now()+2500;while(!test()){assert(Date.now()<stop,'Control not updated');await new Promise(r=>setTimeout(r,20));}};
  try {
    w.eval(bundle.outputFiles[0].text);
    await until(()=>checked('capture')==='false'&&q('[data-control=connect] button')?.disabled===false);
    q('[data-control=connect] button').click();
    await until(()=>q('[data-el=connect]').textContent==='断开');
    control('capture','switch').click();
    await until(()=>checked('capture')==='true');
    failCapture=true;
    control('capture','switch').click();
    await until(()=>q('[data-el=notice]').textContent==='capture blocked'&&checked('capture')==='true');
    assert.deepEqual(captures,[true,false]);
    assert.equal(q('[data-el=capture]').checked,true);
    assert.equal(control('capture','switch').querySelector('canvas').hasAttribute('width'),false);
    control('toggle-meta','switch').click();
    await until(()=>checked('toggle-meta')==='false'&&checked('show-meta','checkbox')==='false');
    assert.equal(checked('show-meta','checkbox'),'false');
    control('toggle-display').click();
    await until(()=>control('toggle-display').getAttribute('aria-expanded')==='true');
    assert.equal(q('[data-el=display-pop]').hidden,false);
    control('only-matches','checkbox').click();
    await until(()=>checked('only-matches','checkbox')==='true');
    assert.equal(q('[data-el=only-matches]').checked,true);
    control('more').click();
    await until(()=>control('more').getAttribute('aria-expanded')==='true');
    control('always-top','switch').click();
    await until(()=>checked('always-top')==='true');
    assert.equal(q('[data-el=more-pop]').hidden,false);
    assert.deepEqual(top,[false,true]);
    assert.deepEqual(errors,[]);
  } finally {w.close();}
});
