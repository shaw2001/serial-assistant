use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};
use serde_json::{Value as V, json};
use std::{
    borrow::Cow,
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
    use base64_simd::{AsOut, STANDARD};
    // One encoding buffer per serializer thread. Keep its high-water capacity.
    thread_local! {static BUFFER:std::cell::RefCell<Vec<u8>>=const {std::cell::RefCell::new(Vec::new())};}
    BUFFER.with(|cell| {
        let mut buf = cell.borrow_mut();
        let need = STANDARD.encoded_length(data.len());
        if buf.len() < need {
            buf.resize(need, 0)
        }
        s.serialize_str(STANDARD.encode_as_str(data, buf[..need].as_out()))
    })
}
fn decode<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
    B64.decode(String::deserialize(d)?)
        .map_err(serde::de::Error::custom)
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    r#type: Cow<'static, str>,
    seq: u64,
    time: String,
    timezone_offset: i32,
    monotonic_ms: u64,
    direction: Cow<'static, str>,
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
    // Unsent events are the tail of history. No second queue of record references.
    pending: usize,
    soft_limit: usize,
    flushed: u64,
    dropped: u64,
    periodic: V,
    index: Arc<Mutex<journal::Index>>,
    journal: Option<journal::Journal>,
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
            pending: 0,
            soft_limit: 128 << 20,
            flushed: 0,
            dropped: 0,
            periodic: V::Null,
            index: Default::default(),
            journal: None,
        }
    }
    pub fn receive(&mut self, b: &[u8]) {
        self.record("RX", b, "")
    }
    fn record(&mut self, dir: &'static str, b: &[u8], txt: &str) {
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
        self.pending += 1;
        while self.cache > 50000 || self.cost > 64 << 20 {
            let old = &self.history[self.history.len() - self.cache];
            self.cost -= cost(old);
            if self.pending == self.cache {
                self.dropped += old.length as u64;
                self.pending -= 1;
            }
            self.cache -= 1;
            self.trim += 1
        }
        self.prune(16);
        if let Some(j) = &self.journal {
            j.append(r)
        }
    }
    fn prune(&mut self, max: usize) {
        let mut n = 0;
        while self.used > self.soft_limit && self.history.len() > self.cache {
            let first = self.history.front().unwrap();
            if self.used <= 256 << 20 && (first.seq > self.flushed || n >= max) {
                break;
            }
            self.used -= first.length + first.text.len() + first.time.len() + 160;
            self.history.pop_front();
            n += 1;
        }
    }
    fn check_log(&mut self) {
        let error = {
            let mut i = self.index.lock().unwrap();
            self.flushed = i.through;
            i.error.take()
        };
        if let Some(e) = error {
            if let Some(mut j) = self.journal.take() {
                let _ = j.stop();
            }
            self.errors += 1;
            self.record("SYS", &[], &format!("记录失败：{e}"));
        }
    }
    fn capture(&mut self, dir: &Path, on: bool) -> Result<()> {
        if let Some(mut w) = self.journal.take() {
            w.stop()?
        }
        self.check_log();
        if on {
            self.journal = Some(journal::Journal::new(
                dir,
                self.id.clone(),
                self.index.clone(),
            )?)
        }
        Ok(())
    }
    pub fn snapshot(&self) -> V {
        let s = &self.stats;
        let index = self.index.lock().unwrap();
        json!({"id":self.id,"path":self.opt["path"],"baudRate":self.opt["baudRate"],"config":self.opt,"status":self.status,"rx":self.rx,"tx":self.tx,"errors":self.errors,"trimmed":self.trim,"viewDropped":self.dropped,"viewPending":self.pending,"captureDropped":index.lost,"capture":self.journal.is_some(),"recorded":index.written,"logFiles":index.files,"periodic":self.periodic,"historyBytes":self.used,"historyTarget":self.soft_limit,"history":self.history.len(),"historyTrimmed":self.seq-self.history.len() as u64,"overruns":s.over,"frameErrors":s.frame,"parityErrors":s.parity,"inQueueMax":s.high,"rxQueue":s.rx,"txQueue":s.tx})
    }
    pub fn poll(&mut self, b: &mut Batch) {
        self.check_log();
        self.prune(4096);
        if self.history.capacity() > 16384 && self.history.len() < self.history.capacity() / 4 {
            self.history.shrink_to(self.history.len() * 2);
        }
        // Advance only when a record is actually submitted. Keep the previous
        // per-port IPC budget and let later polls drain a short burst.
        let mut bytes = 0;
        for r in self
            .history
            .range(self.history.len() - self.pending..)
            .take(20000)
        {
            bytes += 256 + self.id.len() + r.text.len() + r.length.div_ceil(3) * 4;
            if bytes > 4 << 20 {
                break;
            }
            b.events.push(Event {
                r#type: "record",
                id: self.id.clone(),
                record: r.clone(),
            });
            self.pending -= 1;
        }
        b.states.push(self.snapshot())
    }
}
mod journal;
pub mod mcp;
mod mcp_send;
#[cfg(windows)]
mod overlapped;
pub mod port;
mod storage;
pub use storage::*;
type Shared = Arc<Mutex<Session>>;

