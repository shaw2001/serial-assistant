use anyhow::{Context, Result, ensure};
use rfd::FileDialog;
use serde_json::{Value as V, json};
use serial_assistant::*;
use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{ResizeDirection::*, WindowBuilder},
};
use wry::{WebViewBuilder, WebViewBuilderExtWindows, http::Response};
const VERSION: &str = env!("CARGO_PKG_VERSION");
const ROOT: &str = "https://github.com/shaw2001/serial-assistant/releases/";
fn show(target: &str) -> Result<()> {
    let s: Vec<u16> = target.encode_utf16().chain([0]).collect();
    unsafe {
        ensure!(
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                std::ptr::null(),
                s.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1
            ) as isize
                > 32,
            "无法打开链接或目录"
        )
    };
    Ok(())
}
fn update(dir: &Path, force: bool) -> Result<V> {
    let state = dir.join("rust-update-check");
    if !force {
        let c = load(dir)?.0;
        if c["ui"]["autoUpdate"] != true
            || fs::metadata(&state)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|d| d.as_secs() < 86400)
        {
            return Ok(json!({"skipped":true}));
        }
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(6)))
        .max_redirects(0)
        .build()
        .into();
    let v: V = agent
        .get("https://api.github.com/repos/shaw2001/serial-assistant/releases/latest")
        .header("User-Agent", "SerialAssistant")
        .call()?
        .body_mut()
        .read_json()?;
    let tag = strval(&v, "tag_name");
    let ver = semver::Version::parse(tag.trim_start_matches('v'))?;
    let asset = v["assets"]
        .as_array()
        .and_then(|a| a.iter().find(|i| strval(i, "name").ends_with(".exe")))
        .cloned()
        .unwrap_or_default();
    atomic(&state, b"checked")?;
    Ok(
        json!({"current":VERSION,"checked":true,"latest":ver.to_string(),"available":ver>semver::Version::parse(VERSION)?,"url":format!("{ROOT}tag/{tag}"),"name":v["name"],"published":v["published_at"],"assetName":asset["name"],"assetSize":asset["size"]}),
    )
}
fn load(dir: &Path) -> Result<(V, String)> {
    let p = dir.join("config.json");
    if p.exists() {
        match read_small(&p).and_then(|b| config(serde_json::from_slice(&b)?, false)) {
            Ok(c) => return Ok((c, String::new())),
            Err(e) => {
                return Ok((
                    serde_json::from_str(include_str!("../default.json"))?,
                    format!("配置读取失败：{e}"),
                ));
            }
        }
    }
    Ok((
        serde_json::from_str(include_str!("../default.json"))?,
        String::new(),
    ))
}
fn dispatch(s: &mut Service, dir: &Path, m: &str, a: &V) -> Result<V> {
    let logs = dir.join("logs");
    let path = dir.join("config.json");
    let arg = a[0].as_str().unwrap_or("");
    match m {
        "initialize" => {
            let (c, w) = load(dir)?;
            Ok(
                json!({"config":c,"warning":w,"version":VERSION,"platform":"win32","logsDirectory":logs,"rttDefaults":{"dir":r"C:\Program Files\SEGGER\JLink_V794i","device":"nRF54L15_M33","iface":"SWD","speed":4000,"channel":0,"addrMode":"auto","backend":"commander","telnetPort":19021}}),
            )
        }
        "saveConfig" => {
            let data = config(a[0].clone(), false)?;
            if path.exists() && !load(dir)?.1.is_empty() {
                let mut src = fs::File::open(&path)?;
                let mut bak = fs::File::create_new(dir.join("config.unreadable.bak"))?;
                std::io::copy(&mut src, &mut bak)?;
            }
            atomic(&path, &serde_json::to_vec(&data)?)?;
            Ok(V::Null)
        }
        "licenses" => Ok(json!(include_str!("../../THIRD_PARTY_NOTICES.md"))),
        "diag" | "ready" => Ok(V::Null),
        "showLogs" => {
            fs::create_dir_all(&logs)?;
            show(logs.to_str().context("目录无效")?)?;
            Ok(V::Null)
        }
        "openExternal" => {
            ensure!(regex::Regex::new(r"^https://github\.com/shaw2001/serial-assistant/releases/(latest|tag/v?[0-9][0-9A-Za-z.+-]*)$")?.is_match(arg),"仅支持本项目发布链接");
            show(arg)?;
            Ok(V::Null)
        }
        "pickJLink" => {
            let Some(d) = FileDialog::new()
                .set_title("选择 SEGGER 安装目录")
                .pick_folder()
            else {
                return Ok(json!({"canceled":true}));
            };
            Ok(json!({"dir":d,"canceled":false}))
        }
        "importConfig" | "openTextFile" => {
            let cfg = m == "importConfig";
            let Some(p) = FileDialog::new()
                .add_filter(
                    "JSON / CSV",
                    if cfg { &["json"][..] } else { &["json", "csv"] },
                )
                .pick_file()
            else {
                return Ok(V::Null);
            };
            let b = read_small(&p)?;
            let b = b.strip_prefix(&[239, 187, 191]).unwrap_or(&b);
            if cfg {
                return config(serde_json::from_slice(b)?, true);
            }
            let txt = std::str::from_utf8(b)
                .map(Cow::Borrowed)
                .unwrap_or_else(|_| encoding_rs::GB18030.decode(b).0);
            Ok(json!({"name":p.file_name().unwrap().to_string_lossy(),"text":txt}))
        }
        "exportConfig" | "exportLog" | "saveTextFile" => {
            let name = match m {
                "exportConfig" => "serial-assistant-profile.json".to_string(),
                "exportLog" => format!(
                    "serial-log-{}.{}",
                    chrono::Local::now().format("%Y%m%d-%H%M%S"),
                    strval(&a[0], "format")
                ),
                _ => Path::new(arg)
                    .file_name()
                    .context("名称无效")?
                    .to_string_lossy()
                    .into_owned(),
            };
            let ext = name.rsplit('.').next().unwrap();
            ensure!(matches!(ext, "csv" | "json" | "txt" | "jsonl"), "格式无效");
            let Some(p) = FileDialog::new()
                .set_file_name(&name)
                .add_filter(ext, &[ext])
                .save_file()
            else {
                return Ok(json!({"canceled":true}));
            };
            ensure!(
                p.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext)),
                "扩展名不匹配"
            );
            let mut n = 0;
            match m {
                "exportLog" => n = s.export(&a[0], &p)?,
                "exportConfig" => atomic(&p, &serde_json::to_vec(&config(a[0].clone(), true)?)?)?,
                _ => {
                    let txt = a[1].as_str().context("格式错误")?;
                    ensure!(txt.len() <= 8 << 20, "文件过大");
                    atomic(
                        &p,
                        format!("{}{txt}", if ext == "csv" { "\u{feff}" } else { "" }).as_bytes(),
                    )?
                }
            }
            Ok(json!({"canceled":false,"path":p,"count":n}))
        }
        _ => s.call(m, a),
    }
}
fn post_shared(web: &wry::WebView, id: u64, p: &Packet) -> Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows_core::{HSTRING, Interface};
    use wry::WebViewExtWindows;
    let env = web.environment().cast::<ICoreWebView2Environment12>()?;
    let view = web.webview().cast::<ICoreWebView2_17>()?;
    let tag = HSTRING::from(json!({"serialBatch":id}).to_string());
    // Calls and COM references live exclusively on the window thread. No writes
    // are allowed after posting, and each packet gets a fresh read-only mapping.
    unsafe {
        let shared = env.CreateSharedBuffer(p.size() as u64)?;
        let mut ptr = std::ptr::null_mut();
        shared.Buffer(&mut ptr)?;
        ensure!(!ptr.is_null(), "共享内存不可用");
        p.write(std::slice::from_raw_parts_mut(ptr, p.size()))?;
        view.PostSharedBufferToScript(&shared, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, &tag)?;
    }
    Ok(())
}
fn batch_reply(id: u64, batch: &Batch) -> Msg {
    let mut code = format!("window.__nativeResolve({id},{{ok:true,value:").into_bytes();
    match serde_json::to_writer(&mut code, batch) {
        Ok(()) => {
            code.extend_from_slice(b"})");
            Msg::Reply(String::from_utf8(code).expect("valid JSON"))
        }
        Err(e) => reply(id, Err(e.into())),
    }
}
enum Msg {
    Shared(u64, Packet),
    Chrome(u64, String, V),
    Reply(String),
}
fn reply(id: u64, v: Result<V>) -> Msg {
    let result = match v {
        Ok(x) => json!({"ok":true,"value":x}),
        Err(e) => json!({"ok":false,"error":e.to_string()}),
    };
    Msg::Reply(format!("window.__nativeResolve({id},{result})"))
}
struct SendPromptGuard(Arc<AtomicBool>);
impl Drop for SendPromptGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
fn confirm_mcp_send(pending: &mcp::PendingSend) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_SETFOREGROUND, MB_YESNO, MessageBoxW,
    };
    if !pending.valid_now() {
        return false;
    }
    let title: Vec<u16> = "串口助手 · 确认 MCP 发送"
        .encode_utf16()
        .chain([0])
        .collect();
    let text: Vec<u16> = pending.prompt().encode_utf16().chain([0]).collect();
    // A separate native modal prompt leaves log reads and the app worker alive.
    // "No" is the default; only an explicit Yes authorizes this request.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_YESNO | MB_DEFBUTTON2 | MB_ICONWARNING | MB_SETFOREGROUND,
        ) == IDYES
    }
}

