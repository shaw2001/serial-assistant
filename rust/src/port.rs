use super::*;
use regex::Regex;
use std::{
    io,
    net::{TcpListener, TcpStream},
    process::{Child, Command, Stdio},
};

pub fn tools(dir: &str) -> Result<V> {
    let mut d = PathBuf::from(dir);
    ensure!(
        d.is_absolute() && !dir.starts_with(['\\', '/']) || cfg!(unix) && dir.starts_with('/'),
        "请选择本机 J-Link 目录"
    );
    if d.is_file() {
        d.pop();
    }
    let mut out = json!({"dir":d});
    for (k, n) in [
        ("commander", "JLink.exe"),
        ("logger", "JLinkRTTLogger.exe"),
        ("dll", "JLink_x64.dll"),
    ] {
        let p = d.join(n);
        if p.is_file() {
            out[k] = json!(p)
        }
    }
    ensure!(
        out["commander"].is_string() || out["logger"].is_string(),
        "找不到 J-Link 工具"
    );
    Ok(out)
}
pub fn validate(o: &V) -> Result<()> {
    for (k, re) in [
        ("device", r"^[A-Za-z0-9][A-Za-z0-9_.+/-]{0,63}$"),
        ("serial", r"^[0-9]{0,12}$"),
        ("iface", "^(SWD|JTAG)$"),
        ("backend", "^(commander|logger)?$"),
    ] {
        ensure!(
            Regex::new(re)?.is_match(strval(o, k)),
            "J-Link 参数 {k} 无效"
        )
    }
    ensure!(
        (1..=100000).contains(&o["speed"].as_u64().unwrap_or(0))
            && o["channel"].as_u64().unwrap_or(256) < 256
            && matches!(o["telnetPort"].as_u64().unwrap_or(0), 0 | 1024..=65535),
        "RTT 参数无效"
    );
    let addr = r"0[xX][0-9a-fA-F]{1,8}";
    match strval(o, "addrMode") {
        "auto" => (),
        "address" => ensure!(
            Regex::new(&format!("^{addr}$"))?.is_match(strval(o, "address")),
            "地址无效"
        ),
        "ranges" => ensure!(
            Regex::new(&format!("^{addr} {addr}(, ?{addr} {addr}){{0,7}}$"))?
                .is_match(strval(o, "ranges")),
            "搜索范围无效"
        ),
        _ => bail!("地址模式无效"),
    };
    Ok(())
}
pub struct Probe {
    child: Child,
    _tmp: tempfile::TempDir,
}
impl Drop for Probe {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
pub enum Port {
    Serial(NativePort),
    Telnet(TcpStream, Probe, Vec<u8>),
    Log(File, Probe),
}
fn rtt(o: &V) -> Result<Port> {
    validate(o)?;
    let t = tools(strval(o, "dir"))?;
    let logger = o["backend"] == "logger";
    let exe = t[if logger { "logger" } else { "commander" }]
        .as_str()
        .context("安装目录缺少所选工具")?;
    let tmp = tempfile::tempdir()?;
    let file = tmp
        .path()
        .join(if logger { "out.bin" } else { "run.jlink" });
    let mut c = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c.current_dir(tmp.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .args([
            "-Device",
            strval(o, "device"),
            "-If",
            strval(o, "iface"),
            "-Speed",
            &o["speed"].to_string(),
        ]);
    if !strval(o, "serial").is_empty() {
        c.args(["-USB", strval(o, "serial")]);
    }
    let ch = &o["channel"];
    let mut port = 0;
    if logger {
        match strval(o, "addrMode") {
            "address" => {
                c.args(["-RTTAddress", strval(o, "address")]);
            }
            "ranges" => {
                c.args(["-RTTSearchRanges", strval(o, "ranges")]);
            }
            _ => (),
        }
        c.args(["-RTTChannel", &ch.to_string()]).arg(&file);
    } else {
        let first = o["telnetPort"]
            .as_u64()
            .filter(|v| *v != 0)
            .unwrap_or(19021) as u16;
        port = (first..=first.saturating_add(49))
            .find(|&p| TcpListener::bind(("127.0.0.1", p)).is_ok())
            .context("RTT 端口被占用")?;
        let script = match strval(o, "addrMode") {
            "address" => format!("exec SetRTTAddr {}\r\n", strval(o, "address")),
            "ranges" => format!("exec SetRTTSearchRanges {}\r\n", strval(o, "ranges")),
            _ => "// Auto\r\n".into(),
        };
        fs::write(&file, script)?;
        c.args([
            "-AutoConnect",
            "1",
            "-ExitOnError",
            "1",
            "-NoGui",
            "1",
            "-RTTTelnetPort",
            &port.to_string(),
            "-CommandFile",
        ])
        .arg(&file);
    }
    let mut probe = Probe {
        child: c.spawn()?,
        _tmp: tmp,
    };
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(12) {
        ensure!(probe.child.try_wait()?.is_none(), "J-Link 进程已退出");
        if logger {
            if let Ok(f) = File::open(&file) {
                return Ok(Port::Log(f, probe));
            }
        } else if let Ok(mut s) =
            TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(100))
        {
            s.set_read_timeout(Some(Duration::from_millis(5)))?;
            s.set_write_timeout(Some(Duration::from_secs(2)))?;
            if ch != 0 {
                write!(s, "$$SEGGER_TELNET_ConfigStr=RTTCh;{ch}$$")?
            }
            // A SEGGER greeting and the first target message can share one TCP packet.
            let mut head = Vec::new();
            let deadline = Instant::now() + Duration::from_millis(150);
            while Instant::now() < deadline && head.len() < 2048 {
                let mut buf = [0u8; 1024];
                match s.read(&mut buf) {
                    Ok(0) => bail!("RTT 服务已关闭"),
                    Ok(n) => head.extend_from_slice(&buf[..n]),
                    Err(e)
                        if matches!(
                            e.kind(),
                            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
                        ) =>
                    {
                        continue;
                    }
                    Err(e) => return Err(e.into()),
                }
                if b"SEGGER J-Link".starts_with(&head) {
                    continue;
                }
                if !head.starts_with(b"SEGGER J-Link") {
                    break;
                }
                let mut end = 0;
                for (i, line) in head.split_inclusive(|c| *c == 10).enumerate() {
                    if !line.ends_with(b"\n") {
                        break;
                    }
                    end += line.len();
                    if line.starts_with(b"Process:") || i == 3 {
                        head.drain(..end);
                        return Ok(Port::Telnet(s, probe, head));
                    }
                }
            }
            return Ok(Port::Telnet(s, probe, head));
        }
        thread::sleep(Duration::from_millis(40))
    }
    bail!("J-Link 连接超时")
}
impl Port {
    pub fn open(o: &V) -> Result<Self> {
        if o["kind"] == "rtt" {
            return rtt(&o["rtt"]);
        }
        let path = strval(o, "path");
        let baud = o["baudRate"].as_u64().unwrap_or(0);
        ensure!(
            (1..=12000000).contains(&baud)
                && !path.contains("..")
                && Regex::new(if cfg!(windows) {
                    r"(?i)^(?:\\\\\.\\)?COM[0-9]+$"
                } else {
                    r"^/dev/(tty[A-Za-z0-9_.-]+|pts/[0-9]+)$"
                })?
                .is_match(path),
            "串口或波特率无效"
        );
        use serialport::*;
        let bits = match o["dataBits"].as_u64() {
            Some(5) => DataBits::Five,
            Some(6) => DataBits::Six,
            Some(7) => DataBits::Seven,
            Some(8) => DataBits::Eight,
            _ => bail!("数据位无效"),
        };
        let par = match strval(o, "parity") {
            "even" => Parity::Even,
            "odd" => Parity::Odd,
            "none" => Parity::None,
            "mark" | "space" if cfg!(windows) => Parity::None,
            _ => bail!("校验位无效"),
        };
        let stop = match o["stopBits"].as_f64() {
            Some(1.) => StopBits::One,
            Some(2.) => StopBits::Two,
            Some(1.5) if cfg!(windows) => StopBits::One,
            _ => bail!("停止位无效"),
        };
        let flow = match strval(o, "flow") {
            "none" => FlowControl::None,
            "rtscts" => FlowControl::Hardware,
            "xonxoff" => FlowControl::Software,
            _ => bail!("流控无效"),
        };
        #[cfg(unix)]
        let p = serialport::new(path.trim_start_matches(r"\\.\"), baud as u32)
            .data_bits(bits)
            .parity(par)
            .stop_bits(stop)
            .flow_control(flow)
            .timeout(Duration::from_millis(5))
            .open_native()?;
        #[cfg(windows)]
        let p = NativePort::open(path)?;
        #[cfg(windows)]
        unsafe {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Devices::Communication::*;
            let h = p.as_raw_handle();
            let mut d = DCB {
                DCBlength: size_of::<DCB>() as _,
                ..Default::default()
            };
            ensure!(GetCommState(h, &mut d) != 0, "读取 DCB 失败");
            d.BaudRate = baud as u32;
            d.ByteSize = match bits {
                DataBits::Five => 5,
                DataBits::Six => 6,
                DataBits::Seven => 7,
                DataBits::Eight => 8,
            };
            d.Parity = match par {
                Parity::None => 0,
                Parity::Even => 2,
                Parity::Odd => 1,
            };
            d.StopBits = if stop == StopBits::Two { 2 } else { 0 };
            if o["parity"] == "mark" {
                d.Parity = 3
            }
            if o["parity"] == "space" {
                d.Parity = 4
            }
            if o["stopBits"] == 1.5 {
                d.StopBits = 1
            }
            d._bitfield = 1
                | 16
                | if d.Parity != 0 { 2 } else { 0 }
                | match flow {
                    FlowControl::Hardware => 4 | 8192,
                    FlowControl::Software => 4096 | 768,
                    _ => 4096,
                };
            d.XonChar = 17;
            d.XoffChar = 19;
            d.XonLim = 2048;
            d.XoffLim = 512;
            ensure!(SetCommState(h, &d) != 0, "串口参数不被驱动支持");
            SetupComm(h, 1 << 20, 65536);
            let t = COMMTIMEOUTS {
                ReadIntervalTimeout: u32::MAX,
                ReadTotalTimeoutMultiplier: u32::MAX,
                ReadTotalTimeoutConstant: 1000,
                WriteTotalTimeoutMultiplier: 0,
                WriteTotalTimeoutConstant: 10000,
            };
            ensure!(SetCommTimeouts(h, &t) != 0, "无法设置超时");
        }
        Ok(Self::Serial(p))
    }
    pub fn recv(&mut self, b: &mut [u8]) -> io::Result<usize> {
        let r = match self {
            Self::Serial(p) => p.read(b),
            Self::Telnet(s, p, pending) => {
                if !pending.is_empty() {
                    let n = pending.len().min(b.len());
                    b[..n].copy_from_slice(&pending[..n]);
                    pending.drain(..n);
                    return Ok(n);
                }
                if p.child.try_wait()?.is_some() {
                    return Err(io::Error::other("Commander 已退出"));
                }
                s.read(b)
            }
            Self::Log(f, p) => {
                let n = f.read(b)?;
                if n == 0 {
                    if p.child.try_wait()?.is_some() {
                        return Err(io::Error::other("Logger 已退出"));
                    }
                    thread::sleep(Duration::from_millis(4))
                }
                return Ok(n);
            }
        };
        match r {
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::TimedOut
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::Interrupted
                ) =>
            {
                Ok(0)
            }
            Ok(0) => Err(io::Error::other("设备已断开")),
            _ => r,
        }
    }
    pub fn send(&mut self, b: &[u8]) -> Result<()> {
        match self {
            Self::Serial(p) => p.write_all(b)?,
            Self::Telnet(s, _, _) => s.write_all(b)?,
            Self::Log(..) => bail!("Logger 仅支持接收"),
        };
        Ok(())
    }
    #[cfg(windows)]
    pub(super) fn stats(&self, s: &mut Stats) {
        if let Self::Serial(p) = self {
            unsafe {
                use std::os::windows::io::AsRawHandle;
                use windows_sys::Win32::Devices::Communication::*;
                let h = p.as_raw_handle();
                let mut err = 0;
                let mut st = COMSTAT::default();
                if ClearCommError(h, &mut err, &mut st) != 0 {
                    s.high = s.high.max(st.cbInQue);
                    s.over += u64::from(err & 3 != 0);
                    s.parity += u64::from(err & 4 != 0);
                    s.frame += u64::from(err & 8 != 0)
                }
                if s.rx == 0 {
                    let mut prop = COMMPROP::default();
                    prop.wPacketLength = size_of::<COMMPROP>() as _;
                    if GetCommProperties(h, &mut prop) != 0 {
                        s.rx = prop.dwCurrentRxQueue;
                        s.tx = prop.dwCurrentTxQueue
                    }
                }
            }
        }
    }
}
#[cfg(windows)]
use crate::overlapped::NativePort;
#[cfg(unix)]
type NativePort = serialport::TTYPort;

pub(crate) struct Writer(pub Option<Box<dyn Write + Send>>);
impl Writer {
    pub fn send(&mut self, b: &[u8]) -> Result<()> {
        self.0.as_mut().context("Logger 仅接收")?.write_all(b)?;
        Ok(())
    }
}
#[derive(Clone, Default)]
pub(crate) struct Stop {
    flag: Arc<std::sync::atomic::AtomicBool>,
    #[cfg(windows)]
    event: Option<crate::overlapped::Cancel>,
}
impl Stop {
    pub(crate) fn same_connection(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.flag, &other.flag)
    }
    pub fn set(&self) {
        self.flag.store(true, std::sync::atomic::Ordering::Release);
        #[cfg(windows)]
        if let Some(e) = &self.event {
            e.signal()
        }
    }
    pub fn get(&self) -> bool {
        self.flag.load(std::sync::atomic::Ordering::Acquire)
    }
}
impl Port {
    pub(crate) fn split(&self) -> Result<(Writer, Stop)> {
        let stop = Stop::default();
        let out: Option<Box<dyn Write + Send>> = match self {
            Self::Serial(p) => {
                #[cfg(windows)]
                {
                    return Ok((
                        Writer(Some(Box::new(p.writer()?))),
                        Stop {
                            event: Some(p.cancel.clone()),
                            ..stop
                        },
                    ));
                }
                #[cfg(unix)]
                {
                    Some(Box::new(p.try_clone_native()?))
                }
            }
            Self::Telnet(s, ..) => Some(Box::new(s.try_clone()?)),
            Self::Log(..) => None,
        };
        Ok((Writer(out), stop))
    }
}
