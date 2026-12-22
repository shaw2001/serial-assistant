# Rust 后端优化版

原有渲染器、JS 桥、HTML、CSS、字体、前端 JS 构建结果均与上一版逐字节一致。轮询仍为 80 ms。无新事件且状态完全相同时，后端返回空结果，避免重复更新控件。采用支持运行时指令集选择的 Base64 编码、线程独立的复用缓冲和共享字符串。日志写入复用 JSON 缓冲，文件夹配额检查之外的写入不再持有跨会话互斥锁。

## 实测

在同一 Debian 13 x86-64 环境使用 Rust 1.100.1 release，新旧 Rust 进程交替执行，每组预热一次，再取 7 次中位数。测试在内存中记录 65,536 条，按 64 条一批生成 JSON，未开启磁盘日志。峰值 RSS 取自 wait4，包含进程开销。

| 单条大小 | 原 Rust 耗时 | 本版耗时 | 原 Rust RSS | 本版 RSS |
|---|---:|---:|---:|---:|
| 64 B | 38.79 ms | 35.39 ms | 24.91 MiB | 20.87 MiB |
| 4096 B | 434.65 ms | 270.93 ms | 265.09 MiB | 261.29 MiB |

模拟两次轮询之间积压 2048 条 4096 B 记录。原版跳过 5,394,432 字节显示，本版按顺序分三批送出 2,994,176、2,994,176、2,400,256 字节，逐字节校验一致。原先显示队列超限就跳过，现在利用已有缓存记录待发送位置。单批沿用每路约 4 MiB 预算及 20,000 条上限。持续超载时可能出现显示延迟，未送出的记录被 50,000 条或 64 MiB 显示缓存淘汰后仍会计入 viewDropped。viewPending 为待送记录数。清空时同步取消待送，完整历史和磁盘日志仍可导出。

另做 7 轮 Linux PTY 测试，每轮输入 8 MiB，每次处理完一批后等待 80 ms，分别解码检查界面消息和导出文件，全部一致。没有测量 Windows 真实硬件、WebView2 帧率或光学效果。附带的性能对比.md 为首版 Rust 与 Go 的历史对照，运行时段与本表不同。

## Linux 复测

在 rust 目录下执行以下命令。Python 3、Rust stable 与 GNU timeout 需可用。

    cargo test --locked --release
    bash bench/compare-rust.sh
    cargo build --locked --release --examples
    timeout 60 python3 bench/check-pty.py

原始数据在 bench/rust-pair.json。每次微基准的三个值按顺序为毫秒、峰值 RSS MiB 和 JSON 字节总数。原 Rust 源码在 bench/previous，仅用于对照。Windows 版使用独立于 Go 的 SerialAssistant-Rust 配置目录，与上一 Rust 试用版共用配置，请避免同时运行。
