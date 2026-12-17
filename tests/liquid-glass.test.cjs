'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');

// https://github.com/bilalgursen/liquid-glass/tree/eb79ea775ff7f099145a2731c4468dc756337fbf/src/components/liquid-glass
const original = {
  "dom-snapshot.ts": "75ed63f359151153fd4e94258f3fb415180452d32b0ddb22adc629475f48b04a",
  "engine.ts": "59740922602553684212aded79fae149e0284843b67629c0f46af0b89c3686d1",
  "glass-button-group.tsx": "f99e019b723401232abedbfe4b38e68a14d97535a3dc7847fbda38ec632bab40",
  "glass-button.tsx": "0d54e0b64d1592c38bad8e8f00254e37d3df82fb99ec846149068fcff24d31ad",
  "glass-card.tsx": "83cd1eb12d5e887bcd04331e3adc87a2d1ad0526c87276af31f4fa17269a3259",
  "glass-layer.tsx": "700aff9aeb168bcaa4a7e533ee5843f725902adab9f635f44620eb3ec23167c7",
  "glass-lens.tsx": "3eea7db919cba35a28b29cf6c2847f2568988e9935b814220dcc0ee84f44d0d9",
  "glass-popup.tsx": "8fd1d10ee9276c042a3642d1336326b5a15f9959f0acf93dc43418fcd9c67d96",
  "glass-select.tsx": "c8980ad251e0508c926aeef0f64af637309c491575e7dfa01da1f5a48f27a81f",
  "glass-tabs.tsx": "0f891be29507b71eca623f0801c62496c867de42ec7b0fb34f330655a97b714a"
};

test('Liquid Glass UI is vendored verbatim, with its renderer and lens intact', () => {
  for (const [name, hash] of Object.entries(original)) {
    const content = fs.readFileSync('src/renderer/components/liquid-glass/' + name);
    assert.equal(crypto.createHash('sha256').update(content).digest('hex'), hash, name);
  }
});

test('glass backdrop capture excludes live serial data and the command list', () => {
  const html = fs.readFileSync('src/renderer/index.html','utf8');
  for (const name of ['su-log-screen', 'su-command-list']) {
    assert.match(html, new RegExp('<div class="' + name + '"[^>]*data-glass-skip'));
  }
});
