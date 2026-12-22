"""Linux PTY RX through the serialized UI messages and JSONL export."""
import base64,json,os,pty,subprocess,tempfile
from pathlib import Path
binary=Path(os.getenv("CARGO_TARGET_DIR","target"))/"release/examples/pty"
data=bytes(range(256))*32768
with tempfile.TemporaryDirectory() as tmp:
    for i in range(7):
        a,b=pty.openpty()
        log=Path(tmp)/"export.jsonl"
        with subprocess.Popen([binary],env=dict(os.environ,BENCH_PTY=os.ttyname(b),OUT=str(log),VERIFY_UI="1",SIZE="8"),stdout=subprocess.PIPE) as p:
            assert p.stdout.readline().strip()==b"READY"
            os.close(b)
            view=memoryview(data)
            while view:view=view[os.write(a,view[:16384]):]
            assert p.stdout.readline().strip()==b"DONE 0"
            assert p.wait(timeout=12)==0
            os.close(a)
        with log.open() as f:
            assert b"".join(base64.b64decode(r["dataBase64"]) for r in map(json.loads,f) if r.get("direction")=="RX")==data
        print("round",i+1,"8 MiB verified in both UI messages and export")
