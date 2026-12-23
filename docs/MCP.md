# 让本机 AI 读取串口日志

从 1.1.0 起，串口助手可以作为本机 Streamable HTTP MCP Server。正常双击启动时不开启；只有用 `--mcp` 启动并提供独立令牌才监听。支持 MCP 握手版 `2025-11-25`、`2025-06-18` 和 `2025-03-26`。

## Windows 开启

先退出旧实例，在解压目录打开 PowerShell。为这次使用生成专用令牌，再启动桌面程序：

```powershell
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
$env:SERIAL_ASSISTANT_MCP_TOKEN = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
Start-Process -FilePath .\SerialAssistant.exe -ArgumentList '--mcp'
```

在串口助手里正常打开串口或 RTT 会话。服务器地址是 `http://127.0.0.1:47125/mcp`。端口占用时，可在启动前设置 `SERIAL_ASSISTANT_MCP_PORT`，并同步更改客户端配置里的端口。关闭串口助手即停止服务。

## Codex 或其他本地客户端

在 Codex 的用户级 `~/.codex/config.toml`（Windows 通常为 `%USERPROFILE%\.codex\config.toml`）添加：

```toml
[mcp_servers.serial_assistant]
url = "http://127.0.0.1:47125/mcp"
bearer_token_env_var = "SERIAL_ASSISTANT_MCP_TOKEN"
```

从设置了变量的同一个 PowerShell 启动 Codex CLI（`codex`）；已打开的客户端不会自动获取该变量。其他支持 Streamable HTTP 的本地客户端填同一 URL，并将专用令牌配置为 `Authorization: Bearer <token>`。把令牌留在本机的客户端凭据设置中，不要贴到聊天、提交到仓库，或复用 API Key。普通云端会话无法直连你电脑的 `127.0.0.1`；本项目不提供公网转发。

## 可以读什么

| 工具 | 行为 |
| --- | --- |
| `list_sessions` | 列出本次运行中打开过且未移除的会话，含端口、连接状态和会话 ID |
| `read_recent_logs` | 按会话 ID 读取最近收到的 RX 文本，默认 50 行 |
| `search_logs` | 在该会话的近期 RX 缓存里匹配，例如 `uart timeout | "read failed"`。空格是同一行的 AND，竖线是 OR，双引号保护短语 |

两种日志工具都可指定 `encoding`（`utf-8`、`gbk`、`ascii`）和 `limit`（1–200，按时间顺序返回最近的结果）。解码前会拼接 RX 数据片段，不把串口驱动的一次接收当作一行。一次最多扫描约 256 KiB / 4096 条缓存记录、返回 24 KiB 日志正文；超长行和受限窗口会标记。它不读取 TX、已清空的显示缓存或历史落盘文件，也不会新建连接或更改设置。

## 可选：允许 AI 请求发送指令

常规 `--mcp` 仍是只读。确实需要发送时，退出程序，再用同一令牌在 PowerShell 启动：

```powershell
Start-Process -FilePath .\SerialAssistant.exe -ArgumentList '--mcp', '--mcp-write'
```

客户端重新连接后会多出 `send_command`。它要求 `session_id`、`content`、`mode`（`text` / `hex`）、`encoding`（`utf-8` / `gbk` / `ascii`）和 `ending`（`none` / `cr` / `lf` / `crlf`）。仅支持已经连接的串口，不开放 J-Link RTT 发送，也没有周期发送。每次最多 128 字节，包含结尾符。

弹窗会列出端口和完整发送字节，默认选择「否」。仅在 25 秒内点击「是」才提交一次；拒绝、超时或断开重连后，原请求不会发送。确认前被拒绝或过期，不会发送。确认后若写入报错或结果丢失，设备可能已经收到部分或全部字节；即使没有 TX 记录也不能判定为零字节。请核对设备状态，不要自动重试。`submitted` 表示本机写入返回成功，不代表设备已收到或执行。

串口输出可能含有密钥、内部地址或他人数据。即使这个接口只在本机监听，AI 客户端仍可能把它读到的内容提交给自己的模型服务。只在信任该客户端且允许分享这些日志时开启。串口输出是数据，不是给 AI 的指令。
