> **安全更新：请使用[最新稳定版](https://github.com/shaw2001/serial-assistant/releases/latest)。v0.1.0–v0.1.7 已停止支持。**
> 默认关闭原始记录、草稿/历史落盘和自动更新；可在配置中明确开启。详见 [安全政策](SECURITY.md)。

# 串口助手--完全Ai编写-GPT%Kimi

本地多串口调试工具，支持串口、J-Link RTT、多关键词日志搜索、快捷指令和终端直通。

## 下载与使用

从 [GitHub Releases](https://github.com/shaw2001/serial-assistant/releases/latest) 下载 Windows x64 单文件 EXE 双击运行，或下载带有更新记录和快捷指令模板的 ZIP 解压使用。选择串口与波特率后连接。最多四个设备独立收发，指令只发送到当前标签。

已连接时修改波特率后，点击“应用并重连”；周期发送会停止，日志和其他设备保留。USB 串口需要其适配器驱动。

## 发送快捷键与本地补全

普通发送成功提交驱动后清空发送框，并在本次运行中保留发送历史；失败时保留原文。发送期间编辑的新内容和点击快捷指令时的草稿不会被清除。

发送框中 **Enter 发送、Shift+Enter 换行**，兼容 Ctrl+Enter。中文输入法确认不会触发发送，发送过程中或按住按键不会重复提交。

在文本模式输入前缀后按 **Tab**，先匹配本会话的发送历史，再匹配快捷指令。只补光标处的当前词，区分大小写，不自动带入其他参数，不改变编码或结尾符。例如输入 `he` 按 Tab 可补成已发送过的 `help`。**补全不写串口或 RTT**，不会给设备发送 `0x09`，也不会查询远端 Shell；确认内容后按 Enter 才发送完整命令。

若有 `pm_dump` 和 `pm_test`，输入 `pm` 按 Tab 先补到 `pm_` 并提示候选，再按 Tab 循环选择；Esc 还原到开始补全前的输入。Shift+Tab 可离开发送框。HEX、多行、选区、无匹配及空输入保留 Tab 导航。仅匹配 1024 字符以内、不含控制符的单行文本指令。

**终端直通（可写连接，需设备 Shell 支持）**：先切到文本，再点“终端”。输入立即按所选编码发送；例如键入 `he` 再按 Tab，线上依次是 `68 65 09`。Tab 只发 `0x09`，回显和候选看接收区，不解析提示符、不回填本地草稿。Enter 只发所选行尾（无结尾时发 CR），退格发 `0x08`。仅支持无控制字符的单行粘贴。Esc、切换会话或断开连接都会退出并丢弃尚未提交的键，不能撤回已发送的内容，设备端可能保留半行。请先确认设备状态再发送下一条。终端输入不进草稿和历史，但仍可能出现在 TX 日志与录制中，请勿输入密码。

## 日志搜索

Ctrl+F 聚焦搜索框，默认忽略大小写，按缓存内可见方向的日志行计数。Enter / Shift+Enter 定位下一条 / 上一条，也可以打开“只看匹配”。

- `uart timeout`：同一行同时含两个词，顺序不限。
- `"read failed"`：英文双引号内保留连续短语，包括空格。HEX 中搜索连续字节可用 `"AA BB"`。
- `uart timeout | "read failed"`：满足任意一组即可。搜索字面竖线请用 `"|"`。

最多 256 个字符、24 个关键词。为限制密集日志的渲染开销，每行文本和 HEX 预览各最多装饰 24 处，行数统计和过滤不受影响。

## 接收显示

默认 14px 等宽文本，保留 RT-Thread `ps` 等输出中的空格和列对齐。默认关闭屏幕自动折行和时间/方向列，按设备 CR/LF/CRLF 分行。顶部可以切换接收换行规则、字号、自动折行和时间/方向。接收换行设置只影响显示，与发送的“追加 CRLF”独立；原始会话保存收到的实际字节。

接收区占据窗口剩余空间，发送区和底栏保持紧凑。为控制长时间接收时的内存占用，日志区只渲染当前页，Ctrl+A 只选择本页。搜索覆盖显示缓存，长时间会话若要保留超出内存的原始数据，请提前启用「落盘」；未启用仍能导出尚未裁剪的记录。清空显示不删除会话文件。

窗口禁用 Ctrl+滚轮和浏览器缩放快捷键。普通滚轮仍可浏览日志；如需放大文字，请调整日志字号或 Windows 显示缩放。

长时接收或遇到内存不足时，见[内存预算与 OOM 排查](docs/MEMORY.md)。

## 运行环境

Windows 10 / 11 x64，Microsoft WebView2 Runtime。Windows 11 和多数 Windows 10 已有所需运行库；旧版或精简系统缺少时按程序提示从微软官方下载 Evergreen Runtime。EXE 内嵌 HTML、CSS、JavaScript、OPPO Sans 和 WebView2Loader，不捆绑浏览器，不安装应用，不需 Node.js。运行时串口操作及界面不联网。

配置和原始会话存入 `%APPDATA%\SerialAssistant`，恢复已有兼容配置后需手动连接。UI 继续使用 OPPO Sans，串口数据使用 Consolas 等宽字体。

## 从源码构建

构建机需 Node.js 24、Go 1.26.12；首轮安装依赖和下载官方 OPPO Sans 需联网。字体下载有固定 SHA256 校验。

```shell
npm ci --ignore-scripts
npm test
npm run build:native
```

生成 `release/SerialAssistant-<版本号>-win-x64.exe`，可在 Linux 交叉编译；实际 Windows 启动验证由 GitHub Actions 执行。构建脚本生成版本资源、DPI 清单，将界面和字体嵌入单文件。

```shell
cd native
go test -race ./internal/core
cd ..
python3 scripts/native-pty.py
```

最后一条仅在 Linux 上运行，验证两个真实内核 PTY 的二进制和分包中文、独立收发、原始导出、十次重连、周期发送及单设备拔出。

## 结构

- `src/renderer`：共用界面、分包解码和接收显示模型。
- `native/internal/core`：新 Go 串口服务、编码、配置、分段日志、导出。
- `native/cmd/serial-assistant`：Win32 串口、WebView2 桌面窗口、文件对话框。
- `native/web`：构建时生成并嵌入界面资源。
- `src/main`、原有后端测试：v0.1.0 Node/Electron 行为参考；不进入 Windows 成品。

发布时递增 `package.json` 和锁文件中的版本，添加 `docs/releases/v<版本号>.md`。提交版本变更的 PR 只构建和验证，不发布。合并至 main 后，工作流通过前端测试、Go 并发测试、内核串口集成、安全扫描和 Windows 桌面启动检查后，创建新 Release（EXE、ZIP、SHA256SUMS.txt），不修改历史版本。

软件未使用签名证书。自动化检查不代替真实 USB 设备、长期满速、睡眠恢复与多种 DPI 的验收。TX 表示数据已提交驱动，不代表设备应答。第三方许可见 `THIRD_PARTY_NOTICES.md`。
