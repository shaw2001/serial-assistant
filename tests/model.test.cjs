'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
let LogModel,LOG_ROW_CAP;test.before(async()=>{({LogModel,LOG_ROW_CAP}=await import('../src/renderer/model.mjs'));});
const r=(seq,data,direction='RX')=>({seq,time:new Date().toISOString(),direction,length:data.length,dataBase64:data.toString('base64')});
test('UTF-8 split at every byte, fragmented CRLF, and multiple lines preserve original bytes',()=>{
  const data=Buffer.from('温度=24.6\r\n电流=12.0\nEND');
  for(let split=1;split<data.length;split++){const m=new LogModel();m.append(r(1,data.subarray(0,split)));m.append(r(2,data.subarray(split)));assert.deepEqual(m.rows.map(x=>x.text),['温度=24.6','电流=12.0','END']);assert.deepEqual(Buffer.concat(m.rows.flatMap(x=>x.parts.map(p=>Buffer.from(p)))),data);}
});
test('GBK decoding survives fragmentation and invalid binary remains inspectable',()=>{
  const m=new LogModel('gbk');m.append(r(1,Buffer.from([0xce])));m.append(r(2,Buffer.from([0xc2,0xb6])));m.append(r(3,Buffer.from([0xc8,0x0d])));m.append(r(4,Buffer.from([0x0a])));assert.deepEqual(m.rows.map(x=>x.text),['温度']);
  const b=new LogModel();const raw=Buffer.from(Array.from({length:256},(_,i)=>i));b.append(r(1,raw));assert.deepEqual(Buffer.concat(b.rows.flatMap(x=>x.parts.map(p=>Buffer.from(p)))),raw);assert(b.rows.some(x=>x.text.includes('␀')));
});
test('TX uses actual bytes; decoding changes do not alter raw buffers',()=>{
  const m=new LogModel();m.append(r(1,Buffer.from('ps\r\n'),'TX'));assert.equal(m.rows[0].text,'ps');assert.deepEqual([...m.prefix(m.rows[0])],[112,115,13,10]);m.setEncoding('gbk');assert.equal(m.records[0].dataBase64,Buffer.from('ps\r\n').toString('base64'));
});
test('newline-heavy traffic and encoding rebuild stay bounded; ASCII retains raw high bytes',()=>{
  const m=new LogModel();m.append(r(1,Buffer.alloc(65536,10)));assert.equal(m.rows.length,50000);assert.equal(m.trimmed,15536);
  m.setEncoding('gbk');assert.equal(m.rows.length,50000);assert(m.rowBytes<=64*1024*1024);
  const a=new LogModel('ascii');a.append(r(1,Buffer.from([65,0,128,255])));assert.equal(a.rows[0].text,'A␀��');assert.deepEqual([...a.prefix(a.rows[0])],[65,0,128,255]);
});
test('configurable CRLF/LF/CR/none/batch rules survive split delimiters and preserve raw bytes',()=>{
  const raw=Buffer.from('A\r\nB\nC\rD');
  const expected={auto:['A','B','C','D'],crlf:['A','B␊C␍D'],lf:['A␍','B','C␍D'],cr:['A','␊B␊C','D'],none:['A␍␊B␊C␍D']};
  for(const [rule,texts]of Object.entries(expected))for(let split=1;split<raw.length;split++){const m=new LogModel('utf-8',rule);m.append(r(1,raw.subarray(0,split)));m.append(r(2,raw.subarray(split)));assert.deepEqual(m.rows.map(x=>x.text),texts,rule+' at '+split);assert.deepEqual(Buffer.concat(m.rows.flatMap(x=>x.parts.map(p=>Buffer.from(p)))),raw);m.setNewline('none');assert.deepEqual(m.rows.map(x=>x.text),expected.none);}
  const m=new LogModel('utf-8','batch');m.append(r(1,Buffer.from('A\r\n')));m.append(r(2,Buffer.from('B')));assert.deepEqual(m.rows.map(x=>x.text),['A␍␊','B']);
});

test('log pane keeps 50,000 lines; raw records stay bounded but cover the retained lines',()=>{
  assert.equal(LOG_ROW_CAP,50000);
  const m=new LogModel();for(let i=1;i<=70000;i++)m.append(r(i,Buffer.from('line '+i+'\n')));
  assert.equal(m.rows.length,50000);assert.equal(m.rows.at(-1).text,'line 70000');assert.equal(m.rows[0].text,'line 20001');
  assert(m.records.length>=50000&&m.records.length<=62500,'records '+m.records.length);
  assert.equal(m.records.at(-1).seq,70000);
});

test('dense control bytes do not allocate a raw fragment per byte; rebuild and HEX stay lossless',()=>{
  for(const [mode,byte,symbol] of [['crlf',10,'␊'],['lf',13,'␍'],['cr',10,'␊'],['none',0,'␀'],['auto',0,'␀']]){
    const m=new LogModel('utf-8',mode),chunk=Buffer.alloc(65536,byte);
    for(let i=1;i<=8;i++)m.append(r(i,chunk));
    assert.equal(m.rowCount,64);assert.equal(m.rowBytes,524288);
    assert.equal(m.partCount,m.rowCount);
    for(const row of m.rows){
      assert.equal(row.parts.length,1);
      assert.equal(row.text,symbol.repeat(8192));
      assert.deepEqual(Buffer.from(m.prefix(row,8192)),chunk.subarray(0,8192));
    }
    m.setEncoding('ascii');assert.equal(m.partCount,64);
    m.clear();assert.equal(m.rowCount,0);assert.equal(m.partCount,0);
  }
});

test('tiny reads are bounded by a separate fragment budget and preserve source IDs',async()=>{
  const {LOG_PART_CAP}=await import('../src/renderer/model.mjs');
  const m=new LogModel('utf-8','none'),one=r(0,Buffer.from('a'));
  for(let seq=1;seq<=LOG_PART_CAP+10;seq++)m.append({...one,seq});
  assert(m.trimmed>0);assert(m.partCount<=LOG_PART_CAP);
  assert.equal(m.partCount,m.rows.reduce((n,row)=>n+row.parts.length,0));
  assert.equal(m.rows.at(-1).sources.at(-1),LOG_PART_CAP+10);
  assert.equal(m.rowBytes,m.partCount);
  m.setNewline('auto');assert.equal(m.partCount,m.records.length);
});

test('zero-byte SYS diagnostics still count toward the row and record budgets',()=>{
  const m=new LogModel(),text='warning'.repeat(100);
  m.append({...r(1,Buffer.alloc(0),'SYS'),text});
  assert.equal(m.rowBytes,2*text.length);assert(m.recordBytes>=m.rowBytes);
  m.clear();assert.equal(m.rowBytes,0);assert.equal(m.recordBytes,0);
});
