use serde_json::{Value as V, json};
use serial_assistant::*;
#[test]
fn endings() {
    for (e, b) in [("none", ""), ("cr", "\r"), ("lf", "\n"), ("crlf", "\r\n")] {
        assert_eq!(
            payload(&json!({"content":"a","mode":"text","encoding":"ascii","ending":e})).unwrap(),
            format!("a{b}").as_bytes()
        )
    }
}
#[test]
fn strict_hex() {
    for v in ["A", "a1 f", " GG", " "] {
        assert!(payload(&json!({"mode":"hex","ending":"none","content":v})).is_err())
    }
    assert_eq!(
        payload(&json!({"mode":"hex","ending":"lf","content":"00 ff\tA0"})).unwrap(),
        [0, 255, 160, 10]
    )
}
#[test]
fn gbk() {
    let mut p = json!({"content":"中文","mode":"text","encoding":"gbk","ending":"none"});
    assert_eq!(payload(&p).unwrap(), [0xd6, 0xd0, 0xce, 0xc4]);
    p["content"] = json!("🚲");
    assert!(payload(&p).is_err());
}
#[test]
fn max_send() {
    let mut p =
        json!({"content":"x".repeat(65536),"mode":"text","encoding":"ascii","ending":"none"});
    assert_eq!(payload(&p).unwrap().len(), 65536);
    p["ending"] = json!("cr");
    assert!(payload(&p).is_err())
}
#[test]
fn privacy() {
    let mut c: V = serde_json::from_str(include_str!("../default.json")).unwrap();
    c["devices"] = json!([{"id":"session-1","baud":"115200","params":{"data":8,"stop":1,"parity":"none","flow":"none"},"draft":{"mode":"text","content":"secret","encoding":"utf-8","ending":"lf"},"capture":true,"history":[]}]);
    c["ui"] = json!({"privacyVersion":1,"rememberInput":true,"autoUpdate":true});
    let v = config(c, true).unwrap();
    assert_eq!(v["devices"][0]["capture"], false);
    assert!(!v.to_string().contains("secret"));
    assert_eq!(v["ui"]["autoUpdate"], false)
}
#[test]
fn bounded() {
    let mut x = Session::new("session-1", V::Null);
    for _ in 0..51200 {
        x.receive(&[1; 64])
    }
    let s = x.snapshot();
    assert_eq!(s["trimmed"], 1200);
    assert!(s["viewDropped"].as_u64().unwrap() > 0);
    assert_eq!(s["rx"], 51200 * 64)
}
#[test]
fn rtt_validation() {
    let mut o = json!({"device":"nRF54L15_M33","iface":"SWD","speed":4000,"channel":0,"addrMode":"address","address":"0x20001000"});
    port::validate(&o).unwrap();
    o["address"] = json!("0x20\nexit");
    assert!(port::validate(&o).is_err())
}
#[cfg(unix)]
#[test]
fn four_ports() -> anyhow::Result<()> {
    use serialport::{SerialPort, TTYPort};
    use std::{
        fs,
        io::{Read, Write},
        thread::sleep,
        time::Duration,
    };
    let tmp = tempfile::tempdir()?;
    let mut s = Service::new(tmp.path().join("logs"));
    let mut ports = vec![];
    let mut opts = vec![];
    for i in 0..4 {
        let (mut master, slave) = TTYPort::pair()?;
        master.set_timeout(Duration::from_secs(2))?;
        let id = format!("session-{i}");
        let opt = json!([id,{"path":slave.name().unwrap(),"baudRate":115200,"dataBits":8,"parity":"none","stopBits":1,"flow":"none","capture":true}]);
        drop(slave);
        s.call("open", &opt)?;
        ports.push(master);
        opts.push(opt)
    }
    assert!(s.call("open", &opts[0]).is_err());
    let p = json!({"mode":"hex","content":"00 FF 09","ending":"none"});
    for (i, m) in ports.iter_mut().enumerate() {
        let id = format!("session-{i}");
        m.write_all(&[i as u8, 0, 255])?;
        s.call("send", &json!([id, p]))?;
        let mut b = [0; 3];
        m.read_exact(&mut b)?;
        assert_eq!(b, [0, 255, 9])
    }
    let id = "session-0";
    s.call("startPeriodic", &json!([id, p, 20]))?;
    let mut b = [0; 6];
    ports[0].read_exact(&mut b)?;
    assert_eq!(b, [0, 255, 9, 0, 255, 9]);
    s.call("stopPeriodic", &json!([id]))?;
    sleep(Duration::from_millis(20));
    let batch = s.batch();
    for x in batch.states {
        assert_eq!(x["rx"], 3);
        assert!(x["periodic"].is_null())
    }
    s.call("setCapture", &json!([id, false]))?;
    s.call("send", &json!([id, p]))?;
    s.call("clear", &json!([id]))?;
    s.call("close", &json!([id]))?;
    s.call("open", &opts[0])?;
    s.call("close", &json!([id]))?;
    let out = tmp.path().join("out.json");
    let count = s.export(&json!({"id":id,"format":"json","scope":"all"}), &out)?;
    let data: V = serde_json::from_slice(&fs::read(out)?)?;
    let rows = data["records"].as_array().unwrap();
    assert_eq!(rows.len(), count);
    assert!(count >= 9);
    for (i, r) in rows.iter().enumerate() {
        assert_eq!(r["seq"], i + 1)
    }
    assert_eq!(
        s.export(
            &json!({"id":id,"format":"jsonl","scope":"visible","ids":[count]}),
            &tmp.path().join("v.jsonl")
        )?,
        1
    );
    Ok(())
}
#[cfg(unix)]
#[test]
fn mock_rtt() -> anyhow::Result<()> {
    use std::{fs, os::unix::fs::PermissionsExt};
    let d = tempfile::tempdir()?;
    for (name, body) in [
        (
            "JLink.exe",
            r#"import socket,sys,time
s=socket.socket()
s.bind(('127.0.0.1',int(sys.argv[sys.argv.index('-RTTTelnetPort')+1])))
s.listen()
c,_=s.accept()
c.sendall(b'SEGGER J-Link\r\nProcess: test\r\n\x00\xff')
c.sendall(c.recv(32))
time.sleep(5)"#,
        ),
        (
            "JLinkRTTLogger.exe",
            r#"import sys,time
open(sys.argv[-1],'wb').write(b'\x00\xff')
time.sleep(5)"#,
        ),
    ] {
        let f = d.path().join(name);
        fs::write(&f, format!("#!/usr/bin/env python3\n{body}\n"))?;
        fs::set_permissions(&f, fs::Permissions::from_mode(0o755))?;
    }
    for backend in ["commander", "logger"] {
        let mut port = port::Port::open(
            &json!({"kind":"rtt","rtt":{"dir":d.path(),"device":"nRF54L15_M33","iface":"SWD","channel":0,"speed":4000,"addrMode":"auto","backend":backend}}),
        )?;
        let mut buf = [0u8; 128];
        let mut read = |p: &mut port::Port| -> anyhow::Result<Vec<u8>> {
            for _ in 0..100 {
                let n = p.recv(&mut buf)?;
                if n > 0 {
                    return Ok(buf[..n].to_vec());
                }
            }
            anyhow::bail!("timeout")
        };
        assert_eq!(read(&mut port)?, [0, 255]);
        if backend == "commander" {
            port.send(b"tx")?;
            assert_eq!(read(&mut port)?, b"tx")
        } else {
            assert!(port.send(b"x").is_err())
        }
    }
    Ok(())
}
#[test]
fn pending_batches_are_ordered_and_bounded() {
    let mut x = Session::new("session-1", V::Null);
    for _ in 0..51200 {
        x.receive(&[0x5a; 64]);
    }
    let mut next = 1201;
    for _ in 0..12 {
        let mut b = Batch {
            states: vec![],
            events: vec![],
        };
        x.poll(&mut b);
        assert!(b.events.len() <= 20000);
        if b.events.is_empty() {
            break;
        }
        let data = serde_json::to_value(&b).unwrap();
        for e in data["events"].as_array().unwrap() {
            assert_eq!(e["record"]["seq"], next);
            next += 1
        }
    }
    assert_eq!(next, 51201);
    assert_eq!(x.snapshot()["viewDropped"], 1200 * 64);
}
#[test]
fn base64_matches_reference_after_buffer_reuse() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let mut x = Session::new("session-1", V::Null);
    for n in [65536, 1, 2, 0, 31, 32, 33, 64, 65, 1000, 4096, 65535] {
        let raw: Vec<_> = (0..n).map(|i| i as u8).collect();
        x.receive(&raw);
        let mut b = Batch {
            states: vec![],
            events: vec![],
        };
        x.poll(&mut b);
        assert_eq!(
            serde_json::to_value(b).unwrap()["events"][0]["record"]["dataBase64"],
            STANDARD.encode(raw)
        );
    }
}
