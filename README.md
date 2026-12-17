> **安全更新：请使用[最新稳定版](https://github.com/shaw2001/serial-assistant/releases/latest)。v0.1.0–v0.1.7 已停止支持。**
> 默认关闭原始记录、草稿/历史落盘和自动更新；可在配置中明确开启。详见 [安全政策](SECURITY.md)。

# 串口助手--完全Ai编写-GPT%Kimi

本地多串口调试工具，支持串口、J-Link RTT、多关键词日志搜索、快捷指令和终端直通。

## 下载与使用

从 [GitHub Releases](https://github.com/shaw2001/serial-assistant/releases/latest) 下载 Windows x64 单文件 EXE 双击运行，或下载带有更新记录和快捷指令模板的 ZIP 解压使用。选择串口与波特率后连接。最多四个设备独立收发，指令只发送到当前标签。

已连接时修改波特率后，点击“应用并重连”；周期发送会停止，日志和其他设备保留。USB 串口需要其适配器驱动。

关闭指定会话：把鼠标移到它的标签上点 ×，或在键盘焦点位于该标签时按 Delete。关闭后台会话不切换当前端口；关闭当前会话会优先选右侧，没有右侧再选左侧。已落盘文件不会被删除。

## 发送快捷键与 Tab 补全

同一个发送框即可编辑、补全和发送，不需要打开独立终端。**Enter 发送、Shift+Enter 换行**；中文输入法确认不会触发发送。普通发送成功后清空已提交的草稿，失败或发送期间又编辑的文本保留。

- **未识别到兼容 Shell**：文本模式下，Tab 从当前会话的发送历史和快捷指令补全光标所在词。多个候选先补共同前缀，再按 Tab 可切换；Esc 可恢复开始补全时的内容。不发设备。
- **已识别 RT-Thread MSH 空提示符**：在原发送框内输入命令前缀，按 Tab 发送前缀和 `0x09`，不发送换行。收到可确认的设备回显后在原框显示补全，候选仍可在接收区看；按 Enter 只发设备尚未收到的后缀及所选行尾。回显无法确认时不自动执行或重发，按界面提示在设备端清空输入。设备需支持 Shell 补全。
- 未识别到 Shell 且没有本地候选，或使用 HEX 模式时，Tab 留在输入框，不写数据；**Shift+Tab** 仍可把焦点移到上一控件。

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
