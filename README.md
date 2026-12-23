# SerialAssistant · Rust

Windows 多串口调试工具。Rust 版重写了原生后端，保留 WebView2 界面、Liquid Glass 动画和折射效果。默认分支 `main` 是 Rust 开发主线，原 Go 版保留在 `legacy-go`。

## 下载与版本

| 版本 | 源码分支 | Windows x64 下载 |
| --- | --- | --- |
| **Rust v1.0.0**（当前正式版） | [`v1.0.0`](https://github.com/shaw2001/serial-assistant/tree/v1.0.0) | [发布页](https://github.com/shaw2001/serial-assistant/releases/tag/v1.0.0) · [便携 ZIP](https://github.com/shaw2001/serial-assistant/releases/download/v1.0.0/SerialAssistant-1.0.0-win-x64.zip) |
| **Go v0.5.4** | [`legacy-go`](https://github.com/shaw2001/serial-assistant/tree/legacy-go) | [发布页](https://github.com/shaw2001/serial-assistant/releases/tag/v0.5.4) · [单文件 EXE](https://github.com/shaw2001/serial-assistant/releases/download/v0.5.4/SerialAssistant-0.5.4-win-x64.exe) |

Rust 版请完整解压再运行 `SerialAssistant.exe`；不要拿它直接覆盖 Go 版的单文件 EXE。两版都需要 Microsoft Edge WebView2 Runtime。发布页提供 `SHA256SUMS.txt`。

## 使用与迁移

- 支持最多四个串口会话、文本 / HEX 收发、周期发送、J-Link RTT、日志搜索与 Tab 补全。搜索示例：`uart timeout` 同行同时匹配，`uart | spi` 匹配任一组，`"read failed"` 匹配短语。
- 配置与日志在 `%APPDATA%\SerialAssistant-Rust`。从 Go 版迁移时，在旧版导出配置，再在 Rust 版导入；日志不随配置导入。
- 发布包用 MSVC 构建，使用静态 WebView2 加载器；仍需要系统 WebView2 Runtime。使用 J-Link RTT 时需安装 SEGGER J-Link 软件。程序未签名。

## 本机 MCP（1.1.0 起）

支持 Codex 等本地客户端列出会话、读取和搜索近期串口 / RTT 接收日志。默认关闭；发送需要单独开启，并在桌面逐条确认。见 [MCP 接入步骤](docs/MCP.md)。

## 构建 Rust 版（`main`）

在 Windows x64 安装 Node.js 24、Rust stable、MSVC C++ 工具和 Windows SDK。在 x64 Native Tools Command Prompt 中，从仓库根目录运行：

```powershell
npm ci --ignore-scripts
npm run build
cargo build --locked --release --manifest-path rust/Cargo.toml
npm test
cargo test --locked --release --manifest-path rust/Cargo.toml
```

本机默认目标的 EXE 在 `rust/target/release/serial-assistant.exe`。正式包的构建条件见 [Rust 发布工作流](https://github.com/shaw2001/serial-assistant/blob/main/.github/workflows/ci.yml)。

## 文档与验证范围

- [版本号规则](docs/VERSIONING.md)：大改动升 X，新功能升 Y，纯修复升 Z。

- [仓库结构与开发入口](https://github.com/shaw2001/serial-assistant/blob/main/docs/README.md) · [更新记录](https://github.com/shaw2001/serial-assistant/blob/main/CHANGELOG.md) · [v1.0.0 发布说明](https://github.com/shaw2001/serial-assistant/blob/v1.0.0/docs/releases/v1.0.0.md) · [后端实测报告](https://github.com/shaw2001/serial-assistant/blob/main/docs/benchmarks/rust-v2.md)
- Windows x64 构建通过；Linux 核心、虚拟串口、模拟 RTT 和前端测试有记录。实体设备覆盖范围与自动化 CI 分开记录，见[验证说明](docs/TESTING.md)。
- 旧版诊断日志和固定 WebView2 Runtime 适配未迁移。第三方许可见 [THIRD_PARTY_NOTICES.md](https://github.com/shaw2001/serial-assistant/blob/main/THIRD_PARTY_NOTICES.md) 和 [RUST-NOTICES.txt](https://github.com/shaw2001/serial-assistant/blob/main/RUST-NOTICES.txt)。