type Reply = Box<dyn FnOnce(Result<V>) + Send>;
enum Request {
    Ui(String, V, Reply),
    Mcp {
        bytes: Vec<u8>,
        expires: Instant,
        reply: tokio::sync::oneshot::Sender<Result<mcp::Snapshot>>,
    },
}
impl Request {
    fn fail(self, reason: &str) {
        let error = anyhow::anyhow!("{reason}");
        match self {
            Self::Ui(_, _, reply) => reply(Err(error)),
            Self::Mcp { reply, .. } => {
                let _ = reply.send(Err(error));
            }
        }
    }
}
struct Link {
    state: Shared,
    tx: mpsc::SyncSender<Request>,
    stop: port::Stop,
    worker: Option<thread::JoinHandle<()>>,
}
impl Link {
    fn call(&self, cmd: &str, a: V) -> Result<V> {
        let (tx, rx) = mpsc::channel();
        self.tx
            .try_send(Request::Ui(
                cmd.into(),
                a,
                Box::new(move |r| {
                    let _ = tx.send(r);
                }),
            ))
            .map_err(|_| anyhow::anyhow!("发送队列已满或设备已关闭"))?;
        rx.recv().context("设备已断开")?
    }
    fn stop(&mut self) {
        if let Some(t) = self.worker.take() {
            self.stop.set();
            let _ = self
                .tx
                .try_send(Request::Ui("close".into(), V::Null, Box::new(|_| {})));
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
fn submit(p: &mut port::Writer, s: &Shared, b: &[u8]) -> Result<V> {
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

fn transmit(mut p: port::Writer, state: Shared, rx: mpsc::Receiver<Request>, stop: port::Stop) {
    let mut timer: Option<Timer> = None;
    while !stop.get() {
        let wait = timer.as_ref().map_or(Duration::from_secs(60), |t| {
            t.next.saturating_duration_since(Instant::now())
        });
        match rx.recv_timeout(wait) {
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => (),
            Ok(Request::Mcp {
                bytes,
                expires,
                reply,
            }) => {
                if !reply.is_closed() {
                    let result = if stop.get() || Instant::now() >= expires {
                        Err(anyhow::anyhow!(
                            "Approval expired or port closed; nothing sent"
                        ))
                    } else {
                        submit(&mut p, &state, &bytes)
                            .map(mcp::Snapshot::Sent)
                            .map_err(|e| anyhow::anyhow!(
                                "Serial write did not complete; some bytes may have been sent. Check the device before retrying. ({e})"
                            ))
                    };
                    let _ = reply.send(result);
                }
            }
            Ok(Request::Ui(cmd, a, reply)) => {
                if cmd == "close" || stop.get() {
                    reply(Err(anyhow::anyhow!("连接已关闭")));
                    break;
                }
                let result = (|| -> Result<V> {
                    match cmd.as_str() {
                        "send" => submit(&mut p, &state, &payload(&a[1])?),
                        "startPeriodic" => {
                            let ms = a[2].as_u64().context("间隔无效")?;
                            ensure!((10..=3600000).contains(&ms), "间隔无效");
                            let data = payload(&a[1])?;
                            ensure!(p.0.is_some(), "Logger 只读");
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
                reply(result);
            }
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
    }
    for request in rx.try_iter() {
        request.fail("连接已关闭");
    }
}
fn drive(
    mut p: port::Port,
    writer: port::Writer,
    state: Shared,
    rx: mpsc::Receiver<Request>,
    wake: mpsc::SyncSender<Request>,
    stop: port::Stop,
) {
    let sending = state.clone();
    let halt = stop.clone();
    let tx = thread::spawn(move || transmit(writer, sending, rx, halt));
    let mut buf = vec![0; 65536];
    while !stop.get() {
        let r = p.recv(&mut buf);
        if stop.get() && r.is_err() {
            break;
        }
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
    stop.set();
    let _ = wake.try_send(Request::Ui("close".into(), V::Null, Box::new(|_| {})));
    let _ = tx.join();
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
    /// The desktop dispatcher stays available for polling and canceling a blocked write.
    pub fn enqueue_send(&self, a: V, done: impl FnOnce(Result<V>) + Send + 'static) {
        let Some(link) = a[0].as_str().and_then(|id| self.links.get(id)) else {
            done(Err(anyhow::anyhow!("会话不存在")));
            return;
        };
        if let Err(e) = link
            .tx
            .try_send(Request::Ui("send".into(), a, Box::new(done)))
        {
            let request = match e {
                mpsc::TrySendError::Full(v) | mpsc::TrySendError::Disconnected(v) => v,
            };
            request.fail("发送队列已满或连接已关闭");
        }
    }
    pub fn batch(&self) -> Batch {
        let mut b = Batch {
            events: vec![],
            states: vec![],
        };
        let target = history_target(self.links.len(), available_memory());
        for l in self.links.values() {
            let mut x = l.state.lock().unwrap();
            x.soft_limit = target;
            x.poll(&mut b)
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
                let (writer, stop) = p.split()?;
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
                let (tx, rx) = mpsc::sync_channel(32);
                let wake = tx.clone();
                let halt = stop.clone();
                let s = state.clone();
                let worker = Some(thread::spawn(move || drive(p, writer, s, rx, wake, halt)));
                self.links.insert(
                    id.into(),
                    Link {
                        state,
                        tx,
                        worker,
                        stop,
                    },
                );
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
                        x.pending = 0;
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

// A soft budget only evicts records already flushed to the journal.
// Never displace the visible cache or shorten the 256 MiB unlogged history.
fn history_target(sessions: usize, available: u64) -> usize {
    let mib = if available < 512 << 20 {
        64
    } else if available < 2 << 30 {
        128
    } else {
        256
    };
    ((mib / sessions.max(1)).clamp(64, 128)) << 20
}
fn available_memory() -> u64 {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::SystemInformation::*;
        let mut m = MEMORYSTATUSEX {
            dwLength: size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        if GlobalMemoryStatusEx(&mut m) != 0 {
            return m.ullAvailPhys;
        }
    }
    u64::MAX
}
mod packet;
pub use packet::Packet;

#[cfg(test)]
mod checks {
    use super::*;
    #[test]
    fn adaptive_limits_and_unlogged_tail() {
        assert_eq!(history_target(1, u64::MAX), 128 << 20);
        assert_eq!(history_target(4, u64::MAX), 64 << 20);
        assert_eq!(history_target(1, 128 << 20), 64 << 20);
        let mut s = Session::new("session-test", V::Null);
        for _ in 0..50 {
            s.receive(&[0; 128])
        }
        s.cache = 4;
        s.soft_limit = 4096;
        s.prune(100);
        assert_eq!(s.history.len(), 50);
        s.flushed = 28;
        s.prune(100);
        assert_eq!(s.history.front().unwrap().seq, 29);
        s.flushed = 50;
        s.prune(100);
        assert!(s.history.len() >= s.cache && s.used <= 4096);
    }
    #[test]
    fn log_barrier_matches_cutoff() {
        let d = tempfile::tempdir().unwrap();
        let mut s = Session::new("session-test", V::Null);
        s.capture(d.path(), true).unwrap();
        for _ in 0..1500 {
            s.receive(b"before")
        }
        let barrier = s.journal.as_ref().unwrap().barrier().unwrap();
        for _ in 0..700 {
            s.receive(b"after")
        }
        let seg = barrier.recv().unwrap().unwrap();
        s.capture(d.path(), false).unwrap();
        let (path, n) = &seg[0];
        assert_eq!(
            BufReader::new(File::open(path).unwrap().take(*n))
                .lines()
                .count(),
            1500
        );
        assert_eq!(
            BufReader::new(File::open(path).unwrap()).lines().count(),
            2200
        );
        assert_eq!(s.snapshot()["recorded"], 2200);
        assert_eq!(s.flushed, 2200);
    }
    #[cfg(unix)]
    #[test]
    fn blocked_send_does_not_stall_rx() {
        use serialport::{SerialPort, TTYPort};
        struct Slow(mpsc::Sender<()>, mpsc::Receiver<()>);
        impl Write for Slow {
            fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
                self.0.send(()).unwrap();
                let _ = self.1.recv_timeout(Duration::from_secs(3));
                Ok(b.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let (mut master, mut slave) = TTYPort::pair().unwrap();
        slave.set_timeout(Duration::from_millis(10)).unwrap();
        let state = Arc::new(Mutex::new(Session::new("session-test", V::Null)));
        let (entered, started) = mpsc::channel();
        let (unblock, resume) = mpsc::channel();
        let writer = port::Writer(Some(Box::new(Slow(entered, resume))));
        let (tx, rx) = mpsc::sync_channel(32);
        let wake = tx.clone();
        let shared = state.clone();
        let worker = thread::spawn(move || {
            drive(
                port::Port::Serial(slave),
                writer,
                shared,
                rx,
                wake,
                Default::default(),
            )
        });
        tx.send(Request::Ui("send".into(),json!(["session-test",{"mode":"text","content":"tx","encoding":"utf-8","ending":"none"}]),Box::new(|_|{}))).unwrap();
        started.recv_timeout(Duration::from_secs(2)).unwrap();
        master.write_all(b"RX during TX").unwrap();
        for _ in 0..100 {
            if state.lock().unwrap().rx == 12 {
                break;
            }
            thread::sleep(Duration::from_millis(5))
        }
        let stats = state.lock().unwrap().snapshot();
        unblock.send(()).unwrap();
        tx.send(Request::Ui("close".into(), V::Null, Box::new(|_| {})))
            .unwrap();
        // Disconnect the peer to terminate the receiver in this isolated worker test.
        drop(master);
        worker.join().unwrap();
        assert_eq!(stats["rx"], 12);
        assert_eq!(stats["tx"], 0);
    }
}
#[cfg(test)]
mod long_capture {
    use super::*;
    #[test]
    #[ignore = "writes about 215 MiB of temporary data"]
    fn rotated_log_recovers_evicted_records() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut s = Session::new("session-rotate", json!({"path":"COM1"}));
        s.soft_limit = 64 << 20;
        s.capture(dir.path(), true)?;
        let mut buf = [0xa5; 65536];
        for i in 0..1280u32 {
            buf[..4].copy_from_slice(&i.to_le_bytes());
            s.receive(&buf);
            if i % 32 == 31 {
                s.journal.as_ref().unwrap().barrier()?.recv()??;
                let mut b = Batch {
                    events: vec![],
                    states: vec![],
                };
                s.poll(&mut b);
            }
        }
        s.capture(dir.path(), false)?;
        assert_eq!(s.snapshot()["captureDropped"], 0);
        assert_eq!(s.snapshot()["recorded"], 1280);
        assert!(s.used <= 64 << 20);
        assert!(s.history.len() < 1280);
        assert_eq!(s.index.lock().unwrap().files.len(), 2);
        println!(
            "{} records retained, {} bytes charged",
            s.history.len(),
            s.used
        );
        let file = dir.path().join("export.jsonl");
        let x = Arc::new(Mutex::new(s));
        assert_eq!(
            storage::export(&x, &json!({"scope":"all","format":"jsonl"}), &file)?,
            1280
        );
        let mut count = 0;
        for line in BufReader::new(File::open(file)?).lines().skip(1) {
            let r: Record = serde_json::from_str(&line?)?;
            buf[..4].copy_from_slice(&(count as u32).to_le_bytes());
            assert_eq!(r.seq, count + 1);
            assert_eq!(&r.data_base64[..], &buf[..]);
            count += 1;
        }
        assert_eq!(count, 1280);
        Ok(())
    }
}
