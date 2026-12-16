# 项目交接文档（HANDOVER）

> **交接日期**：2026-12-16  
> **项目路径**：`D:\Antigravity\weichat_plus`  
> **GitHub 仓库**：`https://github.com/zhujianfanyou-gif/weichat_plus`

---

## 1. 工作总结

本项目旨在构建一个**轻量级、可控、零原生编译依赖**的本地微信聊天记录工作台，已完成从架构重构、真实微信 4.x 数据库接入到全量浏览器 QA 回归的完整闭环：

1. **核心后端与存储层（Node.js 24 纯内置模块）**
   - `backend/wechat-db.mjs`：实现 SQLCipher 4（PBKDF2-SHA512 / 256000 次迭代 / AES-256-CBC / HMAC-SHA512）与 SQLCipher 3（PBKDF2-SHA1 / 64000 次迭代）及明文 SQLite 的自动识别、只读解密缓存（按 `size:mtimeMs` 复用缓存，原库零改动）。
   - `backend/xwechat-provider.mjs`：接入微信 4.x `db_storage`（`session.db`、`contact.db`、`message_0..N.db`、`hardlink.db`），支持：
     - 多分片消息库合并倒序查询、64 位 `server_id` 字符串防溢出；
     - 微信 4.x WCDB ZSTD 压缩消息自动解压（`zlib.zstdDecompressSync`）；
     - 群聊 `wxid_xxx:\n` 前缀清理、引用消息（`(57 << 32) | 49` + `<refermsg>`）解析、表情包 XML `cdnurl` 代理；
     - 基于 `hardlink.db`（`image_hardlink_info_v4` / `video_hardlink_info_v4` / `dir2id`）的精准图片/视频定位，以及 `.dat` 图片（XOR 与 V1/V2 AES-128-ECB PKCS#7）解密；
     - 过滤内部占位会话（`brandsessionholder`、`brandservicesessionholder`、`@placeholder_foldgroup`）。
   - `backend/edits-manager.mjs`：管理本地叠加层消息修改、补录、翻转方向、修复发送人、单条/整会话还原及修改记录查询（`data/edits-overlay.json`）。
   - `backend/send-channel.mjs` + `backend/wechat-sender.mjs` + `backend/wechat-uia-sender.ps1`：合规多通道发送控制器，支持在 **Windows UIA 精确桌面发送**（按 `AutomationId` 定位并执行发送前目标会话标题强校验，零进程注入）与 **仅本地归档模式** 间一键切换。
   - `backend/compat-routes.mjs`：补齐全部 SSE 事件流（`text/event-stream`）与前端所需的 REST 兼容接口，消除 404 与控制台 `EventSource` 报错，并注入顶部模式切换胶囊与首次引导弹窗自动隐藏脚本。
   - `backend/server.mjs`：统一 HTTP/SSE/MCP 服务端，支持托管本地外部 Nuxt 前端（通过 `WUUUD_UI_DIR`）或内置轻量前端（`ui/`），通过 `/api/system/client-features` 与路由守卫屏蔽登录、会员广告、演示视频、红包、朋友圈、视频号、内容搜索、更新日志与公告。
2. **Electron 外壳（可选）**
   - `electron/main.cjs`、`electron/preload.cjs`、`electron/app-windows.cjs`：提供多窗口隔离、`window.wechatDesktop` 桥接、单实例锁与本地后端进程守护。
3. **测试与 QA 回归**
   - `tests/backend.test.mjs`：单元测试（含多窗口注册表、SQLCipher 4 加密解密闭环、MCP、编辑与发送模式），**2/2 通过**。
   - `tests/e2e-cases.md` + `tests/full-e2e.test.mjs`：12 组 E2E 用例与自动化回归（所有写操作严格限定在 `filehelper` 无害对象），**5/5 通过**。
   - 浏览器全量巡检（`/chat/filehelper`、`/automation`、`/contacts`、`/ai`、`/edits`）：**0 控制台报错、0 HTTP 4xx/5xx 接口报错、无红条报错横幅**。

