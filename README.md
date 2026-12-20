# StarTerm

跨平台桌面终端客户端（致敬经典 NetTerm 5.4），基于 **Electron + xterm.js + Node.js (`ssh2` / 原生 Telnet)** 构建。

## 核心特性

1. **经典桌面体验（全简体中文）**
   - 顶部原生菜单栏（文件 / 编辑 / 连接 / 选项 / 帮助）与经典立体工具栏。
   - **电话簿 / 站点地址簿**：分组管理主机、SSH2 / Telnet 协议、端口、认证方式（密码 / SSH 私钥）、终端类型（`xterm-256color` / `vt100` / `ansi`）与 Telnet 自动指令，支持双击即连。
   - **多会话标签页**：同时管理多个远程会话，实时显示连接状态、连接时长与终端行列尺寸。
   - **经典配色引擎**：内置 `NetTerm Ansi`、`AQUARIUM`、`ANSI 复古灰黑`、`现代深邃暗夜`，并支持直接导入原版 `COLOR.INI` 配色文件。
   - **F1–F12 功能键快捷栏**：底部 12 个可点击、可自定义指令的快捷按钮（支持 `\r`、`\n`、`^C` 控制符）。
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
