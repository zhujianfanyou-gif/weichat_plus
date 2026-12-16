# weichat_plus 工程交接与架构技术手册 (HANDOVER.md)

项目名称：weichat_plus（兼容 WeChatDataAnalysisDesktop / wuuud-app 桌面与 Web API 协议）

本地开发路径：D:\Antigravity\weichat_plus

代码仓库：[https://github.com/zhujianfanyou-gif/weichat_plus](https://github.com/zhujianfanyou-gif/weichat_plus)

目标运行时：Node.js >= 24.15.0（零第三方运行时依赖，纯内置模块；可选 Electron 桌面外壳）

文档用途：面向新接手工程师与后续 AI Coding Agent 的全景架构、数据协议、踩坑记录与运维交接基准

## 1. 项目概览与合规设计边界

weichat_plus 是一个零原生编译依赖的本地微信 4.x（xwechat）聊天记录解析、归档、检索与合规多通道发送工作台。后端完全基于 Node.js 24 内置模块（node:http、node:crypto、node:sqlite、node:zlib、node:fs）构建，支持纯 Web 模式独立运行、挂载外部 Nuxt 3 SPA 前端壳，或作为本地守护进程嵌入 Electron 多窗口桌面容器。

### 1.1 不可逾越的合规与安全红线

任何后续迭代、PR 或自动化脚本都必须严格遵守以下四项设计边界：

原始数据库严格只读（Zero-Mutation on Source DB）：

所有读取自微信 db_storage 目录的 SQLite / SQLCipher 数据库文件（session.db、contact.db、message_*.db、hardlink.db）均以只读方式访问。

解密后的明文副本落盘至隔离的缓存目录 data/decrypted/*.sqlite 并以 { readOnly: true } 打开；所有消息增补、方向翻转与内容修订仅写入本地叠加层 data/edits-overlay.json，严禁对微信原始数据库执行任何 INSERT、UPDATE、DELETE 或 VACUUM。

零进程注入与零内存 Hook（No Process Injection / No Memory Patching）：

系统不加载任何 DLL 注入器、不使用 Frida/Detours/远程线程注入，也不绕过客户端本地鉴权。

桌面端自动化发送（uia 模式）完全通过 Windows 官方无障碍接口（System.Windows.Automation / UIAutomation）模拟用户点击与键盘输入，并在发送前执行目标会话标签双重核验。

严禁真实密钥与个人敏感数据入库（Zero Secrets in Repository）：

.gitignore 必须持续屏蔽 data/（含 xwechat-config.json、decrypted/、edits-overlay.json、send-mode.json）、*.db、*.sqlite、.env 及任何日志转储。

仓库中的示例、文档与测试用例仅允许使用脱敏占位符（如 0000000000000000000000000000000000000000000000000000000000000000、wxid_demo_001）或系统内置测试账号 filehelper。

最小化自动化副作用（Safe E2E Testing）：

所有涉及真实桌面客户端发送的端到端测试（tests/full-e2e.test.mjs），发送目标必须锁定为 filehelper（文件传输助手），严禁向真实个人联系人或群聊触发自动化发送。

## 2. 系统架构图与核心数据流
### 2.1 整体架构图
`mermaid
flowchart TB
    subgraph Clients["客户端层 (UI / MCP / 外部调用方)"]
        WebUI["内置零构建前端 (ui/)"]
        NuxtUI["外部 Nuxt 3 SPA 壳 (WUUUD_UI_DIR/200.html)"]
        ElectronShell["Electron 多窗口容器 (electron/*.cjs)<br/>window.wechatDesktop + X-WCDA-Window-Session"]
        MCPClient["AI Agent / MCP 客户端 (POST /mcp)"]
    end

    subgraph HTTPServer["HTTP / SSE / MCP 网关层 (backend/server.mjs)"]
        Router["主路由分发 & 顶层 try/catch & /api/* JSON 404 兜底"]
        CompatRoutes["兼容路由与 SSE 引擎 (backend/compat-routes.mjs)<br/>5 条 text/event-stream + 11 个 REST + 胶囊脚本注入"]
        MCPHandler["JSON-RPC 2.0 MCP 处理器<br/>initialize / tools/list / tools/call"]
    end

    subgraph DomainCore["核心业务与解析层 (backend/*.mjs)"]
        XWechat["微信 4.x 数据提供者 (backend/xwechat-provider.mjs)<br/>跨分片消息合并 / 位运算类型拆解 / XML & ZSTD 解析"]
        WechatDB["纯 JS SQLCipher 解密引擎 (backend/wechat-db.mjs)<br/>SQLCipher 4 & 3 / 明文自动嗅探 / 只读缓存复用"]
        EditsMgr["本地叠加层编辑器 (backend/edits-manager.mjs)<br/>内容修订 / 方向翻转 / 发送方修复"]
        SendChan["合规多通道发送调度 (backend/send-channel.mjs)"]
        UIASender["Windows UIA 发送器 (wechat-sender.mjs + wechat-uia-sender.ps1)<br/>会话校验 + 剪贴板保护恢复"]
        DemoStore["内存演示与规则引擎 (backend/store.mjs)<br/>无库降级 / JSON 导入导出 / 定时队列"]
    end

    subgraph Storage["本地存储层"]
        RawDB[("微信 4.x db_storage (只读)<br/>session.db / contact.db / message_0..N.db / hardlink.db")]
        RawMedia[("微信加密媒体文件 (只读)<br/>*.dat (XOR / V1 / V2) & *.mp4")]
        DecryptedCache[("解密 SQLite 只读缓存<br/>data/decrypted/*.sqlite")]
        LocalData[("本地配置与叠加层<br/>data/xwechat-config.json<br/>data/edits-overlay.json<br/>data/send-mode.json")]
    end

    WebUI & NuxtUI & ElectronShell --> Router
    MCPClient --> MCPHandler
    Router --> CompatRoutes
    Router --> MCPHandler
    Router --> XWechat
    Router --> EditsMgr
    Router --> SendChan
    Router --> DemoStore

    XWechat --> WechatDB
    XWechat --> EditsMgr
    WechatDB -->|只读解密| RawDB
    WechatDB -->|缓存命中| DecryptedCache
    XWechat -->|O(1) 定位并解密| RawMedia

    EditsMgr <--> LocalData
    SendChan -->|mode=uia| UIASender
    SendChan -->|mode=local| EditsMgr
    SendChan <--> LocalData

`

### 2.2 核心数据流转说明

读链路（会话与消息查询）：

server.mjs 接收 GET /api/chats 或 GET /api/messages -> 优先委托 xwechat-provider.mjs（若未配置有效 db_storage 则优雅降级至 store.mjs）。

xwechat-provider.mjs 调用 wechat-db.mjs 打开目标库；wechat-db.mjs 比对源文件 path:size:mtimeMs 与缓存元数据，命中则直接以 DatabaseSync(cachePath, { readOnly: true }) 打开，未命中则执行纯 JS 逐页解密并原子落盘。

查出原始消息行后，执行 ZSTD 解压、local_type 位拆解、引用/表情 XML 解析，最后与 edits-manager.mjs 管理的 data/edits-overlay.json 合并（叠加本地修改与补录消息）。

写链路（合规发送与本地修订）：

POST /api/chat/send（或 MCP wechat_send_message）进入 send-channel.mjs 读取 data/send-mode.json。

若为 uia 模式：调用 wechat-sender.mjs 启动 PowerShell wechat-uia-sender.ps1，在 Windows 桌面定位微信窗口、核对目标会话名称一致性后发送文本，并同步记录一份副本至 edits-overlay.json。

若为 local 模式：跳过外部 UIA 交互，直接将消息写入 edits-overlay.json 并返回统一的 call_completed 契约结构。

## 3. 目录结构与逐文件职责详解表
`text
weichat_plus/
├── package.json                    # 项目元数据、零依赖声明、npm scripts 与 optionalDependencies
├── HANDOVER.md                     # 本工程交接文档
├── backend/
│   ├── server.mjs                  # HTTP 主服务、静态资源与 Nuxt 3 SPA 托管、MCP 网关、全局错误处理
│   ├── wechat-db.mjs               # 纯 Node.js SQLCipher 4/3/明文识别与只读解密缓存引擎
│   ├── xwechat-provider.mjs        # 微信 4.x session/contact/message/hardlink 联合查询与媒体解密
│   ├── edits-manager.mjs           # 本地叠加层 (edits-overlay.json) 消息增删改与方向修复器
│   ├── send-channel.mjs            # uia / local 双模式发送调度器与 send-mode.json 持久化
│   ├── wechat-sender.mjs           # Node.js 到 PowerShell UIA 发送器的进程封装与参数校验
│   ├── wechat-uia-sender.ps1       # Windows UIAutomation 自动化脚本（会话核验 + 剪贴板保护）
│   ├── compat-routes.mjs           # 5 个 SSE 事件流、11 个 REST 兼容端点与前端悬浮胶囊脚本注入
│   └── store.mjs                   # 降级演示数据集、JSON 导入导出、定时消息队列与本地规则兜底
├── electron/
│   ├── main.cjs                    # Electron 主进程、后端进程守护、健康检查轮询与 IPC 注册
│   ├── app-windows.cjs             # 多窗口实例注册表、loginScope 隔离与请求头注入
│   └── preload.cjs                 # contextBridge 安全暴露 window.wechatDesktop API
├── ui/
│   ├── index.html                  # 内置零构建单页工作台 HTML 骨架
│   ├── styles.css                  # 自适应浅色/深色主题与三栏聊天/分析样式表
│   └── app.js                      # 原生 ESM 前端逻辑（兼容 Electron 与纯浏览器模式）
├── tests/
│   ├── backend.test.mjs            # 单元测试与合成 SQLCipher 4 数据库加解密集成测试
│   ├── full-e2e.test.mjs           # 12 组端到端全链路回归测试（含真实只读库与 filehelper 发送）
│   └── e2e-cases.md                # E2E 测试用例矩阵与验收标准文档
└── data/                           # [Git 忽略] 运行时持久化目录
    ├── xwechat-config.json         # 数据库路径与 64 位 Hex 解密密钥配置
    ├── edits-overlay.json          # 本地消息修改与 local 模式发送记录
    ├── send-mode.json              # 当前发送通道模式 ("uia" | "local")
    └── decrypted/                  # 解密后的只读 SQLite 缓存文件 (*.sqlite + *.meta.json)

文件路径	核心导出 / 入口	职责详解
package.json	start, start:backend, test	声明 "type": "module"（后端）与 "main": "electron/main.cjs"；electron 置于 optionalDependencies 确保纯 Node 环境零安装阻力。
backend/server.mjs	CLI 启动入口 (--port, WCDA_PORT, WUUUD_UI_DIR)	监听 127.0.0.1；路由分发；优先托管 WUUUD_UI_DIR/200.html SPA 壳并拦截登录/广告路径，未配置时回退 ui/；顶层异常捕获保障返回标准 JSON 错误而非进程崩溃。
backend/wechat-db.mjs	openWechatDatabase, decryptDatabaseFile, detectCipherVersion	自动检测文件头魔数：明文 SQLite (SQLite format 3\0) 直接只读打开；加密库按页大小 4096 尝试 SQLCipher 4（PBKDF2-SHA512, 256,000 次, reserve=80）与 SQLCipher 3（PBKDF2-SHA1, 64,000 次, reserve=48）验证首尾 HMAC 后全量解密至 data/decrypted/。
backend/xwechat-provider.mjs	createXWechatProvider	封装微信 4.x db_storage 全部业务查询：会话列表、联系人/群成员映射、跨分片倒序分页消息、全局搜索、图片/视频 hardlink.db 索引定位与 .dat 实时解密流输出。
backend/edits-manager.mjs	createEditsManager	对 overlay.messageEdits 与 overlay.localMessages 提供原子化 CRUD：editMessage、flipDirection、repairSender、resetMessage、resetSession、listEditedSessions、listEditedMessages。
backend/send-channel.mjs	getSendMode, setSendMode, dispatchTextSend	管理 uia / local 模式切换；统一标准化发送返回契约（status: "call_completed", verificationTier: "server_response_accepted" 等）。
backend/wechat-sender.mjs	sendViaWeChatDesktop	校验目标会话名与消息体，调用 powershell.exe -NoProfile -ExecutionPolicy Bypass -File wechat-uia-sender.ps1 并解析结构化 JSON 输出。
backend/wechat-uia-sender.ps1	PowerShell 脚本	激活微信窗口 -> 搜索或点击 session_item_<name> -> 核验 current_chat_name_label 与 chat_input_field 完全匹配 -> 备份剪贴板 -> 写入文本并粘贴发送 -> 还原剪贴板。
backend/compat-routes.mjs	handleCompatRoutes, buildSendModePillScript	补齐前端 SPA 依赖的 5 条长连接 SSE 心跳流与 11 个空态 REST 接口；注入顶部 #wuuud-send-mode-pill 快捷切换胶囊并自动隐藏首次引导遮罩。
backend/store.mjs	createFallbackStore	当未配置微信数据库时提供演示数据；同时承载本地 JSON 导入导出、定时任务队列（scheduled）及关键词规则 AI 助手。
electron/main.cjs	Electron app 生命周期	单实例锁（requestSingleInstanceLock）；拉起并守护 backend/server.mjs 子进程；轮询 /api/health 直到 status === "healthy" && service === "微信解密工具"；注册全部 wcda:* IPC。
electron/app-windows.cjs	createAppWindowRegistry, normalizeWindowAccount	管理多窗口实例生命周期；为每个窗口生成独立 loginScope 并通过 webRequest.onBeforeSendHeaders 自动附加 X-WCDA-Window-Session。
electron/preload.cjs	window.wechatDesktop	使用 contextBridge 暴露窗口控制、目录选择器、端口配置、媒体查看器与桌面通知 API。
`

## 4. 全量 API / SSE / MCP 接口速查表

默认监听地址：[http://127.0.0.1:10392](http://127.0.0.1:10392)（可通过 --port 或 WCDA_PORT 修改，如 10395）。

### 4.1 核心数据与媒体接口
方法	路径	关键查询/请求体参数	响应结构与说明
GET	/api/health	无	{"status":"healthy","service":"微信解密工具","version":"2.7.2-reimpl"}
GET	/openapi.json	无	返回完整的 OpenAPI 3.0.3 JSON 规范文档
GET	/docs	无	返回内置零 CDN 依赖的交互式 API 调试页面
GET	/api/accounts	无	返回当前已配置的微信账号信息及数据库连接状态
GET	/api/chats	?limit=100&keyword=...	联表 SessionTable 与 contact.db，过滤系统折叠占位项，返回按 lastMessageTime 降序的会话列表
GET	/api/contacts	?keyword=...&type=all|friend|group	返回联系人、备注名、微信号 (alias)、头像 URL 及群聊成员数
GET	/api/messages	?chatId=<username>&limit=50&before=<ts>	跨 message_0..N.db 分片合并查询，合并 edits-overlay.json，返回时间正序消息数组
GET	/api/search	?q=<关键词>&chatId=<可选>&limit=50	跨分片全文检索消息内容，附带命中会话名称与上下文摘要
GET	/api/media/image	?chatId=...&md5=...&msgId=...	通过 hardlink.db 定位 .dat 文件，实时解密并返回 image/jpeg / image/png / image/gif 二进制流
GET	/api/media/video	?chatId=...&md5=...&thumb=1	通过 hardlink.db 定位 .mp4 或 _thumb.jpg，支持 HTTP Range 分片播放
GET	/api/sns	?limit=30	返回朋友圈动态列表（演示/本地导入数据源）
GET	/api/stats/wrapped	?year=2026	返回年度聊天统计（总消息数、Top 联系人、活跃时段分布、词频摘要）
POST	/api/import	{ "chats": [...], "messages": [...] }	导入外部 JSON 聊天记录并持久化至本地存储
### 4.2 消息发送与本地叠加层编辑接口
方法	路径	请求体参数	响应结构与说明
GET	/api/chat/send-mode	无	{"status":"success","mode":"uia"}（或 "local"）
POST	/api/chat/send-mode	{"mode":"uia" | "local"}	切换并持久化发送模式至 data/send-mode.json
POST	/api/chat/send	{"targetUser":"filehelper","targetName":"文件传输助手","text":"hi"}	按当前模式执行发送，返回 {"status":"call_completed","ok":true,"localMessageSaved":true,"newMessageId":"...","operationId":"...","verificationTier":"server_response_accepted","mode":"..."}
POST	/api/messages/edit	{"sessionId":"...","messageId":"...","content":"...","isSent":true}	写入/更新本地消息修订记录 (edits-overlay.json)
POST	/api/messages/flip-direction	{"sessionId":"...","messageId":"...","currentIsSent":false}	翻转指定消息的发送/接收方向 (isSent)
POST	/api/messages/repair-sender	{"sessionId":"...","messageId":"..."}	强制修复消息归属为己方发送 (isSent: true)
POST	/api/messages/reset	{"messageId":"..."} 或 {"sessionId":"..."}	撤销单条消息或整个会话的本地修改与补录
GET	/api/messages/edits	?sessionId=<可选>	未传 sessionId 返回已修改会话列表；传入则返回该会话下所有修订明细
### 4.3 SSE 实时事件流与前端兼容接口 (backend/compat-routes.mjs)
类型	方法	路径	协议与返回约定
SSE	GET	/api/chat/realtime/messages	text/event-stream; charset=utf-8，首帧 event: connected\ndata: {"ok":true}\n\n，每 20s : ping\n\n
SSE	GET	/api/system/client-features/events	text/event-stream; charset=utf-8，首帧 event: config\ndata: {...}\n\n
SSE	GET	/api/chat/receiving/events	text/event-stream; charset=utf-8，首帧 event: status\ndata: {"active":false,"onlineReady":true}\n\n
SSE	GET	/api/membership/events	text/event-stream; charset=utf-8，首帧 event: connected\ndata: {"authenticated":true}\n\n
SSE	GET	/api/ai/events	text/event-stream; charset=utf-8，首帧 event: connected\ndata: {"ok":true}\n\n
REST	GET	/api/automation/broadcasts	{"status":"success","broadcasts":[],"items":[],"total":0}
REST	GET	/api/automation/group-sets	{"status":"success","groupSets":[],"items":[],"total":0}
REST	GET	/api/chat/media/voice/transcription/status	{"status":"success","available":false,"enabled":false}
REST	GET	/api/chat/media/voice/transcription/native/status	{"status":"success","available":false,"enabled":false}
REST	POST	/api/chat/auto-reply/messages	{"status":"success","messages":[],"items":[]}
REST	GET	/api/general/friend-verifications	{"status":"success","items":[],"total":0}
REST	GET	/api/general/friend-verifications/auto-accept	{"status":"success","enabled":false}
REST	GET	/api/ai/tasks	{"status":"success","tasks":[],"items":[],"total":0}
REST	GET	/api/ai/alerts	{"status":"success","alerts":[],"items":[]}
REST	POST	/api/ai/diagnostics/events	{"status":"success","ok":true}
REST	POST	/api/membership/product-events	{"status":"success","ok":true}
### 4.4 JSON-RPC 2.0 MCP 接口 (POST /mcp)

请求体遵循标准 JSON-RPC 2.0：{"jsonrpc":"2.0","id":1,"method":"...","params":{...}}。

initialize：返回协议版本 2024-11-05、serverInfo: { name: "weichat_plus", version: "2.7.2-reimpl" } 与 capabilities.tools。

tools/list：返回以下可用工具清单：

wechat_list_chats：参数 { limit?: number, keyword?: string } — 列出最近会话及最后一条消息摘要。

wechat_get_messages：参数 { chatId: string, limit?: number, before?: number } — 获取指定会话的历史消息（含叠加层修订）。

wechat_search_messages：参数 { query: string, chatId?: string, limit?: number } — 跨库全文搜索历史聊天内容。

wechat_export_chat：参数 { chatId: string, format?: "markdown" | "json", limit?: number } — 将指定会话导出为 Markdown 或 JSON 文本。

wechat_send_message：参数 { targetUser: string, targetName?: string, text: string } — 通过当前合规通道（uia 或 local）发送文本消息。

tools/call：参数 { name: "<tool_name>", arguments: { ... } } — 执行工具并返回标准 content: [{ type: "text", text: "..." }]。

## 5. 环境配置、密钥管理与多种启动模式
### 5.1 环境变量一览
变量名	默认值	说明
WCDA_PORT	10392	后端 HTTP 服务监听端口（命令行 --port <num> 优先级更高）
WUUUD_UI_DIR	空（回退至 ui/）	外部 Nuxt 3 静态构建产物目录（如指向解压后的 app.asar 前端构建目录，优先使用 200.html 作为 SPA 入口）
WCDA_DATA_DIR	<project>/data	运行时配置、叠加层 JSON 与解密缓存根目录
WCDA_XWECHAT_DB_DIR	读取配置文件	覆盖 data/xwechat-config.json 中的 dbStorageDir
WCDA_XWECHAT_KEY	读取配置文件	覆盖 data/xwechat-config.json 中的 64 位十六进制数据库解密密钥
### 5.2 本地配置文件模板 (data/xwechat-config.json)

安全提醒：以下模板仅包含脱敏占位值，真实环境请勿提交至 Git。

`json
{
  "account": "wxid_placeholder_account",
  "nickName": "本地演示账号",
  "dbStorageDir": "C:\\Users\\<YourUser>\\Documents\\xwechat_files\\wxid_placeholder_account\\db_storage",
  "rawKeyHex": "0000000000000000000000000000000000000000000000000000000000000000",
  "imageXorKey": "0x00",
  "imageAesKeyHex": "00000000000000000000000000000000"
}

`

### 5.3 四种常见启动模式

纯 Web 模式（内置轻量 UI，默认端口 10392）：

`bash
node backend/server.mjs
# 浏览器访问 http://127.0.0.1:10392


指定端口启动（避开旧进程占用，如 10395）：

Bash
node backend/server.mjs --port 10395


挂载外部 Nuxt 3 SPA 前端壳（完整工作台界面）：

PowerShell
$env:WUUUD_UI_DIR = "D:\path\to\nuxt-dist"
node backend/server.mjs --port 10395


注：server.mjs 会自动把未知前端路由回退到 ${WUUUD_UI_DIR}/200.html（若不存在则回退 index.html），并屏蔽 /login、/auth、/ads 等冗余登录/广告路由，同时注入顶部发送模式切换胶囊。

Electron 桌面多窗口模式：

Bash
npm install electron --no-save   # 仅首次需要
npm start                        # 支持附加 --wcda-window-account=<account>

`

## 6. 微信 4.x 数据库与媒体解析核心细节与踩坑记录

本节记录了逆向还原与实测过程中解决的关键底层技术难点，切勿随意改动相关位运算与二进制偏移逻辑：

SQLCipher 4 与 SQLCipher 3 页级加解密 (backend/wechat-db.mjs)：

微信 4.x 默认采用 SQLCipher 4：页大小 4096 字节，首页前 16 字节为明文随机 Salt；主密钥通过 PBKDF2-HMAC-SHA512 迭代 256,000 次派生 32 字节 AES-256-CBC 密钥，再对派生密钥异或 0x3a 后二次 PBKDF2-HMAC-SHA512（2 次迭代）派生 HMAC-SHA512 校验密钥；每页尾部 reserve 为 80 字节（16 字节 IV + 64 字节 HMAC-SHA512）。

兼容部分老迁移库的 SQLCipher 3：PBKDF2-HMAC-SHA1 迭代 64,000 次，HMAC-SHA1 校验，reserve 为 48 字节（16 字节 IV + 20 字节 HMAC-SHA1 + 12 字节对齐填充）。

缓存失效策略：缓存文件名绑定源路径哈希，并在旁路 .meta.json 记录源文件的 size 与 mtimeMs。一旦微信客户端写入新消息导致文件尺寸或修改时间变化，下次查询会自动重新解密覆盖缓存；同时只读打开前需确保原库不存在未合并的 -wal 脏读异常（如需要可连同 -wal/-shm 只读快照或容错跳过尾部未提交页）。

消息正文 Uint8Array 与 ZSTD 透明解压 (backend/xwechat-provider.mjs)：

微信 4.x 的 message_content 字段在历史消息或长文本中常以 ZSTD 压缩后的 BLOB（在 node:sqlite 中表现为 Uint8Array，魔数 0x28 0xB5 0x2F 0xFD）存储。

必须先检测是否为 Uint8Array，匹配 ZSTD 魔数时调用 Node 24 内置 zlib.zstdDecompressSync(buf).toString("utf8")，否则按 UTF-8 解码，防止直接 .toString() 出现逗号分隔的十进制字节串（如 "40,181,47,253..."）。

64 位 server_id 精度溢出与 local_type 按位拆解：

server_id 为 64 位有符号整数，超出 JS Number.MAX_SAFE_INTEGER（
2
53
−
1
2
53
−1），SQL 查询中必须显式使用 CAST(server_id AS TEXT) AS server_id，否则前端收到的 ID 末位会被四舍五入，导致叠加层编辑与媒体关联失准。

local_type 同样为 64 位复合字段，必须用 BigInt 拆解：

baseType = Number(BigInt(localType) & 0xffffffffn)

subType = Number(BigInt(localType) >> 32n)

映射关系：1 文本、3 图片、34 语音、43 视频、47 动画表情、49（subType === 57）引用回复、49（其他 subType）链接/小程序/转账卡片、10000 系统提示。

群聊消息（会话名以 @chatroom 结尾）的 message_content 头部通常带有 wxid_sender:\n 前缀，需剥离前缀提取真实发送者 senderUsername 并关联 contact.db 显示群昵称。

表情与引用 XML 中属性常包含空格（例如 cdnurl = "https://..." 而非紧凑的 cdnurl="..."），正则提取必须使用 /cdnurl\s*=\s*["']([^"']+)["']/i。

内部系统会话过滤 (SessionTable)：

session.db 的 SessionTable 包含大量内部折叠与服务号占位记录，查询 /api/chats 时必须过滤 username 匹配以下规则的条目：brandsessionholder、brandservicesessionholder、@placeholder_foldgroup、fmessage、@finder 以及 notifymessage。

hardlink.db 媒体索引与 .dat V2 PKCS#7 解密：

微信 4.x 将图片与视频的路径索引存储在 hardlink/hardlink.db 的 image_hardlink_info_v4 与 video_hardlink_info_v4 表中（关联 dir2id 字典表还原相对子目录），可实现 
𝑂
(
1
)
O(1) 毫秒级定位磁盘文件，避免全盘遍历。

加密图片 .dat 存在三种格式：

纯 XOR 传统格式：全文件单字节异或。

V1 格式：头部带特定标识，前段 AES-128-ECB + 后段 XOR。

V2 格式（微信 4.x 主流）：文件头为 6 字节魔数 \x07\x08V2\x08\x07，紧随其后为小端序 aesSize 与 xorSize；关键坑点：AES-128-ECB 加密段在磁盘上实际占用的字节数包含 PKCS#7 填充，计算公式必须为 paddedAesSize = aesSize + (16 - (aesSize % 16))（当 aesSize 为 16 的倍数时额外多出 16 字节整块填充），若直接按 aesSize 切片会导致 EVP_DecryptFinal_ex: bad decrypt 报错。

每次读取媒体文件前校验 size:mtimeMs，若文件刚下载完成（尺寸从 0 或缩略图变为原图）自动重新解密。

SSE 响应头与 MIME 类型严格校验 (backend/compat-routes.mjs)：

外部 Nuxt 3 前端使用原生 EventSource 连接 5 条事件流。浏览器规范要求 EventSource 响应头必须严格为 Content-Type: text/event-stream; charset=utf-8，若返回 application/json 或 404 会触发浏览器控制台持续报错与高频重连风暴；同时必须监听 req.on("close") 清理 setInterval 心跳定时器以防句柄泄漏。

## 7. 测试体系与 QA 验收记录
### 7.1 自动化测试套件

运行命令：

`bash
# 运行全部单元与 SQLCipher 4 集成测试
node --test tests/backend.test.mjs

# 运行 12 组全链路 E2E 回归测试（含真实只读库探测与 filehelper 安全发送）
node --test tests/full-e2e.test.mjs

`

### 7.2 覆盖范围与验收结果

单元与加密集成测试 (tests/backend.test.mjs)：

实时动态生成合成 SQLCipher 4 加密数据库（验证 PBKDF2-SHA512 256,000 次迭代 + AES-256-CBC + HMAC-SHA512 校验链路）及缓存命中复用。

验证 edits-manager.mjs 全部 7 个方法的幂等性与持久化。

验证 send-channel.mjs 在 local 与模拟 uia 下的模式切换与返回契约。

验证 MCP JSON-RPC 2.0 initialize、tools/list、tools/call 协议合规性。

12 组端到端回归测试 (tests/full-e2e.test.mjs & tests/e2e-cases.md)：

涵盖健康检查、OpenAPI/Swagger 文档渲染、会话列表过滤、跨分片消息加载与 ZSTD/XML 解析、关键词全局搜索、叠加层消息编辑/翻转/重置、5 条 SSE 流首帧与心跳验证、11 个兼容 REST 接口 200 OK 校验，以及锁定 filehelper 的 local / uia 发送回归。

浏览器全量 QA 巡检记录：

已在挂载外部 Nuxt 3 SPA 壳（WUUUD_UI_DIR）环境下完成全页面巡检：控制台零 404 错误、零 EventSource MIME 报错、首次引导遮罩层自动隐藏、顶部发送模式胶囊正常切换且不遮挡右下角聊天输入框“发送”按钮。

## 8. 已知限制与分优先级后续迭代路线图
### 8.1 当前已知限制

HEVC / wxgf 专有图片编码：部分微信 4.x 动图或高清图在解密 .dat 后内部载荷为腾讯自研 wxgf（基于 HEVC/H.265 封装），浏览器 <img> 标签无法直接原生解码显示。

窄屏下悬浮胶囊位置：当窗口宽度缩窄至 < 900px 时，right: 190px 的 #wuuud-send-mode-pill 可能与外部 Nuxt 顶栏的搜索框或操作图标产生轻度视觉重叠。

filehelper 显示名称映射：部分本地 contact.db 中未显式录入 filehelper 昵称记录，导致在极少数数据库中显示为原始 ID filehelper 而非“文件传输助手”。

朋友圈 (sns.db) 与语音转写：当前 /api/sns 主要依赖本地导入或演示数据，尚未直接挂载微信 4.x 加密 sns.db；语音转写状态接口目前固定返回 available: false。

### 8.2 分优先级迭代路线图 (P0 / P1 / P2)
优先级	迭代项	技术方案建议
P0	wxgf (HEVC) 图片转码管线	在 xwechat-provider.mjs 解密 .dat 后检测 wxgf 文件头；若系统存在 ffmpeg（或可选轻量 WASM 解码器），自动提取关键帧转码为 image/jpeg / image/webp 并缓存至 data/decrypted/media/。
P0	内置 filehelper 与系统账号别名兜底	在 xwechat-provider.mjs 联系人字典查询后增加内置映射表（如 filehelper -> "文件传输助手"、weixin -> "微信团队"），确保未建表时也展示友好中文名称。
P1	悬浮发送胶囊响应式与可拖拽定位	升级 compat-routes.mjs 中的 buildSendModePillScript()，增加媒体查询（窄屏自动折叠为紧凑图标）或支持用户拖拽并记忆位置至 localStorage。
P1	微信 4.x 原生 sns.db 朋友圈解析	复用 wechat-db.mjs 解密 sns/sns.db，解析时间线 Protobuf / XML 媒体节点，打通真实朋友圈图文浏览与年度统计。
P2	外部 Webhook / 企业微信机器人网关通道	在 send-channel.mjs 中扩展第三种发送模式 webhook，允许将定时提醒或 MCP 自动回复推送至用户配置的企业微信群机器人或飞书/钉钉 Webhook，保持零侵入合规性。
## 9. 常见故障排查与运维命令
### 9.1 端口占用排查与清理 (Windows PowerShell)

若启动提示 Error: listen EADDRINUSE: address already in use 127.0.0.1:10392：

`powershell
# 1. 查找占用 10392 端口的进程 PID
Get-NetTCPConnection -LocalPort 10392 -ErrorAction SilentlyContinue | Select-Object LocalAddress, LocalPort, State, OwningProcess

# 2. 查看对应进程详情并结束残留 Node 进程
Get-Process -Id <PID>
Stop-Process -Id <PID> -Force

# 3. 或直接指定新端口启动
node backend/server.mjs --port 10395

`

### 9.2 数据库解密失败排查

症状：/api/chats 返回演示数据，或日志输出 SQLCipher decrypt failed / HMAC mismatch。

排查步骤：

检查 data/xwechat-config.json 中 rawKeyHex 是否为完整 64 位十六进制字符串（无空格、无 0x 前缀）。

确认 dbStorageDir 指向微信 4.x 的 db_storage 根目录（其下应直接包含 session/、contact/、message/、hardlink/ 子目录）。

清理旧缓存强制重新解密：

`powershell
Remove-Item -Path "D:\Antigravity\weichat_plus\data\decrypted\*" -Force -ErrorAction SilentlyContinue

`

### 9.3 UIA 自动化发送安全中止 (Target mismatch)

症状：POST /api/chat/send（mode: "uia"）返回错误 UIA target verification failed: expected <X>, got <Y>。

原因与处理：这是安全护栏生效的表现。脚本检测到当前微信主窗口激活的会话标题与请求参数 targetName 不一致，主动中止发送以防发错人。

确保微信 PC 客户端已登录、未处于锁屏状态，且主窗口未被最小化到系统托盘（可先在桌面唤出微信主窗口后重试）。

若仅需测试数据链路而无需真实发出消息，可通过右上角胶囊或 POST /api/chat/send-mode {"mode":"local"} 切换至本地归档模式。

### 9.4 运行时缓存与叠加层维护命令
`powershell
# 查看当前发送模式
Get-Content D:\Antigravity\weichat_plus\data\send-mode.json

# 重置所有本地消息修改与补录（不影响微信原库）
Set-Content -Path D:\Antigravity\weichat_plus\data\edits-overlay.json -Value '{"messageEdits":{},"localMessages":[]}'

# 快速健康检查与接口探活
Invoke-RestMethod -Uri "http://127.0.0.1:10392/api/health"
`
