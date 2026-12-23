//! Preparation and one-shot dispatch for explicitly confirmed MCP requests.
use super::{Request, Service, payload, port::Stop};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

pub const APPROVAL_WINDOW: Duration = Duration::from_secs(25);
const MAX_BYTES: usize = 128;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    session_id: String,
    content: String,
    mode: String,
    encoding: String,
    ending: String,
}

pub struct SendRequest {
    session_id: String,
    bytes: Vec<u8>,
    expires: Instant,
}
impl SendRequest {
    pub(crate) fn parse(value: Value) -> Result<Self> {
        let a: Arguments = serde_json::from_value(value).context("Invalid send arguments")?;
        ensure!(
            (1..=128).contains(&a.session_id.len()),
            "Invalid session ID"
        );
        ensure!(
            matches!(a.mode.as_str(), "text" | "hex")
                && matches!(a.encoding.as_str(), "utf-8" | "gbk" | "ascii")
                && matches!(a.ending.as_str(), "none" | "cr" | "lf" | "crlf"),
            "Invalid send format"
        );
        ensure!(a.content.len() <= 512, "Command content is too long");
        let bytes = payload(
            &json!({"content":a.content,"mode":a.mode,"encoding":a.encoding,"ending":a.ending}),
        )?;
        ensure!(
            bytes.len() <= MAX_BYTES,
            "Maximum 128 wire bytes, including the line ending"
        );
        Ok(Self {
            session_id: a.session_id,
            bytes,
            expires: Instant::now() + APPROVAL_WINDOW,
        })
    }
}

pub struct PendingSend {
    request: SendRequest,
    // Bind approval to this connection instance, not just its reusable tab ID.
    target: Stop,
    port: String,
}

impl PendingSend {
    pub fn prompt(&self) -> String {
        // Escape control, non-ASCII, and bidi characters; show the exact bytes
        // separately so binary/NUL/line endings are never hidden or misleading.
        let safe: String = self
            .port
            .chars()
            .flat_map(|ch| {
                if ch.is_ascii_graphic() || ch == ' ' {
                    ch.to_string().chars().collect::<Vec<_>>()
                } else {
                    ch.escape_unicode().collect()
                }
            })
            .collect();
        let hex = self
            .request
            .bytes
            .iter()
            .map(|byte| format!("{byte:02X}"))
            .collect::<Vec<_>>()
            .join(" ");
        let preview = self
            .request
            .bytes
            .iter()
            .copied()
            .flat_map(std::ascii::escape_default)
            .map(char::from)
            .collect::<String>();
        format!(
            "允许 AI 向此串口发送一次？\n\n端口：{safe}\n内容：{preview}\n\nHEX（{} 字节，含结尾符）：\n{hex}\n\n仅本次有效；超过 25 秒不再发送。",
            self.request.bytes.len()
        )
    }

    pub fn valid_now(&self) -> bool {
        Instant::now() < self.request.expires
    }
}

impl Service {
    pub fn prepare_mcp_send(&self, request: SendRequest) -> Result<PendingSend> {
        ensure!(
            Instant::now() < request.expires,
            "Approval request expired; nothing sent"
        );
        let link = self
            .links
            .get(&request.session_id)
            .context("Session no longer exists")?;
        let session = link.state.lock().unwrap();
        ensure!(
            session.status == "connected" && !link.stop.get(),
            "Session is not connected"
        );
        ensure!(
            session.opt["kind"] != "rtt",
            "MCP sends only to serial ports, not J-Link RTT"
        );
        let port = session.opt["path"]
            .as_str()
            .context("Missing serial port")?
            .into();
        Ok(PendingSend {
            request,
            target: link.stop.clone(),
            port,
        })
    }

    pub fn finish_mcp_send(
        &self,
        pending: PendingSend,
        approved: bool,
        reply: oneshot::Sender<Result<super::mcp::Snapshot>>,
    ) {
        if reply.is_closed() {
            return;
        }
        let invalid = |msg| Err(anyhow::anyhow!("{msg}"));
        if !approved {
            let _ = reply.send(invalid("User declined; nothing sent"));
            return;
        }
        if !pending.valid_now() {
            let _ = reply.send(invalid("Approval expired; nothing sent"));
            return;
        }
        let Some(link) = self.links.get(&pending.request.session_id).filter(|link| {
            !link.stop.get()
                && pending.target.same_connection(&link.stop)
                && link.state.lock().unwrap().status == "connected"
        }) else {
            let _ = reply.send(invalid("Connection changed; nothing sent"));
            return;
        };
        let request = Request::Mcp {
            bytes: pending.request.bytes,
            expires: pending.request.expires,
            reply,
        };
        if let Err(err) = link.tx.try_send(request) {
            let request = match err {
                std::sync::mpsc::TrySendError::Full(r)
                | std::sync::mpsc::TrySendError::Disconnected(r) => r,
            };
            request.fail("Serial send queue is busy or closed; nothing sent");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wire_bytes_include_explicit_line_endings_and_respect_cap() {
        let build = |s: &str| {
            SendRequest::parse(json!({
                "session_id":"session-1","mode":"text","encoding":"utf-8","content":s,"ending":"crlf"
            }))
        };
        assert_eq!(build("µ").unwrap().bytes, [0xc2, 0xb5, 0x0d, 0x0a]);
        assert!(build(&"x".repeat(127)).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn one_shot_transmit_requires_live_approval_for_exact_connection() -> Result<()> {
        use super::super::mcp::Snapshot;
        use serialport::{SerialPort, TTYPort};
        use std::io::Read;
        let (mut peer, slave) = TTYPort::pair()?;
        peer.set_timeout(Duration::from_millis(150))?;
        let path = slave.name().unwrap();
        let tmp = tempfile::tempdir()?;
        let mut service = Service::new(tmp.path().into());
        let options = json!(["session-test",{
            "path":path,"baudRate":115200,"dataBits":8,"stopBits":1,"parity":"none","flow":"none"
        }]);
        let request = || {
            SendRequest::parse(json!({
                "session_id":"session-test","mode":"hex","encoding":"ascii","content":"41 00","ending":"crlf"
            }))
        };
        service.call("open", &options)?;
        let denied = service.prepare_mcp_send(request()?)?;
        assert!(denied.prompt().contains("41 00 0D 0A"));
        let (reply, recv) = oneshot::channel();
        service.finish_mcp_send(denied, false, reply);
        assert!(recv.blocking_recv()?.is_err());
        let mut buf = [0; 4];
        assert!(peer.read(&mut buf).is_err());
        let stale = service.prepare_mcp_send(request()?)?;
        service.call("close", &json!(["session-test"]))?;
        service.call("open", &options)?;
        let (reply, recv) = oneshot::channel();
        service.finish_mcp_send(stale, true, reply);
        assert!(recv.blocking_recv()?.is_err());
        assert!(peer.read(&mut buf).is_err());
        let mut late = service.prepare_mcp_send(request()?)?;
        late.request.expires = Instant::now();
        let (reply, recv) = oneshot::channel();
        service.finish_mcp_send(late, true, reply);
        assert!(recv.blocking_recv()?.is_err());
        assert!(peer.read(&mut buf).is_err());
        let live = service.prepare_mcp_send(request()?)?;
        let (reply, recv) = oneshot::channel();
        service.finish_mcp_send(live, true, reply);
        assert!(matches!(recv.blocking_recv()??, Snapshot::Sent(_)));
        peer.read_exact(&mut buf)?;
        assert_eq!(buf, [0x41, 0, 13, 10]);
        assert!(peer.read(&mut buf).is_err());
        Ok(())
    }
}
