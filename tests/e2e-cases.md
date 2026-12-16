# wuuud-reimpl 全功能测试用例清单

> **安全测试原则**：所有发送、修改、补录、转发、标记已读等写操作测试，均仅以 **`filehelper`（文件传输助手）** 作为无害目标，绝不向任何真实联系人或群聊发送测试消息。

| 用例编号 | 模块 | 测试场景 | 预期结果 |
| --- | --- | --- | --- |
| TC-01 | 入口与净化 | 访问 `/`、`/login`、`/account`、`/membership`、`/sns`、`/payments`、`/finder`、`/searches` | 服务端 `302` 重定向至 `/chat`；页面无登录墙、无会员广告、无皇冠/更新日志/公告按钮 |
| TC-02 | 健康与实时态 | `GET /api/health`、`GET /api/chat/realtime/status`、`GET /api/chat/accounts` | `status=healthy`，`xwechatReady=true`，`available=true`，`fallbackActive=false`，无“实时更新暂时不可用”横幅 |
| TC-03 | 会话列表 | 打开 `/chat` 加载左侧会话列表 | 正常加载真实会话（含 `文件传输助手`），时间显示为 `HH:mm` 或 `MM/DD`（非 Unix 整数） |
| TC-04 | 聊天消息渲染 | 点击 `文件传输助手` 与群聊会话 | 正常渲染文本、引用（无原始 XML）、表情包（代理返回 200）、群聊无 `wxid_xxx:\n` 前缀 |
| TC-05 | 图片与视频 | 加载 `hardlink.db` 映射图片（`/api/chat/media/image`）与视频（`/api/chat/media/video`） | 命中返回有效图片/206 视频流；未命中返回 `404` 不串旧图 |
| TC-06 | 发送通道切换与发送 | 切换发送模式为 `local` 后向 `filehelper` 发送测试消息，再切回 `uia` | 右下角悬浮按钮可切换；发送返回 `status=call_completed`，无“结果未确认”提示 |
| TC-07 | 消息修改与管理 | 对 `filehelper` 测试消息执行编辑、翻转方向、修复发送人、查询 `/edits`、撤销还原 | 所有 `/api/chat/edits/*` 接口返回 `200`，修改与还原均生效且不改写原数据库 |
| TC-08 | 已读/免打扰动作 | 调用 `POST /api/advanced/hook/call` 标记 `filehelper` 已读/未读 | 返回 `status=call_completed`，无“会话已读状态操作失败”报错 |
| TC-09 | 联系人与群成员 | 访问 `/contacts` 与 `GET /api/chat/group_members` | 正常加载真实联系人与群成员列表，无 404/500 |
| TC-10 | 年度总结 | 访问 `/wrapped` 与 `/api/wrapped/annual` | 页面正常渲染统计数据，无控制台报错 |
| TC-11 | AI 与自动化 | 访问 `/ai` 与 `/automation`，检查模型列表与对话列表 | 无“会话列表加载失败”或“模型列表加载失败”，定时任务接口正常 |
| TC-12 | 接口文档与 MCP | 访问 `/docs`、`/openapi.json`、`POST /mcp` | OpenAPI 正常返回，`tools/list` 与 `tools/call` 正常响应 |