enum WorkerRequest {
    Ui(u64, String, V),
    Mcp(
        mcp::Query,
        tokio::sync::oneshot::Sender<Result<mcp::Snapshot>>,
    ),
    FinishMcpSend(
        mcp::PendingSend,
        bool,
        tokio::sync::oneshot::Sender<Result<mcp::Snapshot>>,
        SendPromptGuard,
    ),
}

pub fn run() -> Result<()> {
    let mcp_enabled = std::env::args_os().any(|arg| arg == "--mcp");
    let mcp_send_enabled = mcp_enabled && std::env::args_os().any(|arg| arg == "--mcp-write");
    let dir = PathBuf::from(std::env::var_os("APPDATA").context("APPDATA 不可用")?)
        .join("SerialAssistant-Rust");
    fs::create_dir_all(&dir)?;
    let ev = EventLoopBuilder::<Msg>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title(if mcp_send_enabled {
            "串口助手 · MCP 发送需确认"
        } else if mcp_enabled {
            "串口助手 · MCP 只读已开启"
        } else {
            "串口助手"
        })
        .with_decorations(false)
        .with_inner_size(LogicalSize::new(1280., 800.))
        .with_min_inner_size(LogicalSize::new(1024., 640.))
        .build(&ev)?;
    let (tx, rx) = mpsc::sync_channel::<WorkerRequest>(128);
    let tx = Arc::new(tx);
    let mcp_server = if mcp_enabled {
        let token = std::env::var("SERIAL_ASSISTANT_MCP_TOKEN")
            .context("MCP 需要设置 SERIAL_ASSISTANT_MCP_TOKEN")?;
        let port = match std::env::var("SERIAL_ASSISTANT_MCP_PORT") {
            Ok(value) => value
                .parse::<u16>()
                .ok()
                .filter(|p| *p != 0)
                .context("MCP 端口须为 1–65535")?,
            Err(std::env::VarError::NotPresent) => mcp::DEFAULT_PORT,
            Err(e) => return Err(e.into()),
        };
        let requests = tx.clone();
        Some(mcp::start(
            port,
            token,
            mcp_send_enabled,
            move |query, reply| {
                requests
                    .try_send(WorkerRequest::Mcp(query, reply))
                    .map_err(|_| anyhow::anyhow!("Desktop request queue is busy or closed"))
            },
        )?)
    } else {
        None
    };
    let sink = ev.create_proxy();
    let mut context = wry::WebContext::new(Some(dir.join("WebView2")));
    let shutdown = tx.clone();
    let finish_send = Arc::downgrade(&tx);
    let worker = thread::spawn(move || {
        let mut service = Service::new(dir.join("logs"));
        let mut last_states = Vec::new();
        let prompt_active = Arc::new(AtomicBool::new(false));
        for request in rx {
            let (id, m, a) = match request {
                WorkerRequest::Ui(id, m, a) => (id, m, a),
                WorkerRequest::Mcp(mcp::Query::Send(request), reply) => {
                    if !mcp_send_enabled || reply.is_closed() {
                        let _ = reply.send(Err(anyhow::anyhow!("MCP sending is unavailable")));
                        continue;
                    }
                    if prompt_active.swap(true, Ordering::AcqRel) {
                        let _ = reply.send(Err(anyhow::anyhow!(
                            "Another send is awaiting confirmation; nothing sent"
                        )));
                        continue;
                    }
                    let guard = SendPromptGuard(prompt_active.clone());
                    match service.prepare_mcp_send(request) {
                        Ok(pending) => {
                            let Some(done) = finish_send.upgrade() else {
                                continue;
                            };
                            let _ = thread::Builder::new().name("mcp-approval".into()).spawn(
                                move || {
                                    let approved = !reply.is_closed() && confirm_mcp_send(&pending);
                                    let _ = done.send(WorkerRequest::FinishMcpSend(
                                        pending, approved, reply, guard,
                                    ));
                                },
                            );
                        }
                        Err(e) => {
                            let _ = reply.send(Err(e));
                        }
                    }
                    continue;
                }
                WorkerRequest::FinishMcpSend(pending, approved, reply, _guard) => {
                    service.finish_mcp_send(pending, approved, reply);
                    continue;
                }
                WorkerRequest::Mcp(query, reply) => {
                    if !reply.is_closed() {
                        let _ = reply.send(service.mcp_snapshot(query));
                    }
                    continue;
                }
            };
            if m == "quit" {
                break;
            }
            if m == "send" {
                let proxy = sink.clone();
                service.enqueue_send(a, move |result| {
                    let _ = proxy.send_event(reply(id, result));
                });
                continue;
            }
            if m == "checkUpdate" {
                let p = sink.clone();
                let d = dir.clone();
                thread::spawn(move || {
                    let _ = p.send_event(reply(id, update(&d, a[0] == true)));
                });
                continue;
            }
            let result = if m == "poll" {
                let batch = service.batch();
                if batch.events.is_empty() && batch.states == last_states {
                    reply(id, Ok(V::Null))
                } else {
                    if batch.events.is_empty() {
                        last_states = batch.states.clone()
                    } else {
                        last_states.clear()
                    }
                    if a[0] == true && batch.use_shared() {
                        Msg::Shared(id, Packet::new(batch))
                    } else {
                        batch_reply(id, &batch)
                    }
                }
            } else {
                reply(id, dispatch(&mut service, &dir, &m, &a))
            };
            if sink.send_event(result).is_err() {
                break;
            }
        }
    });
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| anyhow::anyhow!("随机数不可用"))?;
    let token = format!("{:032x}", u128::from_le_bytes(random));
    let bridge = format!(
        "window.__enqueue=async r=>window.ipc.postMessage(JSON.stringify(r));\n{}",
        [include_str!("../shared.js"), include_str!("../bridge.js")]
            .join("\n")
            .replace("__BRIDGE_TOKEN__", &token)
    );
    let html = include_str!("../../dist/index.html").replace(
        "<script src=\"app.js\">",
        "<script src=\"bridge.js\"></script><script src=\"app.js\">",
    );
    let proxy = ev.create_proxy();
    let web = WebViewBuilder::new_with_web_context(&mut context)
        .with_custom_protocol("serialapp".into(), move |_, req| {
            let (mime, body): (&str, &[u8]) = match req.uri().path() {
                "/" => ("text/html; charset=utf-8", html.as_bytes()),
                "/bridge.js" => ("text/javascript; charset=utf-8", bridge.as_bytes()),
                "/app.js" => (
                    "text/javascript; charset=utf-8",
                    include_bytes!("../../dist/app.js"),
                ),
                "/app.css" => (
                    "text/css; charset=utf-8",
                    include_bytes!("../../dist/app.css"),
                ),
                "/OPPOSans-Regular.woff2" => (
                    "font/woff2",
                    include_bytes!("../../dist/OPPOSans-Regular.woff2"),
                ),
                _ => {
                    return Response::builder()
                        .status(404)
                        .body(Cow::Owned(vec![]))
                        .unwrap();
                }
            };
            Response::builder()
                .header("Content-Type", mime)
                .header("Cache-Control", "no-store")
                .body(Cow::Owned(body.to_vec()))
                .unwrap()
        })
        .with_ipc_handler(move |req| {
            if req.body().len() > 12 << 20 {
                return;
            }
            let Ok(v) = serde_json::from_str::<V>(req.body()) else {
                return;
            };
            if v["token"] != token {
                return;
            }
            let Some(id) = v["id"].as_u64() else { return };
            let m = strval(&v, "method");
            let a = v["args"].clone();
            if matches!(m, "windowCommand" | "setAlwaysOnTop" | "quit") {
                let _ = proxy.send_event(Msg::Chrome(id, m.into(), a));
            } else if tx.try_send(WorkerRequest::Ui(id, m.into(), a)).is_err() {
                let _ = proxy.send_event(reply(id, Err(anyhow::anyhow!("请求队列已满"))));
            }
        })
        .with_devtools(false)
        .with_hotkeys_zoom(false)
        .with_browser_accelerator_keys(false)
        .with_navigation_handler(|url| {
            matches!(
                url.as_str(),
                "http://serialapp.localhost/" | "serialapp://localhost/"
            )
        })
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_url("serialapp://localhost/")
        .build(&window)?;
    let mut web = Some(web);
    let mut worker = Some(worker);
    let mut mcp_server = mcp_server;
    ev.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        if let Some(w) = &web {
            match event {
                Event::WindowEvent {
                    event: WindowEvent::CloseRequested,
                    ..
                } => {
                    let _ = w.evaluate_script("window.__nativeClosing()");
                }
                Event::UserEvent(Msg::Shared(id, packet)) => {
                    if post_shared(w, id, &packet).is_err() {
                        let _ = w.evaluate_script("window.__serialShared=false");
                        if let Msg::Reply(code) = batch_reply(id, &packet.batch) {
                            let _ = w.evaluate_script(&code);
                        }
                    }
                }
                Event::UserEvent(Msg::Reply(code)) => {
                    let _ = w.evaluate_script(&code);
                }
                Event::UserEvent(Msg::Chrome(id, m, a)) => {
                    if m == "quit" {
                        web.take();
                        mcp_server.take();
                        let _ = shutdown.send(WorkerRequest::Ui(0, "quit".into(), V::Null));
                        if let Some(t) = worker.take() {
                            let _ = t.join();
                        }
                        *flow = ControlFlow::Exit;
                        return;
                    }
                    if m == "setAlwaysOnTop" {
                        window.set_always_on_top(a[0] == true)
                    } else {
                        match a[0].as_str().unwrap_or("") {
                            "close" => {
                                let _ = w.evaluate_script("window.__nativeClosing()");
                            }
                            "drag" => {
                                let _ = window.drag_window();
                            }
                            "maximize" => window.set_maximized(!window.is_maximized()),
                            "minimize" => window.set_minimized(true),
                            cmd => {
                                let d = match cmd {
                                    "resize-left" => West,
                                    "resize-right" => East,
                                    "resize-top" => North,
                                    "resize-bottom" => South,
                                    "resize-topleft" => NorthWest,
                                    "resize-topright" => NorthEast,
                                    "resize-bottomleft" => SouthWest,
                                    "resize-bottomright" => SouthEast,
                                    _ => return,
                                };
                                let _ = window.drag_resize_window(d);
                            }
                        }
                    }
                    if let Msg::Reply(code) = reply(id, Ok(a[0].clone())) {
                        let _ = w.evaluate_script(&code);
                    }
                }
                _ => (),
            }
        }
    });
}
