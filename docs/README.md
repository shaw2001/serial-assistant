# 仓库结构与开发入口

[`main`](https://github.com/shaw2001/serial-assistant/tree/main) 是唯一开发主线（Rust）。[`legacy-go`](https://github.com/shaw2001/serial-assistant/tree/legacy-go) 留作 Go v0.5.4 回退；[`rust`](https://github.com/shaw2001/serial-assistant/tree/rust) 保留为迁移前历史分支，不作为发布入口。

## 目录

| 位置 | 内容 |
| --- | --- |
| [`src/renderer/`](../src/renderer) | WebView2 界面、日志处理、会话和快捷键 |
| [`tests/`](../tests) | 前端与通用逻辑测试 |
| [`native/`](../native) | 保留的 Go 后端对照，不参与 Rust 发布构建 |
| [`rust/src/`](../rust/src) | Rust 后端：`desktop.rs` 管理窗口和 IPC；`lib.rs` 管理会话；`overlapped.rs` 负责 Windows 串口 I/O；`journal.rs` 管理异步落盘；`packet.rs` 处理共享内存数据格式 |
| [`rust/tests/`](../rust/tests) 与 [`rust/bench/`](../rust/bench) | Rust 集成测试和性能复测；`rust/bench/base/` 是 Go 对照组 |
| [`src/main/`](../src/main) | 早期 Node/Electron 原型及旧测试用代码，不是当前桌面宿主 |
| [`scripts/`](../scripts) | 前端构建、打包及验证辅助脚本；使用前确认属于哪条代码线 |
| [`docs/releases/`](releases) | 按版本存放的发布说明；历史文件不等于仍有可用下载 |
| [`docs/benchmarks/`](benchmarks) | Rust 后端和历史 Go/Rust 对照报告 |

## 从哪里找

- [README](../README.md)：下载、运行、配置迁移和本分支的构建命令。
- [本机 MCP 接入](MCP.md) · [版本号规则](VERSIONING.md)
- [CHANGELOG](../CHANGELOG.md)：按版本查改动。
- [验证与实体验收](TESTING.md)：Rust CI、本地验证及实机验收边界。
- 快捷指令模板：[JSON](快捷指令导入模板.json) / [CSV](快捷指令导入模板.csv)。
- 版本入口：[Rust v1.0.0](https://github.com/shaw2001/serial-assistant/releases/tag/v1.0.0) / [Go v0.5.4](https://github.com/shaw2001/serial-assistant/releases/tag/v0.5.4)。历史版本参见 [安全说明](../SECURITY.md)。

## 构建与发布

- `main` 的 push 和 PR 运行前端测试、Rust 测试及 Windows x64 打包，只生成 Actions 构建产物。
- 正式发版须从 `main` 手动运行 **Rust CI and Windows release**，填写与 `package.json`、锁文件和 `rust/Cargo.toml` 一致的新版本，并提供 `docs/releases/v<版本>.md`。要求构建时的提交仍是 `main` HEAD，拒绝覆盖现有标签或 Release。