---

## 2. 目录结构

```text
D:\Antigravity\weichat_plus
├── backend/
│   ├── server.mjs               # 主 HTTP / SSE / MCP 服务入口
│   ├── xwechat-provider.mjs     # 微信 4.x 多片 DB、hardlink 与 .dat 图片/视频读取器
│   ├── wechat-db.mjs            # 纯 Node.js SQLCipher 3/4 只读解密引擎
│   ├── edits-manager.mjs        # 本地叠加层消息修改与补录管理
│   ├── send-channel.mjs         # uia / local 发送通道切换与分发器
│   ├── compat-routes.mjs        # SSE 事件流、REST 兼容路由与前端胶囊注入脚本
│   ├── wechat-sender.mjs        # Windows UIA 发送串行调用封装
│   ├── wechat-uia-sender.ps1    # Windows UIAutomation 精确校验发送脚本
│   └── store.mjs                # 轻量演示/导入归档存储
├── electron/
│   ├── main.cjs                 # Electron 主进程
│   ├── preload.cjs              # window.wechatDesktop 预加载桥接
│   └── app-windows.cjs          # 多窗口注册表
├── ui/                          # 零构建内置轻量前端工作台（/lite 或默认回退）
├── tests/
│   ├── backend.test.mjs         # 单元与 SQLCipher 集成测试
│   ├── full-e2e.test.mjs        # 在线接口回归测试
│   └── e2e-cases.md             # 12 组全功能测试用例清单
├── env.example                  # 环境变量配置模板（不含任何真实密钥）
├── README.md                    # 项目说明
└── HANDOVER.md                  # 本交接文档
```

---

## 3. 安全与密钥管理说明（重要）

- 本仓库在推送前已**彻底移除所有个人数据库密钥、图片 XOR/AES 密钥、真实微信号、个人磁盘路径及 `data/` 运行时缓存**。
- 本地运行时请通过以下两种方式之一注入配置（均被 `.gitignore` 忽略，不会入库）：
  1. **环境变量**：设置 `WECHAT_ACCOUNT`、`WECHAT_ACCOUNT_ROOT`、`WECHAT_DB_STORAGE_DIR`、`WECHAT_DB_KEY_HEX`、`WECHAT_IMG_XOR_KEY`、`WECHAT_IMG_AES_KEY`、`WUUUD_UI_DIR`（参见 `env.example`）。
  2. **本地配置文件**：在项目根目录创建 `data/xwechat-config.json`：
     ```json
     {
       "account": "<你的账号目录名>",
       "accountRoot": "<你的 xwechat_files 账号根目录>",
       "dbStorageDir": "<你的 db_storage 路径>",
       "dbKeyHex": "<你的 64 位十六进制 SQLCipher 密钥>",
       "imgXorKey": 0,
       "imgAesKey": "<你的 16 字节图片 AES 密钥>"
     }
     ```

---

## 4. 已知待优化项（供后续迭代）

1. **`wxgf` 压缩图片转码**：微信 4.x 部分压缩原图解密 `.dat` 后为腾讯私有 `wxgf`（HEVC 封装）格式；当前已支持普通 JPEG/PNG/GIF/WEBP 直接渲染，后续可接入本地 `ffmpeg` 或 WASM 解码器将 `wxgf` 自动转码为 JPEG。
2. **窄屏悬浮胶囊位置**：`#wuuud-send-mode-pill` 当前固定在 `top: 10px; right: 190px`，在窄屏 `/contacts` 页可能遮挡右上角“标签管理”按钮，后续可调整为仅在 `/chat` 页展示或移至左侧栏底部。
3. **`/chat/filehelper` 标题展示**：直达 `/chat/filehelper` 时可在会话列表与头部统一映射显示为“文件传输助手”。
4. **外部合规网关扩展**：如需脱离桌面 UIA 发送，可在 `backend/send-channel.mjs` 中扩展第三种通道（如企业微信 Bot / 自定义 HTTP Webhook 网关）。
