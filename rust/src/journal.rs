use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
const QUEUED: usize = 8 << 20;
const ROTATE: usize = 100 << 20;
const SYNC: Duration = Duration::from_millis(100);
#[derive(Default)]
pub(super) struct Index {
    pub files: Vec<PathBuf>,
    pub written: u64,
    pub lost: u64,
    pub error: Option<String>,
    // Only a contiguous flushed prefix may be discarded ahead of the hard limit.
    pub through: u64,
}
type Log = Arc<Mutex<Index>>;
pub type Segments = Vec<(PathBuf, u64)>;
pub fn segments(files: &[PathBuf]) -> Result<Segments> {
    files
        .iter()
        .map(|p| Ok((p.clone(), fs::metadata(p)?.len())))
        .collect()
}
enum Task {
    Append(Arc<Record>),
    Flush(mpsc::Sender<Result<Segments>>),
    Stop,
}
pub(super) struct Journal {
    tx: mpsc::SyncSender<Task>,
    worker: Option<thread::JoinHandle<()>>,
    queued: Arc<AtomicUsize>,
    index: Log,
}
impl Journal {
    pub fn new(dir: &Path, id: Arc<str>, index: Log) -> Result<Self> {
        fs::create_dir_all(dir)?;
        let mut sink = Sink {
            dir: dir.into(),
            id,
            index: index.clone(),
            size: 0,
            file: None,
            buf: Vec::new(),
            count: 0,
            bytes: 0,
            first: 0,
            last: 0,
        };
        sink.rotate()?;
        let (tx, rx) = mpsc::sync_channel(8192);
        let queued = Arc::new(AtomicUsize::new(0));
        let budget = queued.clone();
        let worker = thread::Builder::new()
            .name("serial-log".into())
            .spawn(move || sink.run(rx, budget))?;
        Ok(Self {
            tx,
            worker: Some(worker),
            queued,
            index,
        })
    }
    pub fn append(&self, r: Arc<Record>) {
        let cost = r.length + r.text.len() + 256;
        if self.queued.fetch_add(cost, Ordering::Relaxed) + cost <= QUEUED
            && self.tx.try_send(Task::Append(r.clone())).is_ok()
        {
            return;
        }
        self.queued.fetch_sub(cost, Ordering::Relaxed);
        let mut i = self.index.lock().unwrap();
        i.lost += r.length as u64;
        i.error
            .get_or_insert_with(|| "日志队列已满，未写入的记录仍按内存上限保留".into());
    }
    // The barrier fixes file lengths at the same sequence number as the history
    // snapshot. The caller waits only after dropping the session mutex.
    pub fn barrier(&self) -> Result<mpsc::Receiver<Result<Segments>>> {
        let (tx, rx) = mpsc::channel();
        self.tx
            .try_send(Task::Flush(tx))
            .map_err(|_| anyhow::anyhow!("日志队列繁忙，请稍后导出"))?;
        Ok(rx)
    }
    pub fn stop(&mut self) -> Result<()> {
        if let Some(t) = self.worker.take() {
            let _ = self.tx.send(Task::Stop);
            t.join().map_err(|_| anyhow::anyhow!("日志线程异常"))?;
        }
        Ok(())
    }
}
impl Drop for Journal {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
struct Sink {
    dir: PathBuf,
    id: Arc<str>,
    index: Log,
    file: Option<BufWriter<File>>,
    size: usize,
    buf: Vec<u8>,
    count: u64,
    bytes: u64,
    first: u64,
    last: u64,
}
impl Sink {
    fn rotate(&mut self) -> Result<()> {
        self.flush()?;
        let f = tempfile::Builder::new()
            .prefix(&format!(
                "{}-{}-",
                self.id,
                chrono::Local::now().format("%Y%m%d-%H%M%S")
            ))
            .suffix(".jsonl")
            .tempfile_in(&self.dir)?;
        let (file, path) = f.keep()?;
        self.index.lock().unwrap().files.push(path);
        self.file = Some(BufWriter::with_capacity(128 * 1024, file));
        self.size = 0;
        Ok(())
    }
    fn flush(&mut self) -> Result<()> {
        if self.count == 0 {
            return Ok(());
        }
        self.file.as_mut().context("日志文件不可用")?.flush()?;
        let mut i = self.index.lock().unwrap();
        i.written += self.count;
        if i.through + 1 == self.first && self.last - self.first + 1 == self.count {
            i.through = self.last;
        }
        self.count = 0;
        self.bytes = 0;
        Ok(())
    }
    fn append(&mut self, r: &Record) -> Result<()> {
        self.buf.clear();
        serde_json::to_writer(&mut self.buf, r)?;
        self.buf.push(10);
        let n = self.buf.len();
        if self.size + n > ROTATE {
            self.rotate()?
        }
        if self.size == 0 || (self.size >> 20) != ((self.size + n) >> 20) {
            static CHECK: Mutex<()> = Mutex::new(());
            let _guard = CHECK.lock().unwrap();
            let mut total = 0;
            for f in fs::read_dir(&self.dir)? {
                let f = f?;
                if f.path().extension().is_some_and(|e| e == "jsonl") {
                    total += f.metadata()?.len()
                }
            }
            ensure!(total + (5 << 20) <= 1 << 30, "日志目录接近 1 GiB 上限");
        }
        self.file
            .as_mut()
            .context("日志文件不可用")?
            .write_all(&self.buf)?;
        if self.count == 0 {
            self.first = r.seq
        }
        self.last = r.seq;
        self.bytes += r.length as u64;
        self.count += 1;
        self.size += n;
        Ok(())
    }
    fn fail(&mut self, e: anyhow::Error, extra: u64) {
        let mut i = self.index.lock().unwrap();
        i.lost += self.bytes + extra;
        i.error = Some(e.to_string());
        self.bytes = 0;
        self.count = 0;
    }
    fn run(mut self, rx: mpsc::Receiver<Task>, budget: Arc<AtomicUsize>) {
        let mut due = Instant::now() + SYNC;
        loop {
            let task = if self.count == 0 {
                rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected)
            } else {
                rx.recv_timeout(due.saturating_duration_since(Instant::now()))
            };
            match task {
                Ok(Task::Append(r)) => {
                    budget.fetch_sub(r.length + r.text.len() + 256, Ordering::Relaxed);
                    if self.count == 0 {
                        due = Instant::now() + SYNC
                    }
                    if let Err(e) = self.append(&r) {
                        self.fail(e, r.length as u64);
                        break;
                    }
                }
                Ok(Task::Flush(ack)) => {
                    if let Err(e) = self.flush() {
                        let _ = ack.send(Err(anyhow::anyhow!(e.to_string())));
                        self.fail(e, 0);
                        break;
                    }
                    let names = self.index.lock().unwrap().files.clone();
                    let files = segments(&names);
                    let _ = ack.send(files);
                }
                Ok(Task::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                Err(mpsc::RecvTimeoutError::Timeout) => (),
            }
            if Instant::now() >= due
                && let Err(e) = self.flush()
            {
                self.fail(e, 0);
                break;
            }
        }
        if let Err(e) = self.flush() {
            self.fail(e, 0)
        }
        for task in rx.try_iter() {
            if let Task::Append(r) = task {
                self.index.lock().unwrap().lost += r.length as u64
            }
        }
    }
}
