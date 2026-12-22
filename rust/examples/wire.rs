use serde_json::json;
use serial_assistant::*;
use std::{fs, path::PathBuf};
fn main() -> anyhow::Result<()> {
    let out = PathBuf::from(std::env::args().nth(1).expect("output directory"));
    fs::create_dir_all(&out)?;
    let mut s = Session::new("session-test", json!({"path":"COM1"}));
    let mut sizes = vec![];
    for (count, len) in [(4096, 64), (256, 4096)] {
        let bytes: Vec<u8> = (0..len).map(|i| i as u8).collect();
        for _ in 0..count {
            s.receive(&bytes)
        }
        let mut b = Batch {
            events: vec![],
            states: vec![],
        };
        s.poll(&mut b);
        assert!(b.use_shared());
        let json = serde_json::to_vec(&b)?;
        let p = Packet::new(b);
        let mut frame = vec![0; p.size()];
        p.write(&mut frame)?;
        fs::write(out.join(format!("{len}.bin")), &frame)?;
        fs::write(out.join(format!("{len}.json")), &json)?;
        sizes.push(
            json!({"records":count,"length":len,"jsonBytes":json.len(),"packetBytes":frame.len()}),
        );
    }
    let mut x = Session::new("session-cn", json!({}));
    for chunk in ["温度\r\n".as_bytes(), b"\0\xff\r\nmsh /> "] {
        for byte in chunk {
            x.receive(&[*byte])
        }
    }
    let mut b = Batch {
        events: vec![],
        states: vec![],
    };
    x.poll(&mut b);
    assert!(!b.use_shared());
    let p = Packet::new(b);
    let mut data = vec![0; p.size()];
    p.write(&mut data)?;
    fs::write(out.join("tiny.bin"), data)?;
    println!("{}", serde_json::to_string_pretty(&sizes)?);
    Ok(())
}
