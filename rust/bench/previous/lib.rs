use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};
use serde_json::{Value as V, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs::{self, File},
    io::{BufRead, BufReader, BufWriter, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};

pub fn strval<'a>(o: &'a V, k: &str) -> &'a str {
    o[k].as_str().unwrap_or("")
}
pub fn payload(p: &V) -> Result<Vec<u8>> {
    let s = strval(p, "content");
    ensure!(
        !s.is_empty() && s.len() <= 196608,
        "请输入有效内容，单次最多 64 KiB"
    );
    let mut data = match strval(p, "mode") {
        "hex" => {
            let mut out = Vec::with_capacity(s.len() / 2 + 2);
            let mut hi = None;
            for c in s.chars() {
                if c.is_whitespace() {
                    continue;
                }
                let n = c.to_digit(16).context("非法 HEX 字符")? as u8;
                if let Some(h) = hi.take() {
                    out.push(h | n)
                } else {
                    hi = Some(n << 4)
                }
            }
            ensure!(hi.is_none(), "HEX 需要完整字节");
            out
        }
        "text" => match strval(p, "encoding") {
            "utf-8" => s.as_bytes().to_vec(),
            "ascii" => {
                ensure!(s.is_ascii(), "ASCII 无法表示非 ASCII 字符");
                s.as_bytes().to_vec()
            }
            "gbk" => {
                let enc = encoding_rs::GBK;
                let (b, _, bad) = enc.encode(s);
                ensure!(
                    !bad && enc.decode_without_bom_handling(&b).0 == s,
                    "无法无损转换为 GBK"
                );
                b.into_owned()
            }
            _ => bail!("编码无效"),
        },
        _ => bail!("发送模式无效"),
    };
    data.extend_from_slice(match strval(p, "ending") {
        "none" => &[][..],
        "cr" => b"\r",
        "lf" => b"\n",
        "crlf" => b"\r\n",
        _ => bail!("结尾符无效"),
    });
    ensure!(
        (1..=65536).contains(&data.len()),
        "发送长度应为 1–65536 字节"
    );
    Ok(data)
}
fn encode<S: serde::Serializer>(data: &[u8], s: S) -> Result<S::Ok, S::Error> {
    s.serialize_str(&B64.encode(data))
}
fn decode<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
    B64.decode(String::deserialize(d)?)
        .map_err(serde::de::Error::custom)
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    r#type: String,
    seq: u64,
    time: String,
    timezone_offset: i32,
    monotonic_ms: u64,
    direction: String,
    length: usize,
    #[serde(serialize_with = "encode", deserialize_with = "decode")]
    data_base64: Vec<u8>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    text: String,
}
#[derive(Serialize)]
pub struct Event {
    r#type: &'static str,
    id: Arc<str>,
    record: Arc<Record>,
}
#[derive(Serialize)]
pub struct Batch {
    pub events: Vec<Event>,
    pub states: Vec<V>,
}
#[derive(Default)]
struct Stats {
    over: u64,
    frame: u64,
    parity: u64,
    high: u32,
    rx: u32,
    tx: u32,
}
pub struct Session {
    id: Arc<str>,
    opt: V,
    status: &'static str,
    start: Instant,
    seq: u64,
    rx: u64,
    tx: u64,
    errors: u64,
    stats: Stats,
    history: VecDeque<Arc<Record>>,
    used: usize,
    cache: usize,
    cost: usize,
    trim: u64,
    events: Vec<Event>,
    queued: usize,
    dropped: u64,
    periodic: V,
    files: Vec<PathBuf>,
    journal: Option<BufWriter<File>>,
    written: u64,
    lost: u64,
    size: usize,
}
impl Session {
    pub fn new(id: &str, opt: V) -> Self {
        Self {
            id: id.into(),
            opt,
            status: "connected",
            start: Instant::now(),
            seq: 0,
            rx: 0,
            tx: 0,
            errors: 0,
            stats: Stats::default(),
            history: VecDeque::new(),
            used: 0,
            cache: 0,
            cost: 0,
            trim: 0,
            events: vec![],
            queued: 0,
            dropped: 0,
            periodic: V::Null,
            files: vec![],
            journal: None,
            written: 0,
            lost: 0,
            size: 0,
        }
    }
    pub fn receive(&mut self, b: &[u8]) {
        self.record("RX", b, "")
    }
    fn record(&mut self, dir: &str, b: &[u8], txt: &str) {
        self.seq += 1;
        let now = chrono::Local::now();
        let r = Arc::new(Record {
            r#type: "record".into(),
            seq: self.seq,
            time: now.to_rfc3339_opts(chrono::SecondsFormat::Nanos, true),
            timezone_offset: now.offset().local_minus_utc() / 60,
            monotonic_ms: self.start.elapsed().as_millis() as u64,
            direction: dir.into(),
            length: b.len(),
            data_base64: b.to_vec(),
            text: txt.into(),
        });
        match dir {
            "RX" => self.rx += b.len() as u64,
            "TX" => self.tx += b.len() as u64,
            _ => (),
        }
        let cost = |r: &Record| r.length + r.text.len() + 256;
        let history_cost = |r: &Record| r.length + r.text.len() + r.time.len() + 160;
        self.used += history_cost(&r);
        self.cost += cost(&r);
        self.cache += 1;
        self.history.push_back(r.clone());
        while self.cache > 50000 || self.cost > 64 << 20 {
            self.cost -= cost(&self.history[self.history.len() - self.cache]);
            self.cache -= 1;
            self.trim += 1
        }
        while self.used > 256 << 20 {
            self.used -= history_cost(&self.history.pop_front().unwrap())
        }
        let n = 256 + self.id.len() + txt.len() + b.len().div_ceil(3) * 4;
        if self.queued + n <= 4 << 20 && self.events.len() < 20000 {
            self.queued += n;
            self.events.push(Event {
                r#type: "record",
                id: self.id.clone(),
                record: r.clone(),
            })
        } else {
            self.dropped += b.len() as u64
        }
        if self.journal.is_some() {
            if let Err(e) = self.append(&r) {
                self.journal = None;
                self.errors += 1;
                self.lost += b.len() as u64;
                self.record("SYS", &[], &format!("记录失败：{e}"))
            }
        }
    }
    fn capture(&mut self, dir: &Path, on: bool) -> Result<()> {
        if let Some(mut w) = self.journal.take() {
            w.flush()?
        }
        if on {
            fs::create_dir_all(dir)?;
            let f = tempfile::Builder::new()
                .prefix(&format!(
                    "{}-{}-",
                    self.id,
                    chrono::Local::now().format("%Y%m%d-%H%M%S")
                ))
                .suffix(".jsonl")
                .tempfile_in(dir)?;
            let (file, path) = f.keep()?;
            self.files.push(path);
            self.size = 0;
            self.journal = Some(BufWriter::new(file))
        }
        Ok(())
    }
    fn append(&mut self, r: &Record) -> Result<()> {
        let mut bytes = serde_json::to_vec(r)?;
        bytes.push(10);
        let dir = self.files.last().unwrap().parent().unwrap().to_owned();
        if self.size + bytes.len() > 100 << 20 {
            self.capture(&dir, true)?
        }
        static QUOTA: Mutex<()> = Mutex::new(());
        let _lock = QUOTA.lock().unwrap();
        if self.size == 0 || self.size / (1 << 20) != (self.size + bytes.len()) / (1 << 20) {
            let mut total = 0;
            for f in fs::read_dir(dir)? {
                let f = f?;
                if f.path().extension().is_some_and(|v| v == "jsonl") {
                    total += f.metadata()?.len()
                }
            }
            ensure!(total + (4 << 20) <= 1 << 30, "日志目录接近 1 GiB 上限")
        }
        self.journal.as_mut().unwrap().write_all(&bytes)?;
        self.size += bytes.len();
        self.written += 1;
        Ok(())
    }
    pub fn snapshot(&self) -> V {
        let s = &self.stats;
        json!({"id":self.id,"path":self.opt["path"],"baudRate":self.opt["baudRate"],"config":self.opt,"status":self.status,"rx":self.rx,"tx":self.tx,"errors":self.errors,"trimmed":self.trim,"viewDropped":self.dropped,"captureDropped":self.lost,"capture":self.journal.is_some(),"recorded":self.written,"logFiles":self.files,"periodic":self.periodic,"history":self.history.len(),"historyTrimmed":self.seq-self.history.len() as u64,"overruns":s.over,"frameErrors":s.frame,"parityErrors":s.parity,"inQueueMax":s.high,"rxQueue":s.rx,"txQueue":s.tx})
    }
    pub fn poll(&mut self, b: &mut Batch) {
        if let Some(w) = &mut self.journal {
            if let Err(e) = w.flush() {
                self.journal = None;
                self.errors += 1;
                self.record("SYS", &[], &e.to_string())
            }
        }
        self.queued = 0;
        b.events.append(&mut self.events);
        b.states.push(self.snapshot())
    }
}
pub mod port;
mod storage;
pub use storage::*;
type Shared = Arc<Mutex<Session>>;
struct Link {
    state: Shared,
    tx: mpsc::Sender<(String, V, mpsc::Sender<Result<V>>)>,
    worker: Option<thread::JoinHandle<()>>,
}
impl Link {
    fn call(&self, cmd: &str, a: V) -> Result<V> {
        let (tx, rx) = mpsc::channel();
        self.tx
            .send((cmd.into(), a, tx))
            .map_err(|_| anyhow::anyhow!("连接已关闭"))?;
        rx.recv().context("设备已断开")?
    }
    fn stop(&mut self) {
        if let Some(t) = self.worker.take() {
            let _ = self.call("close", V::Null);
            let _ = t.join();
        }
    }
}
impl Drop for Link {
    fn drop(&mut self) {
        self.stop()
    }
}
struct Timer {
    data: Vec<u8>,
    next: Instant,
    period: Duration,
    count: u64,
    skipped: u64,
}
fn submit(p: &mut port::Port, s: &Shared, b: &[u8]) -> Result<V> {
    let res = p.send(b);
    let mut x = s.lock().unwrap();
    if let Err(e) = res {
        x.errors += 1;
        x.record("SYS", &[], &format!("发送失败：{e}"));
        return Err(e);
    }
    x.record("TX", b, "");
    Ok(json!({"length":b.len(),"status":"submitted"}))
}
fn drive(
    mut p: port::Port,
    state: Shared,
    rx: mpsc::Receiver<(String, V, mpsc::Sender<Result<V>>)>,
) {
    let mut buf = vec![0; 65536];
    let mut timer: Option<Timer> = None;
    loop {
        if let Ok((cmd, a, reply)) = rx.try_recv() {
            if cmd == "close" {
                break;
            }
            let result = (|| -> Result<V> {
                match cmd.as_str() {
                    "send" => submit(&mut p, &state, &payload(&a[1])?),
                    "startPeriodic" => {
                        let ms = a[2].as_u64().context("间隔无效")?;
                        ensure!((10..=3600000).contains(&ms), "间隔无效");
                        let data = payload(&a[1])?;
                        ensure!(!matches!(p, port::Port::Log(..)), "Logger 只读");
                        timer = Some(Timer {
                            data,
                            next: Instant::now(),
                            period: Duration::from_millis(ms),
                            count: 0,
                            skipped: 0,
                        });
                        let mut x = state.lock().unwrap();
                        x.periodic = json!({"interval":ms,"count":0,"skipped":0});
                        Ok(x.snapshot())
                    }
                    "stopPeriodic" => {
                        timer = None;
                        state.lock().unwrap().periodic = V::Null;
                        Ok(V::Null)
                    }
                    _ => bail!("无效指令"),
                }
            })();
            if result.is_err() && cmd == "send" {
                timer = None;
                state.lock().unwrap().periodic = V::Null
            }
            let _ = reply.send(result);
        }
        if let Some(t) = &mut timer {
            if Instant::now() >= t.next {
                if submit(&mut p, &state, &t.data).is_ok() {
                    t.count += 1;
                    t.next += t.period;
                    while t.next <= Instant::now() {
                        t.next += t.period;
                        t.skipped += 1
                    }
                    let mut x = state.lock().unwrap();
                    x.periodic["count"] = json!(t.count);
                    x.periodic["skipped"] = json!(t.skipped)
                } else {
                    timer = None;
                    state.lock().unwrap().periodic = V::Null
                }
            }
        }
        let r = p.recv(&mut buf);
        let mut x = state.lock().unwrap();
        #[cfg(windows)]
        p.stats(&mut x.stats);
        match r {
            Ok(0) => (),
            Ok(n) => x.receive(&buf[..n]),
            Err(e) => {
                x.errors += 1;
                x.status = "error";
                x.record("SYS", &[], &format!("设备断开：{e}"));
                break;
            }
        }
    }
    let mut x = state.lock().unwrap();
    x.periodic = V::Null;
    if x.status != "error" {
        x.status = "disconnected";
        x.record("SYS", &[], "已断开，周期发送已停止。")
    }
    if let Err(e) = x.capture(Path::new(""), false) {
        x.errors += 1;
        x.record("SYS", &[], &e.to_string())
    }
}
pub struct Service {
    links: HashMap<String, Link>,
    dir: PathBuf,
}
impl Service {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            links: HashMap::new(),
            dir,
        }
    }
    pub fn batch(&self) -> Batch {
        let mut b = Batch {
            events: vec![],
            states: vec![],
        };
        for l in self.links.values() {
            l.state.lock().unwrap().poll(&mut b)
        }
        b
    }
    pub fn export(&self, o: &V, path: &Path) -> Result<usize> {
        storage::export(
            &self.links.get(strval(o, "id")).context("无会话")?.state,
            o,
            path,
        )
    }
    pub fn call(&mut self, cmd: &str, a: &V) -> Result<V> {
        let id = a[0].as_str().unwrap_or("");
        match cmd {
            "listPorts" => {
                let mut ports = vec![];
                for p in serialport::available_ports()? {
                    let mut name = String::new();
                    let mut maker = String::new();
                    if let serialport::SerialPortType::UsbPort(u) = p.port_type {
                        name = u.product.unwrap_or_else(|| {
                            format!("USB 串口 · VID {:04X} / PID {:04X}", u.vid, u.pid)
                        });
                        maker = u.manufacturer.unwrap_or_default()
                    }
                    ports.push(json!({"path":p.port_name,"friendlyName":name,"manufacturer":maker}))
                }
                Ok(json!(ports))
            }
            "preview" => Ok(json!({"bytes":payload(&a[0])?})),
            "checkJLink" => port::tools(id),
            "remove" => {
                self.links.remove(id);
                Ok(V::Null)
            }
            "open" => {
                ensure!(
                    valid_id(id) && (self.links.contains_key(id) || self.links.len() < 4),
                    "会话无效或已达四路上限"
                );
                let opt = &a[1];
                ensure!(
                    matches!(strval(opt, "kind"), "" | "serial" | "rtt")
                        && strval(opt, "path").len() <= 256,
                    "设备无效"
                );
                for (k, l) in &self.links {
                    let x = l.state.lock().unwrap();
                    if x.status == "connected" {
                        ensure!(
                            k != id
                                && !strval(opt, "path")
                                    .eq_ignore_ascii_case(strval(&x.opt, "path")),
                            "设备正在使用"
                        );
                        if opt["kind"] == "rtt" && x.opt["kind"] == "rtt" {
                            ensure!(
                                strval(&opt["rtt"], "serial") != strval(&x.opt["rtt"], "serial"),
                                "J-Link 已被占用"
                            )
                        }
                    }
                }
                if let Some(l) = self.links.get_mut(id) {
                    l.stop()
                }
                let p = port::Port::open(opt)?;
                let state = self
                    .links
                    .get(id)
                    .map(|l| l.state.clone())
                    .unwrap_or_else(|| Arc::new(Mutex::new(Session::new(id, opt.clone()))));
                let snap = {
                    let mut x = state.lock().unwrap();
                    x.opt = opt.clone();
                    x.status = "connected";
                    if let Err(e) = x.capture(&self.dir, opt["capture"] == true) {
                        x.errors += 1;
                        x.record("SYS", &[], &format!("落盘失败：{e}"))
                    }
                    x.record("SYS", &[], &format!("已连接 {}", strval(opt, "path")));
                    x.snapshot()
                };
                let (tx, rx) = mpsc::channel();
                let s = state.clone();
                let worker = Some(thread::spawn(move || drive(p, s, rx)));
                self.links.insert(id.into(), Link { state, tx, worker });
                Ok(snap)
            }
            _ => {
                let l = self.links.get_mut(id).context("会话不存在")?;
                match cmd {
                    "close" => {
                        l.stop();
                        let mut x = l.state.lock().unwrap();
                        x.status = "disconnected";
                        Ok(x.snapshot())
                    }
                    "clear" => {
                        let mut x = l.state.lock().unwrap();
                        x.cache = 0;
                        x.cost = 0;
                        Ok(json!({"cutoff":x.seq}))
                    }
                    "setCapture" => {
                        let mut x = l.state.lock().unwrap();
                        x.capture(&self.dir, a[1] == true)?;
                        Ok(x.snapshot())
                    }
                    _ => l.call(cmd, a.clone()),
                }
            }
        }
    }
}
