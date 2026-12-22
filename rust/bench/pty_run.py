import os,pty,tempfile,subprocess,time,json,base64,statistics
size=int(os.environ['SIZE']);data=bytes(range(256))*4096*size
results={'Go':[],'Rust':[]}
with tempfile.TemporaryDirectory() as d:
 for i in range(8):
  for l,cmd in [('Go',[os.environ['GO_BENCH'],'-test.run','^TestThroughput$']),('Rust',['target/release/examples/pty'])][::1 if i%2 else -1]:
   a,b=pty.openpty()
   path=d+'/out.jsonl'
   p=subprocess.Popen(cmd,env=dict(os.environ,BENCH_PTY=os.ttyname(b),OUT=path),stdout=subprocess.PIPE)
   assert p.stdout.readline().strip()==b'READY'
   start=time.perf_counter()
   view=memoryview(data)
   while view:view=view[os.write(a,view[:16384]):]
   line=p.stdout.readline().strip()
   elapsed=(time.perf_counter()-start)*1000
   assert line.startswith(b'DONE '),line; dropped=int(line.split()[1])
   assert p.wait(timeout=10)==0
   with open(path) as f:
    assert b''.join(base64.b64decode(r['dataBase64']) for r in map(json.loads,f) if r.get('direction')=='RX')==data
   os.close(a);os.close(b);os.remove(path)
   if i:results[l].append([elapsed,dropped])
print(results)
json.dump(results,open(f'bench/pty-{size}.json','w'))
for l,v in results.items():print(l,statistics.median(t for t,d in v),sum(d for t,d in v))
