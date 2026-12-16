# weichat_plus

轻量级、可控的本地微信聊天归档与自动化工作台（纯 Node.js 24 内置模块 + 可选 Electron 外壳，零原生编译依赖）。

## 核心特性

- **只读连接本地微信 4.x / 3.x 数据库**：内置纯 Node.js `node:crypto` + `node:sqlite` SQLCipher 4/3 解密器（[backend/wechat-db.mjs](backend/wechat-db.mjs)），支持多片 `message_0..N.db` 合并查询、WCDB ZSTD 解压、`hardlink.db` 图片/视频精准定位，以及 `.dat`（XOR + V1/V2 AES-128-ECB）图片解密。绝不修改原数据库。
- **本地消息修改、补录与导出**：所有编辑、补录、翻转方向、修复发送人、撤销还原均写入本地叠加层 `data/edits-overlay.json`（[backend/edits-manager.mjs](backend/edits-manager.mjs)），支持 Markdown / JSON 导出。
- **合规多通道发送**：支持一键切换 **`Windows UIA 桌面发送`**（按 `AutomationId` 定位并执行发送前目标会话标题强校验，零进程注入）与 **`仅本地归档模式`**（[backend/send-channel.mjs](backend/send-channel.mjs)、[backend/wechat-uia-sender.ps1](backend/wechat-uia-sender.ps1)）。
- **AI、定时任务与 MCP 接口**：提供 OpenAPI 3.0（`/openapi.json`、`/docs`）、标准 SSE 事件流、定时发送队列、AI 助手接口及 JSON-RPC 2.0 MCP 服务（`POST /mcp`）。
- **精简界面策略**：屏蔽登录墙、会员广告、演示视频、红包/转账、朋友圈、视频号与直播、内容搜索、更新日志与公告，直达核心使用功能。

## 快速开始

> 运行环境要求：**Node.js >= 24.15**（需要内置 `node:sqlite` 与 `zlib.zstdDecompressSync`）。

1. 参考 `env.example` 设置本地环境变量（或在 `data/xwechat-config.json` 中配置本地路径与密钥，**切勿将密钥提交至 Git**）。
2. 启动后端与 Web 界面：
   ```bash
   node backend/server.mjs --port 10395
   ```
   打开浏览器访问 `http://127.0.0.1:10395/`（内置轻量 UI 亦可在 `/lite` 访问，接口文档在 `/docs`）。
3. 运行测试：
   ```bash
   npm run test:backend
   # 服务启动后可运行实时 E2E 回归（仅使用 filehelper 无害测试）：
   npm run test:e2e
   ```

更多架构细节与后续接手指南请查看 [HANDOVER.md](HANDOVER.md)。
