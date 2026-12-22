use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use serial_assistant::*;
fn main() {
    let mut x = Session::new("session-test", json!({}));
    let mut received = Vec::new();
    let mut input = Vec::new();
    for i in 0..2048u32 {
        let mut data = [0xa5; 4096];
        data[..4].copy_from_slice(&i.to_le_bytes());
        x.receive(&data);
        input.extend_from_slice(&data);
    }
    let mut sizes = vec![];
    for _ in 0..20 {
        let mut b = Batch {
            states: vec![],
            events: vec![],
        };
        x.poll(&mut b);
        if b.events.is_empty() {
            break;
        }
        let v: Value = serde_json::from_slice(&serde_json::to_vec(&b).unwrap()).unwrap();
        let start = received.len();
        for e in v["events"].as_array().unwrap() {
            received.extend(
                STANDARD
                    .decode(e["record"]["dataBase64"].as_str().unwrap())
                    .unwrap(),
            );
        }
        sizes.push(received.len() - start)
    }
    let missed = x.snapshot()["viewDropped"].as_u64().unwrap();
    assert_eq!(missed as usize + received.len(), input.len());
    assert!(input.starts_with(&received));
    println!(
        "{}",
        json!({"batches":sizes,"skipped":missed,"exact":received==input})
    );
}
