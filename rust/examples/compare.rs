use serde_json::json;
use serial_assistant::*;
fn main() {
    let k = std::env::var("CASE").unwrap();
    let mut x = Session::new(
        "session-a",
        json!({"path":"COM1","baudRate":115200,"dataBits":8,"parity":"none","stopBits":1,"flow":"none","capture":false}),
    );
    let data = vec![0xa5; if k == "rx4096" { 4096 } else { 64 }];
    let p = if k == "gbk" {
        json!({"content":"串口测试".repeat(512),"mode":"text","encoding":"gbk","ending":"none"})
    } else {
        json!({"content":"A5 5A 00 FF ".repeat(1024),"mode":"hex","encoding":"utf-8","ending":"none"})
    };
    let mut total = 0;
    let start = std::time::Instant::now();
    if k.starts_with("rx") {
        for i in 0..65536 {
            x.receive(&data);
            if i % 64 == 63 {
                let mut b = Batch {
                    events: vec![],
                    states: vec![],
                };
                x.poll(&mut b);
                total += serde_json::to_vec(&b).unwrap().len()
            }
        }
    } else {
        for _ in 0..4096 {
            total += payload(&p).unwrap().len()
        }
    }
    println!("RESULT {} {}", start.elapsed().as_nanos(), total);
}
