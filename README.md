# StarTerm

跨平台桌面终端客户端，基于 **Electron + xterm.js + Node.js (`ssh2` / 原生 Telnet)** 构建。

> 最新版本：**`v1.1.4`** · 下载地址：[GitHub Releases](https://github.com/jdymss/StarTerm/releases/latest)

## 核心特性

### 1. 终端连接与桌面体验
- **全简体中文原生桌面界面**：顶部原生菜单栏（文件 / 编辑 / 连接 / 选项 / 帮助）、经典工具栏、多会话标签页与底部状态栏（协议 / 编码 / 行列与光标位置 / 日志 / 连接计时）。
- **启动默认最大化全屏 & 安全多开**：
  - 打开软件自动最大化铺满桌面，保留任务栏与窗口控制按钮。
  - 基于单实例锁 + `second-instance` 机制，**再次双击软件图标或桌面快捷方式**即可新开独立 StarTerm 窗口；也支持菜单 `文件 -> 新建 StarTerm 窗口`（`Ctrl+Shift+N`）。
  - 各窗口会话严格隔离，关闭单个窗口不影响其余窗口，并安全共享同一套本地加密电话簿。
- **电话簿与自动登录**：
  - 分组管理 SSH2 / Telnet 主机、端口、认证方式（密码 / SSH 私钥）、终端仿真类型（`vt200` / `vt100` / `ansi` / `xterm-256color`）、字符编码与自动执行指令，支持保存并连接与双击即连。
  - 内置 **Telnet 自动登录状态机**，自动识别 `login:` / `Password:` 提示符填入凭据并执行登录后命令（如 `ctbsmenu`）。
  - 所有密码输入框（电话簿、快速连接、主密码与解锁框）均支持 `👁` / `🙈` 明文显示切换。
- **双向流式编码与制表符对齐**：
  - 内置 `iconv-lite` 增量转码与 Telnet `OPT_BINARY` 协商，支持 `UTF-8` / `BIG5` / `GBK` / `GB18030` / `ISO-8859-1` 跨分片零乱码；顶部工具栏切换编码可对当前屏幕历史（256KB）即时重解码。
  - **智能框线兼容**：保留 `U+2500–U+257F` 单列宽度给 VT100/VT200 `ESC(0` 图形框线（避免弹窗框线溢出折行），同时将 BIG5/GBK 解码出的双字节制表符自动展开为 2 个连续单列线条字符，确保主菜单与弹窗同时精准对齐；工具栏提供 `框线:` 切换开关。
  - 支持 `80×24` / `80×25` 自动铺满窗口与自由行列模式，内置 `NetTerm Ansi (经典黑底)`、`TCP-Pro 青底绿字 (ERP)` 等多套配色及 `COLOR.INI` 导入。
- **顶部超薄功能键条（F1–F20 / PF1–PF4）**：内置标准 VT200 与常用 `F1–F4=\eOP..\eOS` 预设，支持自定义备注、宏语法展开与单键发送。

### 2. 本地与网络打印机支持
- **主机透传打印拦截**：支持 7-bit `ESC[5i ... ESC[4i` 与 8-bit `\x9b5i ... \x9b4i`（避开 BIG5 双字节汉字内部字节误判）。
- **三种输出目标**：
  1. **导出到文件**：原样字节 / UTF-8 BOM（Excel 推荐）/ BIG5 / GBK，支持指定文件名（如 `D:\ERP.xls`）或临时文件 `~PN????.TMP`，以及弹窗提示或自动启动外部程序。
  2. **本地 / 共享系统打印机**：自动枚举本机及 Windows 共享网络打印机，支持 **文本排版打印**（等宽字体、自动横纵向、静默直打或系统打印框）与 **RAW 原始字节直通**（Windows `winspool.drv` / Linux・macOS `lp -o raw`）。
  3. **网络打印机直连（无需提前安装驱动）**：支持 **RAW Socket（JetDirect，默认端口 9100）** 与 **LPR / LPD（RFC 1179，默认端口 515，支持队列名）**，支持编码转码与自动附加 `\f` 换页符。
- **双触发入口 + 测试页**：除主机透传自动打印外，支持工具栏 `印屏`（`Ctrl+P`）手动打印当前屏幕或选中区域；打印设置弹窗内置 **“发送测试页”**。

### 3. 实时 Debug 调试与排查
- 工具栏 **“🐞 调试”**（`Ctrl+Shift+D`）可展开实时日志面板，记录前端异常、Promise 拒绝、IPC 连接请求、TCP/SSH 错误码、Telnet 自动登录与打印任务状态。
- 主进程自动在 `starterm-data/logs/debug-YYYY-MM-DD.log` 落盘诊断日志，**所有密码、私钥、令牌自动脱敏为 `***`**。
- 支持一键复制全部日志、打开日志目录、以及 `F12` 开关 Chromium 开发者工具（DevTools）。

### 4. 本地安全保护
- 站点密码与 SSH 私钥使用 **`AES-256-GCM`** 加密存储，绝不以明文落盘。
- 支持设置主密码（基于 **`scrypt`** 随机盐派生密钥）与一键锁屏。
- 渲染进程启用 `contextIsolation: true`、`nodeIntegration: false` 隔离，连接时由主进程直接解密凭据。

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl+Shift+N` | 新建独立 StarTerm 窗口（多开） |
| `Ctrl+N` | 快速连接 |
| `Ctrl+D` | 打开电话簿 |
| `Ctrl+P` | 打印当前屏幕 / 选中内容 |
| `Ctrl+R` | 重新连接当前会话（断线后直接按 `Enter` 也可重连） |
| `Ctrl+W` | 断开当前连接 |
| `Ctrl+L` | 开启 / 停止会话日志录制 |
| `Ctrl+K` | 清除当前屏幕 |
| `Ctrl+Shift+C` / `Alt+X` | 复制选中文本 |
| `Ctrl+Shift+V` / `Alt+V` | 粘贴到终端 |
| `Ctrl+Shift+D` | 显示 / 隐藏调试日志面板 (Debug) |
| `F12` | 打开 / 关闭开发者工具 (DevTools) |
| `Ctrl+Alt+L` | 立即锁定客户端 |

## 本地开发与测试

```bash
# 1. 安装依赖（包含 Electron）
npm install

# 2. 运行核心模块自动化测试
npm test

# 3. 启动 StarTerm 桌面端
npm start

# 4. 本地打包（按需）
npm run dist:win
npm run dist:linux
npm run dist:mac
```

## 自动编译与同步 Releases

本仓库已配置 GitHub Actions 工作流（`.github/workflows/release.yml` 与 `.github/workflows/ci.yml`）：
- 推送版本标签（例如 `git tag v1.1.2 && git push origin v1.1.2`）或在 Actions 页面手动触发工作流，将自动运行全部单元测试并编译生成 **Windows（安装版 `setup.exe` 与便携版 `portable.exe`）、Linux（`.AppImage`）、macOS（`.dmg`）** 安装包及 `SHA256SUMS.txt`，自动同步发布到本仓库 **Releases**。

## 近期更新日志

- **`v1.1.2`**：精准区分 VT100 `ESC(0` 单列框线与 BIG5/GBK 双字节制表符（`expandCjkBoxDrawing`），解决工厂编号弹窗折行并同时保持主菜单对齐。
- **`v1.1.1`**：移除 Windows 控制面板卸载页中自动生成的 `支援連結` / `說明連結` / `更新資訊` 链接。
- **`v1.1.0`**：启动自动全屏最大化；修复 Windows 控制面板「名稱」去掉版本号后缀并显示發行者 `StarTerm`；工具栏新增 `框线:` 切换。
- **`v1.0.9`**：移除文件描述与著作权字段；为所有密码框添加显示/隐藏切换按钮。
- **`v1.0.8`**：开启 `xterm.js` `allowProposedApi: true` 并增加防御性捕获，修复连接中断问题。
- **`v1.0.7`**：新增软件安全多开与多窗口会话隔离、本地/共享与网络打印机直连（RAW 9100 / LPR 515）、手动印屏与实时 Debug 调试面板。
