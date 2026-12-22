# 验证与实体验收

## 自动验证（Rust 主线）

- 本地按 [README](../README.md) 执行 `npm test` 和 Rust 的 `cargo test --locked`。
- [GitHub Actions](https://github.com/shaw2001/serial-assistant/actions) 在 Windows x64 跑前端与 Rust 测试，并生成便携 ZIP。普通提交和 PR 不发正式版。
- Linux 虚拟串口和 Go/Rust 性能对照见 [性能报告](benchmarks/README.md)。虚拟串口测试不是物理 USB、J-Link 或整机性能验证。

## 实体设备

维护者已确认 Rust 切主线前验收通过；具体设备、项目和测量数据未写入这份文档，不将其视为对所有驱动或探针的覆盖。

后续回归建议记录系统、WebView2 版本、串口适配器和探针型号。检查窗口启动、串口收发和拔插重连、RTT、Tab 补全、长时收日志和完整导出；需要时分别记录实际导出与界面是否丢数据。

旧 Go 流程见 [legacy-go 的验证文档](https://github.com/shaw2001/serial-assistant/blob/legacy-go/docs/TESTING.md)。
