# SerialAssistant

Windows 多串口调试工具，支持并行串口、J-Link RTT、多关键词日志搜索和 Tab 补全。此分支为 **Go + WebView2 版**；Rust 源码单独保存在 `rust` 分支。

## 下载与版本

| 版本 | 源码分支 | Windows x64 下载 |
| --- | --- | --- |
| **Rust v1.0.0**（当前正式版） | [`rust`](https://github.com/shaw2001/serial-assistant/tree/rust) | [发布页](https://github.com/shaw2001/serial-assistant/releases/tag/v1.0.0) · [便携 ZIP](https://github.com/shaw2001/serial-assistant/releases/download/v1.0.0/SerialAssistant-1.0.0-win-x64.zip) |
| **Go v0.5.4** | [`main`](https://github.com/shaw2001/serial-assistant/tree/main) | [发布页](https://github.com/shaw2001/serial-assistant/releases/tag/v0.5.4) · [单文件 EXE](https://github.com/shaw2001/serial-assistant/releases/download/v0.5.4/SerialAssistant-0.5.4-win-x64.exe) |

Rust 版请完整解压再运行 `SerialAssistant.exe`；不要拿它直接覆盖 Go 版的单文件 EXE。两版都需要 Microsoft Edge WebView2 Runtime。发布页提供 `SHA256SUMS.txt`。

## 主要特性

- **轻量单文件**：内嵌前端资源、OPPO Sans 字体与 WebView2Loader，双击即用，不依赖 Node.js，运行时不联网、无遥测。
- **多串口与会话管理**：最多同时连接 4 个设备独立收发，指令仅发往当前标签页；支持在线修改波特率后「应用并重连」，并可单独关闭任意会话（悬停点 `×` 或按 `Delete`）而不影响其他端口。
- **串口与 J-Link RTT**：支持文本 / HEX 收发、紧凑快捷指令、周期发送及 J-Link RTT 调试。
- **智能 Tab 补全**：在同一个发送框内完成编辑与补全——识别到 RT-Thread MSH 提示符时触发设备端补全并同步回发送框；未识别到兼容 Shell 时自动从当前会话的发送历史与快捷指令中做本地补全，不向设备发送数据。
- **多关键词日志搜索**：支持 空格（AND）和 `|`（OR）组合、英文双引号精确短语以及 HEX 连续字节搜索，可快速跳转或开启「只看匹配」。
- **面向终端的显示与内存控制**：默认 14px `Consolas` 等宽字体，保留空格列对齐（如 RT-Thread `ps` 输出）；日志区采用分页渲染控制长时接收内存占用，禁用 `Ctrl+滚轮` 误缩放，支持按需导出原始字节会话。
- **隐私优先**：默认关闭原始日志落盘、草稿/历史持久化与自动更新，可在设置中按需开启。

## Go 版运行环境

- **系统**：Windows 10 / 11 (x64)
- **运行库**：Microsoft WebView2 Runtime（Windows 11 与多数 Windows 10 已内置；缺失时按程序提示安装微软官方 Evergreen Runtime）
- **驱动**：USB 转串口设备需安装对应的适配器驱动

配置与会话日志存放在 `%APPDATA%\SerialAssistant` 目录下。恢复历史配置后需手动重新连接，清空显示或关闭会话不会删除已落盘的日志文件。

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Enter` | 发送当前内容（中文输入法选词确认不会误触发） |
| `Shift+Enter` | 发送框内换行 |
| `Tab` | 文本模式下触发补全（RT-Thread MSH 走设备补全，其余走本地历史/快捷指令补全；`Esc` 可恢复原输入） |
| `Shift+Tab` | 焦点移至上一控件 |
| `Ctrl+F` | 聚焦日志搜索框（`Enter` / `Shift+Enter` 跳转下一条 / 上一条） |
| `Delete` | 焦点位于会话标签时，关闭当前选中的会话 |

## 日志搜索语法

搜索默认忽略大小写，支持组合条件（单次最多 256 字符、24 个关键词）：

- `uart timeout`：同一行同时包含两个词，顺序不限
- `"read failed"`：匹配包含空格的完整短语；HEX 模式下可用 `"AA BB"` 匹配连续字节
- `uart timeout | "read failed"`：满足任意一组条件即可（搜索字面竖线请用 `"|"`）

> 为保证长时间接收时的流畅度，日志区仅渲染当前页（`Ctrl+A` 仅选中本页）。如需保存超出内存缓存的完整数据，请提前开启「落盘」。

## 构建 Go 版（`main`）

构建环境需要 **Node.js 24** 与 **Go 1.26.12**（首次构建需联网安装依赖并拉取带 SHA256 校验的 OPPO Sans 字体）。

```bash
# 安装依赖、运行前端测试并编译 Windows x64 单文件 EXE（支持 Linux 交叉编译）
npm ci --ignore-scripts
npm test
npm run build:native
```

编译产物位于 `release/` 目录。

### 运行测试

```bash
# Go 核心并发与逻辑测试
(cd native && go test -race ./internal/core)

# Linux 内核 PTY 集成测试（仅 Linux 可用）
python3 scripts/native-pty.py
```

## 目录结构

```text
├── src/renderer/                # 前端界面、分包解码与接收显示模型
├── native/internal/core/        # Go 串口服务、编解码、配置与分段日志导出
├── native/cmd/serial-assistant/ # Win32 串口、WebView2 桌面窗口与文件对话框
└── native/web/                  # 构建时生成并嵌入可执行文件的前端资源
```

> `src/main` 为早期 Node/Electron 原型参考代码，不参与当前版本打包。

## 文档

- [仓库结构与开发入口](docs/README.md)
- [更新记录](CHANGELOG.md)

## 安全与其他说明

* `v0.1.0–v0.1.7` 已停止支持，请使用最新稳定版，安全策略见 [SECURITY.md](SECURITY.md)。
* 可执行文件目前未做代码签名，首次运行可能触发 Windows SmartScreen 提示。
* 日志中的 `TX` 仅表示数据已提交至系统串口驱动，不代表远端设备已收到或应答。
* 第三方组件许可详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
