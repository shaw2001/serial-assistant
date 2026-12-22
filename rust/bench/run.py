import os,subprocess,tempfile,json,statistics
out=[]
for case in ['rx64','rx4096','hex','gbk']:
 for i in range(8):
  for lang,cmd in [('Go',[os.environ['GO_BENCH'],'-test.run','^TestCompareRust$']),('Rust',['target/release/examples/compare'])][::1 if i%2 else -1]:
   with tempfile.TemporaryFile() as f:
    p=subprocess.Popen(cmd,stdout=f,env=dict(os.environ,CASE=case,TZ='UTC'))
    _,rc,u=os.wait4(p.pid,0);p.returncode=rc;assert rc==0
    f.seek(0);_,t,n=f.readline().split()
    if i:out.append([case,lang,int(t)/1e6,u.ru_maxrss/1024,int(n)])
 for l in ['Go','Rust']:
  print(case,l,[statistics.median(a[j] for a in out if a[:2]==[case,l]) for j in (2,3,4)],flush=True)
json.dump(out,open('bench/results.json','w'),indent=1)
