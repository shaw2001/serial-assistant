'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
let compileSearch,startCompletion,advanceCompletion;
test.before(async()=>{
  ({compileSearch}=await import('../src/renderer/search.mjs'));
  ({startCompletion,advanceCompletion}=await import('../src/renderer/completion.mjs'));
});

test('literal OR branches, phrases, mixed text/hex and Unicode highlight positions',()=>{
  const q=compileSearch('UART 例子 | "AT+CSQ?" | "[x] | .+" | "AB 01" 数据');
  assert(q.match('例子: uArT'));assert(!q.match('UART'));
  assert(q.match('AT+CSQ?'));assert(!q.match('ATTTTCSQ'));
  assert(q.match('[x] | .+'));assert(!q.match('[x] other'));
  assert(q.match('数据','00 AB 01'));assert(!q.match('数据','AB 20 01'));
  const text='İ😃UART: 例子 [x]';
  assert.deepEqual(q.ranges(text,q.match(text)).map(({start,end})=>text.slice(start,end)),['UART','例子']);
  assert(compileSearch('foo\\|bar').match('foo|bar'));
});

test('dense matches and overlapping words stay bounded, no untrusted regexes',()=>{
  const q=compileSearch('a aa aaa'),raw='a'.repeat(8192);
  assert(q.match(raw));assert(q.ranges(raw,q.match(raw)).length<=24);
  assert.equal(compileSearch('a').ranges(raw,1).length,24);
  const overlap=compileSearch('ab bc');
  assert.deepEqual(overlap.ranges('abc',1),[{start:0,end:3,type:'search'}]);
  assert(compileSearch('a '.repeat(25)).error);assert(compileSearch('a'.repeat(257)).error);
  assert(!compileSearch('(a+)+$').match(raw));
});

test('complete only the current token from local text; do not append arguments or control bytes',()=>{
  const history=['list_timer -d','list_timer -x','list_timer -d','list\nsecret','list\x1b','list\t'].map(content=>({mode:'text',content}));
  const commands={group:[{content:'list_extra',mode:'hex'}]};
  const apply=(value,caret=value.length)=>{
    const cycle=startCompletion(value,caret,history,commands);
    advanceCompletion(cycle);return cycle;
  };
  assert.equal(apply('li').current,'list_timer');
  assert.equal(apply('li_timer',2).current,'list_timer');
  const args=apply('list_timer -');
  assert.equal(args.current,'list_timer -');advanceCompletion(args);assert.equal(args.current,'list_timer -d');
  advanceCompletion(args);assert.equal(args.current,'list_timer -x');
  assert.equal(startCompletion('LIST',4,history,commands),null);
  assert.equal(startCompletion('li',2,[],commands),null);
});
