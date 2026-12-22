import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { LogModel } from '../../src/renderer/model.mjs'
import { createShellCompletion } from '../../src/renderer/shell-completion.mjs'
const dir=process.argv[2]
let deliver,result,released=0
const window={chrome:{webview:{
 addEventListener(name,callback){assert.equal(name,'sharedbufferreceived');deliver=callback},
 releaseBuffer(buf){released++;structuredClone(buf,{transfer:[buf]})}
}},__nativeResolve(id,r){assert.equal(id,17);result=r}}
vm.runInNewContext(fs.readFileSync('shared.js','utf8'),{window,TextDecoder,Uint8Array,DataView})
function send(name){
 const buf=Uint8Array.from(fs.readFileSync(dir+'/'+name)).buffer
 deliver({getBuffer:()=>buf,additionalData:{serialBatch:17}})
 assert.equal(buf.byteLength,0)
 assert.equal(result.ok,true)
 return result.value
}
for(const size of [64,4096]){
 const raw=send(size+'.bin')
 const legacy=JSON.parse(fs.readFileSync(dir+'/'+size+'.json'))
 assert.equal(JSON.stringify(raw.states),JSON.stringify(legacy.states))
 assert.equal(raw.events.length,legacy.events.length)
 raw.events.forEach(({record:r,id},i)=>{
 const prev=legacy.events[i]
 assert.equal(prev.id,id)
 assert.deepEqual(Buffer.from(r.dataBytes),Buffer.from(prev.record.dataBase64,'base64'))
 for(const k of ['seq','time','timezoneOffset','monotonicMs','direction','length'])assert.equal(r[k],prev.record[k])
 })
}
const model=new LogModel(),shell=createShellCompletion({}),s={status:'connected'}
for (const {record:r} of send('tiny.bin').events){model.append(r);shell.receive(s,r.dataBytes)}
assert.equal(model.rows[0].text,'温度')
assert.ok(shell.canRequest(s,'ps'))
const bad=new ArrayBuffer(8)
deliver({getBuffer:()=>bad,additionalData:{serialBatch:17}})
assert.equal(result.ok,false)
assert.equal(window.__serialShared,false)
assert.equal(released,4)
console.log('wire parity, detached buffer, split UTF-8, MSH, invalid frame: PASS')
