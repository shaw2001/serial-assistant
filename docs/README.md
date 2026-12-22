# 仓库结构与开发入口

仓库保留两条代码线：[`main` / Go](https://github.com/shaw2001/serial-assistant/tree/main) 和 [`rust` / Rust](https://github.com/shaw2001/serial-assistant/tree/rust)。GitHub 标注的 [Latest](https://github.com/shaw2001/serial-assistant/releases/latest) 是发布页的标记，不代表默认分支切到了 Rust。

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
- [CHANGELOG](../CHANGELOG.md)：按版本查改动。
- [验证与实体验收](TESTING.md)：包含早期流程与实机检查清单；前端与原生构建命令以本分支 README 为准。
- 快捷指令模板：[JSON](快捷指令导入模板.json) / [CSV](快捷指令导入模板.csv)。
- 版本入口：[Rust v1.0.0](https://github.com/shaw2001/serial-assistant/releases/tag/v1.0.0) / [Go v0.5.4](https://github.com/shaw2001/serial-assistant/releases/tag/v0.5.4)。历史版本参见 [安全说明](../SECURITY.md)。
