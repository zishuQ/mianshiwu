# 面试屋 · mianshiwu

Windows / macOS 桌面悬浮助手，支持本地中英文 OCR 和模型问答。Windows 支持窗口采集保护。macOS 上，使用 ScreenCaptureKit 的共享或录屏软件仍可录到窗口。Linux 暂不支持。

## 下载安装和手机使用

[下载最新版本](https://github.com/zishuQ/mianshiwu/releases/latest) · [查看自动构建](https://github.com/zishuQ/mianshiwu/actions/workflows/release.yml)

| 设备 | 发布文件 | 如何使用 |
| --- | --- | --- |
| Windows x64 | `windows-x64-setup.exe` 或 `windows-x64-portable.exe` | 安装或直接运行。再次启动会唤回隐藏的窗口。 |
| Apple 芯片 Mac | `macos-arm64.dmg` | 在「关于本机」确认芯片为 Apple M 系列，再打开对应 DMG。 |
| Intel Mac | `macos-x64.dmg` | 打开 Intel 版 DMG，将应用拖入「应用程序」。 |
| Android 8.0 及以上 | `android-debug.apk` | 在手机打开 Releases，下载并安装测试 APK。独立练习需配置自己的模型接口；同网配对使用电脑上的模型配置。 |
| iPhone / iPad 或其他手机浏览器 | 电脑端生成的配对地址 | 和电脑连接同一 Wi-Fi，在浏览器打开地址并输入配对码，即可接收电脑的题目和回答。 |

Android 测试包使用单独的应用 ID。不同次云构建的测试签名可能不同，覆盖安装失败时需要先卸载旧测试包，这会清除旧测试包的数据。桌面试用包未配置 Windows 发布者证书或 Apple Developer ID 公证。

## 自动发布

推送到 `main` 会运行测试，并分别生成 Windows、macOS 双架构和 Android 安装包。普通提交的构建产物可在对应 Actions 运行的 **Artifacts** 中下载，保留 7 天。

要公开发布新版，将 `package.json` 和 `package-lock.json` 的版本一并更新后推送到 `main`。也可以推送对应的 `vX.Y.Z` 标签，或从 GitHub Actions 的 **Build and release → Run workflow** 在 `main` 勾选发布。所有平台构建成功后，工作流才会公开 Release，附五个安装文件和 `SHA256SUMS.txt`。

Android 默认发布调试签名 APK。以后启用正式签名时，在仓库 Actions Secrets 配置 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD` 四项，并妥善保留自己的密钥备份。

## 从源码运行

```
git clone https://github.com/zishuQ/mianshiwu.git
cd mianshiwu
npm ci
npm start
```

## 开始一次面试

桌面问答台的「截图解题」会直接向视觉模型发送所选屏幕图像。编程题回答按简短思路、时间复杂度和带注释代码排列，完成后渲染 Markdown 和公式，并收起空的 OCR 区域。可点「上移」「下移」或使用原有翻阅快捷键，每次最多滚动 48 像素。OCR 在首次需要识别文字时加载。

- **问答台**支持输入问题、追问、屏幕 OCR、选段和截图解题。OCR 在本地完成；“截图解题”会把所选屏幕的原图交给配置的视觉模型。支持多显示器、流式回答、中英文输出、固定答案和系统朗读。设置按钮中的“面试、视觉与搜索设置”可单独选择模型与显示器。
- **模拟面试**在问答台模式菜单中选择。可先在资料页填写岗位、经历和简历，返回问答台后留空提问让模型出题，再输入自己的作答继续追问。
- **语音转写**支持选择麦克风，Windows 还支持系统回环。先填写兼容 `/audio/transcriptions` 的语音服务地址、模型和独立 Key，再开始收音。按停顿分段转写，可手动提问或自动回答识别到的疑问句。音频片段将提交给所选服务。也可选择 Deepgram 实时模式并填写独立密钥，查看中间字幕和说话人编号。
- **资料与记录**支持本机管理简历、个人题库和多场面试记录。简历支持文本 PDF、DOCX、TXT 或 Markdown；勾选资料使用选项后，相关内容才会随问题发送。可以检索历史、导出 Markdown 或请求模型复盘。
- **联网搜索**需要用户提供支持 JSON 的 SearXNG 地址。选择“联网搜索”会把问题作为查询发送给该服务，回答下方列出来源。普通面试问答可以直接匹配本地题库。

完整功能、平台差异及验证范围见[功能对照表](FEATURE-COVERAGE.md)。

独立手机版见 [mobile-practice.html](mobile-practice.html)。可将这个单文件放在自己的 HTTPS 静态站点，用支持浏览器跨域访问的问答和转写接口练习。密钥仅保存在该页面内存。

Windows 摄像头可从语音页打开预览及系统摄像头设置；支持的硬件可启用 [Windows 工作室效果的眼神交流](https://learn.microsoft.com/en-us/windows/apps/develop/windows-integration/studio-effects)。

## 同一局域网双端使用

1. 主机进入“双端设备”，开启局域网同步。手机、平板或第二台电脑连上同一可信网络，在浏览器中打开主机显示的配对地址，输入配对码。
2. 主机提问后，已配对设备会看到题目和生成中的答案，可以固定、翻阅本次记录或朗读。关闭同步会断开设备，下次开启需重新配对。
3. 主机可在设备页控制副端翻题、固定、暂停或重新朗读。需要语音输出时，先在副端主动启用朗读。
4. 如需让副端发起操作，请在主机上逐项授权。启用副端输入后，可提交文字、录音或拍摄的题图。录音使用主机配置的转写服务，图片由视觉模型处理。远程截图会将主机所选屏幕提交给视觉模型。局域网页使用 HTTP，配对码仅交给允许查看本次会话的人。
5. 如果地址打不开，确认两端使用同一局域网，并检查主机私有网络防火墙和路由器的访客隔离。配对地址显示为 127.0.0.1 时，只能在主机上访问。

## 热键

macOS 将下表的 Ctrl 换成 ⌘。如果快捷键被占用，窗口会列出失败的组合。鼠标穿透快捷键注册失败时可以直接点击窗口。

| 热键 | 功能 |
|---|---|
| Ctrl+Shift+H | 显示 / 隐藏 |
| Ctrl+Shift+M | 鼠标穿透开关（默认可点击） |
| Ctrl+Shift+P | 保护开关（对比测试用） |
| Ctrl+Shift+O | 截图并识别屏幕文字（本地 OCR，中英文） |
| Ctrl+Shift+I | 将所选屏幕截图发送给视觉模型解题 |
| Ctrl+Shift+L | 把识别结果发给大模型并显示回答 |
| Ctrl+Shift+J / U | 回答区向下 / 向上翻一页（全局快捷键，不失焦） |
| Ctrl+Shift+T | 透明度循环切换（100% → 85% → 70% → 55% → 40%） |
| Ctrl+Shift+Y | 开关设置面板（全局快捷键，不依赖鼠标） |
| Ctrl+Shift+Q | 退出 |

## 大模型问答（OpenAI 兼容接口）

在设置面板中填写 HTTP(S) 接口地址和模型名。Key 可留空。temperature 支持 0 到 2，留空时省略该参数。thinking 按接口支持情况设置。

- 开发模式在项目目录读取 `llm-config.json`，首次启动按 `llm-config.example.json` 生成。安装版使用应用用户数据目录。
- API Key 通过 Electron safeStorage 加密，密文保存在本机用户数据目录的 `credentials` 下。同一接口站点内设置里留空保留旧 Key，换站点时需重新输入，勾选“清除已保存的 Key”可移除。旧配置首次读取时自动迁移，确认可解密后才移除明文。
- L 首次使用时自动识别。O 已开始时，L 等待本轮识别；识别失败后按 O 重试。
- 每次最多发送 8,000 个 Unicode 字符。界面显示本次发送及输入总字符数。关闭鼠标穿透后，可在识别区划选文字并点击“发送选段”。
- 本机测试可运行 `node mock-llm-server.js`，在设置中选用 `http://127.0.0.1:8765/v1`、任意模型名和空 Key。

## 屏幕文字识别

- 引擎：tesseract.js 7（本地离线，chi_sim + eng）
- 语言包：`tessdata/`（运行 `npm ci` 时从锁定版本的 `@tesseract.js-data` 依赖复制，OCR 运行时可离线使用）
- 流程：`desktopCapturer` 截取主屏 → 本地 OCR → 结果写入悬浮窗面板
- 识别质量验证：`node ocr-test.js <图片路径>`

## 验证隐身

在实际使用的会议软件中打开共享预览，或录制一段视频回看。Windows 可用 Ctrl+Shift+P 切换保护对照画面。macOS 的 ScreenCaptureKit 可捕获已开启保护的窗口。[Electron 平台说明](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable-macos-windows)

## 测试和打包

安装依赖后运行 `npm test`。测试涵盖识别与问答的时序、失败恢复、真实中英文样图、选段与截断、配置校验及旧 Key 迁移。建议使用 Node.js 24 或更新版本。

**Windows（在本机直接打）**

```
npm run dist:win
```

国内网络建议先设置镜像，避免 Electron 运行时下载卡死：

```
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
npx electron-builder --win --config.electronDist=node_modules/electron/dist
```

（`electronDist` 直接复用本地已安装的 Electron，跳过运行时下载——本次构建实测最稳的方式。）

产物在 `dist/`：NSIS 安装器（`Invisible Overlay Setup 0.2.0.exe`）和便携版 exe。

**macOS（必须在 Mac 上或 CI 里打，Windows 无法交叉构建）**

```
npm run dist:mac
```

产物为 `dist/*.dmg`。未签名/未公证的 app 在别的 Mac 上会被 Gatekeeper 拦截（首次需右键→打开）；正式分发需要 Apple 开发者账号做 Developer ID 签名 + 公证。CI 可用 GitHub Actions 的 `windows-latest` / `macos-latest` 两个 job 分别执行两条命令。

**注意**

- 安装后配置文件位置：Windows `%APPDATA%\Invisible Overlay\llm-config.json`，macOS `~/Library/Application Support/Invisible Overlay/llm-config.json`，首次启动自动生成模板
- 打包不会包含开发用的 `llm-config.json`，你的 API key 不会被一起发出去
- 换图标：准备 `icon.ico`（Windows）/ `icon.icns`（macOS）并在 build 配置中指定
- Windows 未做代码签名时，用户安装会看到"未知发布者"的 SmartScreen 提示

## 已知限制

- 窗口支持拖拽边框调整大小（最小 360×260）；识别/回答两块面板之间有可拖动分隔条
- 鼠标穿透默认关闭。开启后再按 Ctrl+Shift+M 即可操作窗口。

- `WDA_EXCLUDEFROMCAPTURE` 需 Win10 2004+；更老系统退化为黑块
- 防软件采集；摄像头拍屏 / 采集卡无效
- `skipTaskbar` 只隐藏任务栏，Alt+Tab 列表仍可见（彻底隐藏需 WS_EX_TOOLWINDOW 原生补丁）
- 打包发布请用 electron-builder，并配置代码签名证书
