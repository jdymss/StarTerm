# StarTerm

跨平台桌面终端客户端，基于 **Electron + xterm.js + Node.js (`ssh2` / 原生 Telnet)** 构建。

## 核心特性

1. **经典桌面体验（全简体中文）**
   - 顶部原生菜单栏（文件 / 编辑 / 连接 / 选项 / 帮助）与经典立体工具栏。
   - **电话簿 / 站点地址簿**：分组管理主机、SSH2 / Telnet 协议、端口、认证方式（密码 / SSH 私钥）、终端类型（`vt200` / `vt100` / `ansi` / `xterm-256color`）、字符编码（`UTF-8` / `BIG5` / `GBK` / `GB18030`）与 Telnet 自动指令，支持双击即连。
   - **双向流式编码引擎**：内置 `iconv-lite` 增量转码与 Telnet `OPT_BINARY` 协议协商，支持 `BIG5` / `GBK` / `UTF-8` 跨分片零乱码，并在顶部工具栏支持即时切换编码。
   - **多会话标签页**：同时管理多个远程会话，实时显示连接状态、当前编码、连接时长与终端行列尺寸。
   - **经典配色引擎**：内置 `NetTerm Ansi`、`AQUARIUM`、`ANSI 复古灰黑`、`现代深邃暗夜`，并支持直接导入原版 `COLOR.INI` 配色文件。
   - **顶部超薄功能键条（F1–F20 / PF1–PF4）**：参考经典 TCP-Pro / NetTerm 布局，单行紧凑置顶于标签栏上方，默认发送标准 VT200 控制序列，并可在弹窗内自定义指令（支持 `\e`、`\r`、`\n`、`^C`）或随时显示/隐藏。
   - **会话日志录制**：一键开启/关闭当前终端输出日志保存。

2. **本地安全保护**
   - 所有站点密码与私钥均使用 `AES-256-GCM` 加密落盘，绝不以明文存储。
   - 支持设置本地主密码（基于 `scrypt` 随机盐派生密钥）与一键锁屏。
   - 渲染进程启用 `contextIsolation: true`、`nodeIntegration: false` 隔离，密码不经过渲染层暴露。

## 本地开发与测试

```bash
# 1. 安装依赖（包含 Electron）
npm install

# 2. 运行核心模块自动化测试
npm test

# 3. 启动 StarTerm 桌面端
npm start
```

## 自动编译与同步 Releases

本仓库已配置 GitHub Actions 工作流（`.github/workflows/release.yml`）：
- 推送版本标签（例如 `git tag v1.0.0 && git push origin v1.0.0`）或在 GitHub Actions 页面手动触发工作流，将自动运行测试并编译生成 **Windows (`.exe`)、Linux (`.AppImage`)、macOS (`.dmg`)** 安装包与 `SHA256SUMS.txt`，自动同步发布到本仓库的 **Releases**。
