# SerialAssistant 1.0.0 · Rust
本包为第二轮后端优化版。变更、实测和复测步骤见 Rust后端优化实测.md。

基于 shaw2001/serial-assistant 0.5.4，提交 d9220362aab80b0b8081412f71d69900a6cb7e99。[下载 Windows x64 便携包](https://github.com/shaw2001/serial-assistant/releases/tag/v1.0.0)。

## 运行

Windows 10/11 x64，需要 Microsoft Edge WebView2 Runtime。便携包请完整解压，保留同目录的 WebView2Loader.dll，再启动 SerialAssistant.exe。程序未经签名。配置和日志位于 %APPDATA%\SerialAssistant-Rust。要迁移，请从旧版导出配置，再在新版导入。导入时关闭历史持久化、自动更新和落盘。只使用可信的本机 SEGGER 安装目录。手动检查更新仍访问原项目的 GitHub 发布页，其中的版本可能使用 Go。

## 构建与验证

在已安装 MSVC C++ 工具、Windows SDK 和 Rust stable 的 x64 Native Tools Command Prompt 中，进入源码根目录。使用 Node.js 24 构建前端，生产构建无需 Go。首次构建会从 OPPO 下载并校验字体。

    npm ci
    npm run build

    cargo build --locked --release --manifest-path rust/Cargo.toml

产物位于 rust/target/release/serial-assistant.exe。Windows MSVC 使用 WebView2 的静态加载器。GNU 交叉编译时需随附 WebView2Loader.dll。需要修改前端时用 Node 24 执行 npm ci 和 npm run build，然后重新编译 Rust。

    npm ci
    npm test
    cargo test --locked --release --manifest-path rust/Cargo.toml

Linux 可执行完整的四路 PTY 和模拟 J-Link 测试，需要 Python 3。Windows 运行其中的通用用例。性能复现实验另需 Linux、Go 1.26.12 和 Python 3，运行 bash rust/bench/run.sh。结果会写回 rust/bench 下的 JSON 文件。

## 代码位置

- src/renderer 和 dist 保持原有页面与前端资源。rust/bridge.js 保留 serialAPI 及 80 ms 轮询。
- rust/src/desktop.rs 管理窗口、WebView2 本地资源、IPC、文件对话框与更新查询。
- rust/src/lib.rs 负责每个连接的收发线程、命令、周期发送、事件队列与历史缓存。
- rust/src/journal.rs 管理异步日志与导出边界，overlapped.rs 管理 Windows I/O，packet.rs 和 rust/shared.js 实现共享内存数据通道。
- rust/src/port.rs 负责 Windows 串口参数、流控、驱动错误统计、J-Link Commander 与 Logger。
- rust/src/storage.rs 负责配置、隐私处理、原子保存、按序合并磁盘与内存记录。
- rust/bench/base 只为复现 Go 对照组保留。src/main 中旧 JS 模块只供原项目测试使用。两者都不会链接到应用。

## 测试边界

目前完成 Linux 核心、虚拟串口、模拟 RTT、原有 JS 测试与 Windows x64 交叉编译。Windows 真机启动、窗口交互、设备拔插、长时间落盘和真实探针仍待验收。新版每路独立读写，Windows 使用重叠 I/O，日志在独立线程写入。日志目录接近 1 GiB 时提前停止捕获。与旧版相比，RTT 子进程错误提示较简略，旧版诊断日志及固定 WebView2 Runtime 适配未迁移。配置校验规则也有差异。建议先用独立配置试用，保留原版。

建议真机按顺序检查窗口缩放和关闭、四路并发收发、USB 拔插再连接、RTS/CTS、MSH Tab 补全、RTT 上下行、80 ms 界面刷新下的长时落盘及日志导出。高负载时检查 viewDropped、captureDropped 以及驱动溢出计数。
