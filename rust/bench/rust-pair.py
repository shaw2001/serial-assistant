import os,sys,subprocess,tempfile,json,statistics
paths=dict(zip(['before','after'],sys.argv[1:]))
out={}
for k,path in paths.items():
    out[k]={'burst':json.loads(subprocess.check_output([path+'/burst']))}
for case in ['rx64','rx4096']:
    for k in paths:out[k][case]=[]
    for i in range(8):
        for k in list(paths)[::1 if i%2 else -1]:
            with tempfile.TemporaryFile() as f:
                p=subprocess.Popen([paths[k]+'/compare'],stdout=f,env=dict(os.environ,CASE=case,TZ='UTC'))
                _,rc,u=os.wait4(p.pid,0)
                p.returncode=rc
                assert rc==0
                f.seek(0)
                _,t,n=f.readline().split()
                if i:out[k][case].append([int(t)/1e6,u.ru_maxrss/1024,int(n)])
    for k in paths:
        print(case,k,[statistics.median(a[j] for a in out[k][case]) for j in (0,1)],flush=True)
json.dump(out,open('bench/rust-pair.json','w'),indent=2)
