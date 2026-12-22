use serde_json::json;
use serial_assistant::*;
fn main() -> anyhow::Result<()> {
    let size = std::env::var("SIZE")?.parse::<u64>()?;
    let tmp = tempfile::tempdir()?;
    let mut s = Service::new(tmp.path().into());
    s.call("open",&json!(["session-a",{"path":std::env::var("BENCH_PTY")?,"baudRate":115200,"dataBits":8,"stopBits":1,"parity":"none","flow":"none"}]))?;
    let verify = std::env::var_os("VERIFY_UI").is_some();
    let mut index = 0usize;
    println!("READY");
    loop {
        let b = s.batch();
        let bytes = std::hint::black_box(serde_json::to_vec(&b)?);
        if verify {
            use base64::{Engine, engine::general_purpose::STANDARD};
            let batch: serde_json::Value = serde_json::from_slice(&bytes)?;
            for event in batch["events"].as_array().unwrap() {
                let r = &event["record"];
                if r["direction"] == "RX" {
                    for byte in STANDARD.decode(r["dataBase64"].as_str().unwrap())? {
                        assert_eq!(byte, index as u8);
                        index += 1
                    }
                }
            }
        }
        if b.states[0]["rx"].as_u64().unwrap() >= size << 20 && b.states[0]["viewPending"] == 0 {
            if verify {
                assert_eq!(index, (size as usize) << 20);
            }
            println!("DONE {}", b.states[0]["viewDropped"]);
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(if verify {
            80
        } else {
            1
        }))
    }
    s.export(
        &json!({"scope":"all","id":"session-a","format":"jsonl","encoding":"utf-8"}),
        std::path::Path::new(&std::env::var("OUT")?),
    )?;
    Ok(())
}
