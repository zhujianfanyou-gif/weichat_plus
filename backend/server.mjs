import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createStore } from "./store.mjs";
import { extractWeChatMessages, inspectWeChatDb } from "./wechat-db.mjs";
import { createXWeChatProvider } from "./xwechat-provider.mjs";
import { sendViaWeChatDesktop } from "./wechat-sender.mjs";
import { dispatchTextSend, getSendMode, setSendMode } from "./send-channel.mjs";
import { buildSendModePillScript, handleCompatRoutes } from "./compat-routes.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const LITE_UI_DIR = path.join(ROOT_DIR, "ui");
const DEFAULT_WUUUD_UI_DIR = process.env.WUUUD_UI_DIR || "";

function parseArgs(argv) {
  let port = Number(process.env.WCDA_PORT || 10392);
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--port" && argv[i + 1]) {
      const p = Number(argv[i + 1]);
      if (Number.isInteger(p) && p > 0 && p <= 65535) port = p;
    }
  }
  return { port };
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
};

const HIDDEN_CLIENT_FEATURES = {
  revision: 3,
  states: {
    "page.chat": "enabled",
    "page.contacts": "enabled",
    "page.groups": "enabled",
    "page.wrapped": "enabled",
    "page.ai": "enabled",
    "page.ai-replies": "enabled",
    "page.ai-tasks": "enabled",
    "page.automation": "enabled",
    "page.media-library": "enabled",
    "page.edits": "enabled",
    "page.api-docs": "enabled",
    "page.account": "hidden",
    "page.decrypt": "enabled",
    "page.import": "enabled",
    "page.login": "hidden",
    "page.agreement": "hidden",
    "page.membership": "hidden",
    "page.payments": "hidden",
    "page.sns": "hidden",
    "page.moment-notices": "hidden",
    "page.finder": "hidden",
    "page.searches": "hidden",
    "page.help": "hidden",
    "page.mini-programs": "hidden",
    "page.biz": "hidden",
    "page.calls": "hidden",
    "page.favorites": "hidden",
    "page.revokes": "hidden",
    "page.emoji-effects": "hidden",
    "page.detection-result": "hidden",
    "page.decrypt-result": "hidden",
    "membership.banner": "hidden",
    "membership.upgrade": "hidden",
    "membership.login": "hidden",
    "agreement.message-editing": "hidden",
    "sidebar.release-notes": "hidden",
    "sidebar.announcements": "hidden",
  },
};

const BLOCKED_UI_PREFIXES = [
  "/account",
  "/login",
  "/membership",
  "/agreement",
  "/payments",
  "/sns",
  "/moment-notices",
  "/finder",
  "/searches",
  "/help",
  "/mini-programs",
  "/biz",
];

const CLEAN_UI_INJECT = `
<style id="wuuud-clean-mode">
  a[href="/"], a[href="/account"], a[href^="/account"],
  a[href="/login"], a[href^="/login"],
  a[href="/membership"], a[href^="/membership"],
  a[href="/agreement"], a[href^="/agreement"],
  a[href="/payments"], a[href^="/payments"],
  a[href="/sns"], a[href^="/sns"],
  a[href="/moment-notices"], a[href^="/moment-notices"],
  a[href="/finder"], a[href^="/finder"],
  a[href="/searches"], a[href^="/searches"],
  a[href="/help"], a[href^="/help"],
  a[href="/mini-programs"], a[href^="/mini-programs"],
  a[href="/biz"], a[href^="/biz"],
  [class*="membership-banner"], [class*="member-banner"],
  [class*="vip-banner"], [class*="upgrade-banner"],
  [class*="promo-banner"], [class*="login-banner"],
  [class*="demo-video"], [data-demo-video],
  .sidebar-rail-membership,
  .sidebar-rail-release-notes,
  .sidebar-rail-announcements,
  button[aria-label*="更新日志"],
  button[aria-label*="公告"],
  .data-source-fallback-banner,
  section.data-source-fallback-banner {
    display: none !important;
  }
</style>
<script id="wuuud-clean-router">
(function () {
  try {
    localStorage.setItem("ui.first_use_agreement", JSON.stringify({
      version: "2026-11-01.1",
      acceptedAt: new Date().toISOString()
    }));
  } catch (e) {}
  var blocked = ["/account", "/login", "/membership", "/agreement", "/payments", "/sns", "/moment-notices", "/finder", "/searches", "/help", "/mini-programs", "/biz"];
  function shouldRedirect(p) {
    if (p === "/" || p === "") return true;
    return blocked.some(function (b) { return p === b || p.indexOf(b + "/") === 0; });
  }
  if (shouldRedirect(location.pathname)) {
    location.replace("/chat");
    return;
  }
  var origPush = history.pushState;
  history.pushState = function (s, t, u) {
    try {
      var target = typeof u === "string" ? new URL(u, location.origin).pathname : "";
      if (target && shouldRedirect(target)) return origPush.call(this, s, t, "/chat");
    } catch (e) {}
    return origPush.apply(this, arguments);
  };
  function stripClutter() {
    document.querySelectorAll("button, a, div, section, aside").forEach(function (el) {
      var txt = (el.textContent || "").trim();
      if (el.children.length <= 3 && /^(登录|注册|开通会员|升级会员|会员中心|立即开通|观看演示|演示视频|购买会员|添加账号)$/.test(txt)) {
        el.style.display = "none";
        return;
      }
      if (txt.length < 400 && (
        txt.indexOf("实时更新暂时不可用") >= 0 ||
        txt.indexOf("当前账号缺少 db_storage 路径") >= 0 ||
        txt.indexOf("保号相关") >= 0 ||
        txt.indexOf("要查看另一个微信账号") >= 0 ||
        txt.indexOf("导入服务端数据") >= 0
      )) {
        if (el.tagName !== "BODY" && el.tagName !== "HTML" && el.id !== "__nuxt") {
          var isLeafContainer = !Array.from(el.children).some(function (ch) {
            var ct = (ch.textContent || "").trim();
            return ct.indexOf("实时更新暂时不可用") >= 0 || ct.indexOf("保号相关") >= 0 || ct.indexOf("要查看另一个微信账号") >= 0;
          });
          if (isLeafContainer) el.style.display = "none";
        }
      }
    });
  }
  new MutationObserver(stripClutter).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", stripClutter);
})();
</script>
` + buildSendModePillScript();

function buildOpenApiSpec(port) {
  return {
    openapi: "3.0.3",
    info: {
      title: "WeChat Data Analysis Reimplemented API",
      version: "2.7.2-reimpl",
      description: "Clean-room HTTP, SSE, and MCP JSON-RPC 2.0 API reconstructed from wuuud-app.",
    },
    servers: [{ url: `http://127.0.0.1:${port}` }],
    paths: {
      "/api/health": { get: { summary: "Backend health check", responses: { 200: { description: "Healthy" } } } },
      "/api/accounts": { get: { summary: "List accounts", responses: { 200: { description: "Account list" } } } },
      "/api/contacts": { get: { summary: "List contacts", responses: { 200: { description: "Contact list" } } } },
      "/api/chats": { get: { summary: "List chats", responses: { 200: { description: "Chat list" } } } },
      "/api/messages": { get: { summary: "Get chat messages", responses: { 200: { description: "Message list" } } } },
      "/api/stats/wrapped": { get: { summary: "Annual wrapped statistics", responses: { 200: { description: "Wrapped stats" } } } },
      "/api/export": { get: { summary: "Export chat to Markdown or JSON", responses: { 200: { description: "Exported file" } } } },
      "/api/import": { post: { summary: "Import local JSON chat archive", responses: { 200: { description: "Import summary" } } } },
      "/api/messages/send": { post: { summary: "Send message to archive chat", responses: { 200: { description: "Sent message" } } } },
      "/api/messages/edit": { post: { summary: "Edit single message", responses: { 200: { description: "Updated message" } } } },
      "/api/messages/batch-edit": { post: { summary: "Batch edit multiple messages", responses: { 200: { description: "Updated messages" } } } },
      "/api/messages/restore": { post: { summary: "Restore edited message to original", responses: { 200: { description: "Restored message" } } } },
      "/api/messages/backfill": { post: { summary: "Backfill historical message", responses: { 200: { description: "Backfilled message" } } } },
      "/api/messages/delete": { post: { summary: "Delete message from archive", responses: { 200: { description: "Deleted" } } } },
      "/api/scheduled": { get: { summary: "List scheduled tasks" }, post: { summary: "Create scheduled message task" } },
      "/api/automation/rules": { get: { summary: "List AI/keyword automation rules" }, post: { summary: "Create automation rule" } },
      "/api/ai/chat": { post: { summary: "AI assistant / smart reply" } },
      "/api/wechat-db/inspect": { post: { summary: "Verify key and inspect local WeChat SQLite/SQLCipher DB" } },
      "/api/wechat-db/sync": { post: { summary: "Decrypt and sync messages from local WeChat DB" } },
      "/api/events": { get: { summary: "SSE event stream", responses: { 200: { description: "Event stream" } } } },
      "/mcp": { post: { summary: "MCP JSON-RPC 2.0 endpoint", responses: { 200: { description: "JSON-RPC response" } } } },
    },
  };
}

function buildDocsHtml(port) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>API Docs - WeChat Data Analysis</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 920px; margin: 32px auto; padding: 0 20px; color: #1f2937; background: #f9fafb; }
    h1 { font-size: 22px; }
    .card { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 16px; margin-bottom: 14px; }
    code { background: #f3f4f6; padding: 2px 6px; border-radius: 4px; font-size: 13px; }
    pre { background: #111827; color: #f3f4f6; padding: 12px; border-radius: 8px; overflow: auto; font-size: 12px; }
    a { color: #07c160; text-decoration: none; font-weight: 600; }
  </style>
</head>
<body>
  <h1>WeChat Data Analysis API &amp; MCP 文档 (127.0.0.1:${port})</h1>
  <p>OpenAPI Schema: <a href="/openapi.json">/openapi.json</a> | 返回主界面: <a href="/">/</a></p>
  <div id="endpoints"></div>
  <script>
    fetch('/openapi.json').then(r => r.json()).then(spec => {
      const root = document.getElementById('endpoints');
      for (const [p, methods] of Object.entries(spec.paths)) {
        for (const [m, info] of Object.entries(methods)) {
          const el = document.createElement('div');
          el.className = 'card';
          el.innerHTML = '<strong>' + m.toUpperCase() + '</strong> <code>' + p + '</code> — ' + (info.summary || '');
          root.appendChild(el);
        }
      }
    });
  </script>
</body>
</html>`;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > 10 * 1024 * 1024) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-MCP-Token, X-WCDA-Desktop-Session, X-WCDA-Window-Session",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  });
  res.end(body);
}

const MCP_TOOLS = [
  {
    name: "wechat_list_accounts",
    description: "列出当前本地归档中的微信账号。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "wechat_list_chats",
    description: "列出指定账号的会话列表。",
    inputSchema: {
      type: "object",
      properties: { account: { type: "string", description: "账号 ID，可选" } },
    },
  },
  {
    name: "wechat_get_messages",
    description: "获取指定会话的消息记录。",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string", description: "会话 ID" },
        limit: { type: "number", description: "返回条数，默认 50" },
      },
      required: ["chatId"],
    },
  },
  {
    name: "wechat_export_chat",
    description: "将指定会话导出为 Markdown 或 JSON 文本。",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string", description: "会话 ID" },
        format: { type: "string", enum: ["md", "json"], description: "导出格式" },
      },
      required: ["chatId"],
    },
  },
  {
    name: "wechat_send_message",
    description: "向指定会话发送消息（本地归档/自动化工作台）。",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string" },
        content: { type: "string" },
        type: { type: "string" },
      },
      required: ["chatId", "content"],
    },
  },
  {
    name: "wechat_edit_message",
    description: "修改指定消息的内容、时间或方向，并保留原始快照以便还原。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        content: { type: "string" },
        timestamp: { type: "string" },
      },
      required: ["id"],
    },
  },
  {
    name: "wechat_schedule_message",
    description: "创建定时发送消息任务。",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string" },
        content: { type: "string" },
        sendAt: { type: "string", description: "ISO 时间字符串" },
      },
      required: ["chatId", "content", "sendAt"],
    },
  },
  {
    name: "wechat_connect_local_db",
    description: "使用用户提供的 64 位十六进制密钥检测或同步本地微信 SQLCipher/SQLite 消息数据库。",
    inputSchema: {
      type: "object",
      properties: {
        dbPath: { type: "string", description: "本地 .db 文件绝对路径" },
        keyHex: { type: "string", description: "64 位十六进制数据库密钥（明文库可留空）" },
        cipherVersion: { type: "string", enum: ["auto", "sqlcipher4", "sqlcipher3", "plain"] },
        sync: { type: "boolean", description: "是否直接导入消息到工作台" },
        limit: { type: "number", description: "最多同步条数，默认 500" },
      },
      required: ["dbPath"],
    },
  },
];

export function createAppServer({ port = 10392, dataDir, uiDir, xwechatConfig } = {}) {
  const resolvedDataDir = dataDir || process.env.WCDA_OUTPUT_DIR || path.join(ROOT_DIR, "data");
  const dbCacheDir = path.join(resolvedDataDir, "decrypted");
  const resolvedUiDir =
    uiDir ||
    process.env.WUUUD_UI_DIR ||
    (fs.existsSync(DEFAULT_WUUUD_UI_DIR) ? DEFAULT_WUUUD_UI_DIR : LITE_UI_DIR);
  const store = createStore(resolvedDataDir);
  const xwechat = createXWeChatProvider({ dataDir: resolvedDataDir, configOverride: xwechatConfig || {} });
  const aiThreads = [];
  const sseClients = new Set();
  const startedAt = Date.now();

  function broadcastEvent(event, payload) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const schedulerTimer = setInterval(() => {
    const executed = store.tickScheduledTasks();
    for (const item of executed) {
      broadcastEvent("scheduled_sent", item);
    }
  }, 5000);
  schedulerTimer.unref?.();

  function handleMcp(rpc) {
    const id = rpc?.id ?? null;
    const method = rpc?.method;
    const params = rpc?.params || {};

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "wuuud-reimpl-mcp", version: "2.7.2-reimpl" },
        },
      };
    }
    if (method === "notifications/initialized") {
      return { jsonrpc: "2.0", id, result: {} };
    }
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
    }
    if (method === "tools/call") {
      const name = params.name;
      const args = params.arguments || {};
      let payload;
      if (name === "wechat_list_accounts") payload = store.getAccounts();
      else if (name === "wechat_list_chats") payload = store.getChats(args.account);
      else if (name === "wechat_get_messages") payload = store.getMessages({ chatId: args.chatId, limit: Number(args.limit || 50) });
      else if (name === "wechat_export_chat") payload = store.exportChat(args.chatId, args.format || "md");
      else if (name === "wechat_send_message") payload = store.sendMessage(args);
      else if (name === "wechat_edit_message") payload = store.editMessage(args.id, args);
      else if (name === "wechat_schedule_message") payload = store.addScheduledTask(args);
      else if (name === "wechat_connect_local_db") {
        if (args.sync) {
          const extracted = extractWeChatMessages({
            dbPath: args.dbPath,
            keyHex: args.keyHex,
            cipherVersion: args.cipherVersion || "auto",
            cacheDir: dbCacheDir,
            limit: args.limit || 500,
          });
          const imported = store.importArchive({ account: args.account, chats: extracted.chats, messages: extracted.messages });
          payload = { format: extracted.format, decrypted: extracted.decrypted, ...imported };
        } else {
          payload = inspectWeChatDb({
            dbPath: args.dbPath,
            keyHex: args.keyHex,
            cipherVersion: args.cipherVersion || "auto",
            cacheDir: dbCacheDir,
          });
        }
      }
      else {
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] },
      };
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  }

  const server = http.createServer(async (req, res) => {
    try {
      await handleRequest(req, res);
    } catch (err) {
      console.error("[wuuud-reimpl] Request error:", err);
      if (!res.headersSent) {
        sendJson(res, 500, { status: "error", error: String(err?.message || err) });
      }
    }
  });

  async function handleRequest(req, res) {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    const pathname = url.pathname;

    if (pathname === "/api/health") {
      sendJson(res, 200, {
        status: "healthy",
        service: "微信解密工具",
        version: "2.7.2-reimpl",
        xwechatReady: xwechat.isAvailable(),
        uiSource: resolvedUiDir === LITE_UI_DIR ? "lite" : "wuuud-nuxt",
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      });
      return;
    }

    // --- Compatibility SSE & REST endpoints (generated via agw) ---
    if (handleCompatRoutes({ req, res, pathname, sendJson, featurePolicy: HIDDEN_CLIENT_FEATURES })) {
      return;
    }

    // --- wuuud Nuxt UI Compatibility Endpoints ---
    if (pathname === "/api/system/client-features") {
      return sendJson(res, 200, HIDDEN_CLIENT_FEATURES);
    }
    if (pathname === "/api/system/platform") {
      return sendJson(res, 200, {
        status: "success",
        platform: process.platform,
        runtime: { version: "2.7.2-reimpl", mode: "local-controllable" },
      });
    }
    if (pathname === "/api/system/announcements") {
      return sendJson(res, 200, { status: "success", announcements: [] });
    }
    if (pathname === "/api/system/release-notes") {
      return sendJson(res, 200, { status: "success", notes: [], latest: "2.7.2-reimpl" });
    }
    if (pathname === "/api/membership/user-agreement") {
      return sendJson(res, 200, { active: false, accepted: true });
    }
    if (pathname === "/api/access/session") {
      return sendJson(res, 200, { authenticated: true, mode: "local" });
    }
    if (pathname === "/api/membership/state") {
      return sendJson(res, 200, {
        status: "success",
        state: {
          authenticated: true,
          hasSavedLogin: true,
          member: {
            id: "local-owner",
            email: "local@localhost",
            status: "active",
            plan: "lifetime",
            wechatAccount: xwechat.config.account,
            boundWechatAccount: xwechat.config.account,
            wechatBound: true,
            entitlement: { status: "active", plan: "lifetime", active: true },
          },
          device: { bound: true, status: "active", deviceId: "local-windows-pc" },
          wechatAccount: xwechat.config.account,
          boundWechatAccount: xwechat.config.account,
          login: {
            phase: "authenticated",
            onlineReady: true,
            loggedIn: true,
            account: xwechat.config.account,
            wechatAccount: xwechat.config.account,
          },
        },
      });
    }
    if (pathname === "/api/membership/wechat-account/bind" && req.method === "POST") {
      const body = await readJsonBody(req);
      const acc = String(body.wechatAccount || body.account || xwechat.config.account).trim();
      return sendJson(res, 200, {
        status: "success",
        ok: true,
        bound: true,
        account: acc,
        wechatAccount: acc,
      });
    }
    if (pathname === "/api/membership/wechat-account/unbind" && req.method === "POST") {
      return sendJson(res, 200, { status: "success", ok: true, bound: false });
    }
    if (pathname === "/api/membership/devices/bind" && req.method === "POST") {
      return sendJson(res, 200, { status: "success", ok: true, bound: true, device: { bound: true, status: "active" } });
    }
    if (pathname === "/api/media/keys") {
      return sendJson(res, 200, {
        status: "success",
        xorKey: `0x${xwechat.config.imgXorKey.toString(16).toUpperCase()}`,
        aesKeyConfigured: Boolean(xwechat.config.imgAesKey),
      });
    }
    if (pathname === "/api/chat/accounts") {
      return sendJson(res, 200, xwechat.getAccountsResponse());
    }
    if (pathname === "/api/chat/accounts/selection" && (req.method === "PUT" || req.method === "POST")) {
      const body = await readJsonBody(req);
      const account = String(body.account || xwechat.config.account);
      return sendJson(res, 200, { status: "success", account, selectionSynced: true });
    }
    if (pathname === "/api/chat/account_info") {
      const accRes = xwechat.getAccountsResponse();
      return sendJson(res, 200, { status: "success", ...(accRes.accountDetails[0] || {}) });
    }
    if (pathname === "/api/chat/sessions") {
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 100)));
      const offset = Math.max(0, Number(url.searchParams.get("offset") || 0));
      const query = url.searchParams.get("q") || url.searchParams.get("keyword") || "";
      return sendJson(res, 200, xwechat.getSessions({ limit, offset, query }));
    }
    if (pathname === "/api/chat/contacts" || pathname === "/api/contacts/page") {
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 200)));
      const offset = Math.max(0, Number(url.searchParams.get("offset") || 0));
      const query = url.searchParams.get("q") || url.searchParams.get("keyword") || "";
      return sendJson(res, 200, xwechat.getContacts({ limit, offset, query }));
    }
    if (pathname === "/api/chat/messages") {
      const username = url.searchParams.get("username") || url.searchParams.get("session_id") || "";
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 50)));
      const offset = Math.max(0, Number(url.searchParams.get("offset") || 0));
      return sendJson(res, 200, xwechat.getMessages({ username, limit, offset }));
    }
    if (pathname === "/api/chat/send-mode") {
      if (req.method === "GET") return sendJson(res, 200, { status: "success", mode: getSendMode() });
      if (req.method === "POST" || req.method === "PUT") {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 200, { status: "success", mode: setSendMode(body.mode) });
        } catch (err) {
          return sendJson(res, 400, { status: "error", message: err.message });
        }
      }
    }
    if (pathname === "/api/chat/messages/edit" && req.method === "POST") {
      const body = await readJsonBody(req);
      try {
        return sendJson(res, 200, xwechat.editMessage(body));
      } catch (err) {
        return sendJson(res, 400, { status: "error", message: err.message });
      }
    }
    if (pathname === "/api/chat/messages/add_text" && req.method === "POST") {
      const body = await readJsonBody(req);
      const side = String(body.sender_side || body.senderSide || "self").toLowerCase();
      const result = xwechat.addMessage({
        username: body.session_id || body.username,
        content: body.content,
        isSent: side !== "other",
        createTime: body.create_time ?? body.createTime,
      });
      return sendJson(res, result ? 200 : 400, result ? { ...result, committed: true, inserted_message: result.message } : { status: "error" });
    }
    if (pathname === "/api/chat/messages/delete" && req.method === "POST") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, xwechat.deleteMessage(body.message_id || body.messageId || body.id));
    }
    if (pathname === "/api/chat/edits/reset_message" && req.method === "POST") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, xwechat.resetMessage(body.message_id || body.messageId || body.id));
    }
    if (pathname === "/api/chat/edits/reset_session" && req.method === "POST") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, xwechat.resetSession(body.session_id || body.username));
    }
    if (pathname === "/api/chat/edits/sessions") {
      return sendJson(res, 200, xwechat.listEditedSessions());
    }
    if (pathname === "/api/chat/edits/messages") {
      return sendJson(res, 200, xwechat.listEditedMessages(url.searchParams.get("session_id") || url.searchParams.get("username") || ""));
    }
    if (pathname === "/api/chat/edits/message_status") {
      const sid = url.searchParams.get("session_id") || url.searchParams.get("username") || "";
      const list = xwechat.listEditedMessages(sid).messages;
      return sendJson(res, 200, { status: "success", editedIds: list.map((m) => m.messageId) });
    }
    if (pathname === "/api/chat/messages/flip_direction" && req.method === "POST") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, xwechat.flipDirection({
        sessionId: body.session_id || body.username,
        messageId: body.message_id || body.messageId || body.id,
        currentIsSent: body.is_sent ?? body.isSent,
      }));
    }
    if (pathname === "/api/chat/messages/repair_sender" && req.method === "POST") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, xwechat.repairSender({
        sessionId: body.session_id || body.username,
        messageId: body.message_id || body.messageId || body.id,
      }));
    }
    if (pathname === "/api/chat/media/image") {
      try {
        const username = url.searchParams.get("username") || "";
        const md5 = url.searchParams.get("md5") || url.searchParams.get("file_id") || "";
        const serverId = url.searchParams.get("server_id") || "";
        const filePath = url.searchParams.get("path") || "";
        const img = xwechat.findAndDecryptImage({ username, md5, serverId, filePath });
        if (!img) return sendJson(res, 404, { error: "Image not found" });
        res.writeHead(200, {
          "Content-Type": img.mimeType,
          "Cache-Control": "public, max-age=3600",
        });
        res.end(img.buffer);
        return;
      } catch (err) {
        return sendJson(res, 500, { error: String(err.message || err) });
      }
    }
    if (pathname === "/api/chat/media/video" || pathname === "/api/chat/media/video_thumb") {
      const isThumb = pathname === "/api/chat/media/video_thumb";
      const username = url.searchParams.get("username") || "";
      const md5 = url.searchParams.get("md5") || url.searchParams.get("file_id") || "";
      const serverId = url.searchParams.get("server_id") || "";
      const filePath = xwechat.findVideoFile({ username, md5, serverId, thumb: isThumb });
      if (!filePath) return sendJson(res, 404, { error: isThumb ? "Video thumb not found" : "Video not found" });
      const stat = fs.statSync(filePath);
      const ct = isThumb ? "image/jpeg" : "video/mp4";
      const range = req.headers.range;
      if (!isThumb && range) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
          res.writeHead(206, {
            "Content-Type": ct,
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes ${start}-${end}/${stat.size}`,
            "Content-Length": end - start + 1,
          });
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
      }
      res.writeHead(200, {
        "Content-Type": ct,
        "Content-Length": stat.size,
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }
    if (pathname === "/api/chat/media/emoji") {
      const targetUrl = url.searchParams.get("url") || "";
      if (!/^https?:\/\//i.test(targetUrl)) {
        return sendJson(res, 404, { error: "Missing emoji url" });
      }
      try {
        const upstream = await fetch(targetUrl);
        if (!upstream.ok) return sendJson(res, 404, { error: "Upstream emoji unavailable" });
        const ct = upstream.headers.get("content-type") || "image/gif";
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(200, { "Content-Type": ct, "Cache-Control": "public, max-age=86400" });
        res.end(buf);
        return;
      } catch (err) {
        return sendJson(res, 502, { error: String(err?.message || err) });
      }
    }
    if (
      (pathname === "/api/chat/actions/send-text" ||
        pathname === "/api/chat/actions/send-quote" ||
        pathname === "/api/chat/actions/send-at") &&
      req.method === "POST"
    ) {
      const body = await readJsonBody(req);
      const targetUser = String(body.recipient || body.room || body.username || body.session_id || body.to || "").trim();
      let text = String(body.text || body.content || body.message || "").trim();
      if (pathname === "/api/chat/actions/send-at") {
        const names = Array.isArray(body.memberDisplayNames)
          ? body.memberDisplayNames
          : body.mention?.displayName
            ? [body.mention.displayName]
            : [];
        if (names.length) text = `${names.map((n) => `@${n}`).join(" ")} ${text}`.trim();
      }
      if (!targetUser || !text) {
        return sendJson(res, 400, { status: "error", message: "缺少接收方或消息内容" });
      }
      const targetName = xwechat.resolveDisplayName(targetUser);
      const result = await dispatchTextSend({
        targetUser,
        targetName,
        text,
        sendViaWeChatDesktop,
        addLocalMessage: (payload) => xwechat.addMessage(payload),
      });
      if (!result.ok) return sendJson(res, 503, result);
      broadcastEvent("message_added", result.message);
      return sendJson(res, 200, result);
    }
    if (pathname === "/api/chat/actions/forward" && req.method === "POST") {
      const body = await readJsonBody(req);
      const recipients = Array.isArray(body.recipients) ? body.recipients : [body.recipient || body.username].filter(Boolean);
      const text = String(body.text || body.content || "[转发消息]").trim();
      const items = [];
      for (let i = 0; i < recipients.length; i += 1) {
        const r = String(recipients[i]);
        const resItem = await dispatchTextSend({
          targetUser: r,
          targetName: xwechat.resolveDisplayName(r),
          text,
          sendViaWeChatDesktop,
          addLocalMessage: (payload) => xwechat.addMessage(payload),
        });
        items.push({
          sourceIndex: i,
          recipient: r,
          serverResponseAccepted: resItem.ok,
          actionAttempted: true,
          outcomeUnknown: false,
          status: resItem.ok ? "server_response_accepted" : "failed",
        });
      }
      return sendJson(res, 200, { status: "call_completed", ok: true, result: { items } });
    }
    if (pathname === "/api/chat/avatar") {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="12" fill="#047857"/><text x="32" y="39" font-size="24" text-anchor="middle" fill="#fff" font-family="sans-serif">微</text></svg>`;
      res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" });
      res.end(svg);
      return;
    }
    if (pathname === "/api/wrapped/annual/meta") {
      return sendJson(res, 200, { status: "success", years: [2026, 2025, 2024], defaultYear: 2026, account: xwechat.config.account });
    }
    if (pathname === "/api/wrapped/annual") {
      const year = Number(url.searchParams.get("year") || 2026);
      return sendJson(res, 200, xwechat.getWrappedAnnual(year));
    }
    if (pathname === "/api/automation/scheduled-messages") {
      if (req.method === "GET") return sendJson(res, 200, { status: "success", tasks: store.getScheduledTasks() });
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { status: "success", task: store.addScheduledTask(body) });
      }
    }
    if (pathname === "/api/chat/auto-reply") {
      if (req.method === "GET") return sendJson(res, 200, { status: "success", rules: store.getAutomationRules() });
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { status: "success", rule: store.addAutomationRule(body) });
      }
    }
    if (pathname === "/api/chat/realtime/status") {
      const avail = xwechat.isAvailable();
      return sendJson(res, 200, {
        status: "success",
        available: avail,
        realtime_available: avail,
        native_present: true,
        key_present: Boolean(xwechat.config.dbKeyHex),
        db_storage_dir: xwechat.config.dbStorageDir,
        session_db_path: path.join(xwechat.config.dbStorageDir, "session", "session.db"),
        snapshot_preferred: false,
        retry_after_seconds: 0,
        enabled: avail,
        connected: avail,
        hasDbStorage: avail,
        dbStoragePath: xwechat.config.dbStorageDir,
        mode: "realtime",
      });
    }
    if (pathname === "/api/chat/realtime/sync" || pathname === "/api/chat/realtime/sync_all") {
      return sendJson(res, 200, xwechat.syncRealtime());
    }
    if (pathname === "/api/advanced/pc/status") {
      return sendJson(res, 200, {
        status: 0,
        provider: "pc",
        connectionMode: "official",
        account: xwechat.config.account,
        wechatAccount: xwechat.config.account,
        ready: true,
        message: "ok",
        verificationTier: "session_authenticated",
        actionAttempted: false,
        supportedTools: [
          "wechat_chat_set_unread",
          "wechat_chat_set_mute",
          "wechat_pat",
          "wechat_send_text",
          "wechat_send_quote",
          "wechat_revoke_message",
          "wechat_contact_list_labels",
          "wechat_contact_set_remark",
          "wechat_group_list_members",
        ],
      });
    }
    if (pathname === "/api/advanced/hook/call" && req.method === "POST") {
      const body = await readJsonBody(req);
      const toolName = String(body.name || "").trim();
      const args = body.arguments || {};
      const opId = `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.padEnd(32, "0").slice(0, 32);
      let resultPayload = { ok: true };

      if (toolName.includes("unread") || toolName.includes("read_state")) {
        const sess = String(args.session || args.username || args.recipient || "").trim();
        const unread = args.unread === true;
        xwechat.setSessionState(sess, { unreadCount: unread ? 1 : 0, manualUnread: unread });
        resultPayload = { session: sess, unread, unreadCount: unread ? 1 : 0 };
      } else if (toolName.includes("mute")) {
        const sess = String(args.session || args.username || args.recipient || "").trim();
        const muted = args.muted !== false;
        xwechat.setSessionState(sess, { muted });
        resultPayload = { session: sess, muted };
      } else if (toolName === "wechat_pat") {
        const sess = String(args.session || args.recipient || "").trim();
        if (sess) xwechat.addMessage({ username: sess, content: `拍了拍 ${args.recipient || sess}`, isSent: true });
        resultPayload = { patted: true };
      }

      return sendJson(res, 200, {
        status: "call_completed",
        ok: true,
        provider: "pc",
        name: toolName,
        operationId: opId,
        nativeStatus: 0,
        actionAttempted: true,
        outcomeUnknown: false,
        verificationTier: "server_response_accepted",
        result: resultPayload,
      });
    }
    if (pathname === "/api/admin/wechat-read-state-sync") {
      return sendJson(res, 200, { status: "success", enabled: true });
    }
    if (pathname === "/api/admin/auto-download-media") {
      return sendJson(res, 200, { status: "success", enabled: true });
    }
    if (pathname === "/api/chat/notifications/muted") {
      return sendJson(res, 200, { status: "success", usernames: xwechat.getMutedSessions() });
    }
    if (pathname === "/api/chat/group_members") {
      const room = url.searchParams.get("username") || url.searchParams.get("session_id") || "";
      return sendJson(res, 200, { status: "success", members: xwechat.getGroupMembers(room) });
    }
    if (pathname === "/api/chat/quick-replies") {
      return sendJson(res, 200, { status: "success", groups: [], items: [], settings: { enabled: true } });
    }
    if (pathname === "/api/chat/actions/revoke" && req.method === "POST") {
      const body = await readJsonBody(req);
      xwechat.deleteMessage(body.message_id || body.messageId || body.id);
      return sendJson(res, 200, { status: "call_completed", ok: true, nativeStatus: 0, outcomeUnknown: false });
    }
    if (pathname === "/api/chat/actions/delete-chat" && req.method === "POST") {
      return sendJson(res, 200, { status: "call_completed", ok: true, nativeStatus: 0 });
    }
    if (pathname === "/api/chat/exports" && req.method === "POST") {
      const body = await readJsonBody(req);
      const usernames = Array.isArray(body.usernames) ? body.usernames : [];
      const exported = usernames.map((u) => xwechat.getMessages({ username: u, limit: 500, offset: 0 }));
      return sendJson(res, 200, { status: "success", count: exported.length, items: exported });
    }

    // --- wuuud AI Page Compatibility Endpoints ---
    if (pathname === "/api/ai/settings") {
      return sendJson(res, 200, {
        status: "success",
        default_profile_id: "local-default",
        profiles: [
          {
            id: "local-default",
            name: "本地工作台模型",
            provider: "openai",
            base_url: "https://api.openai.com/v1",
            model: "gpt-4o-mini",
            enabled: true,
            is_default: true,
          },
        ],
      });
    }
    if (pathname.startsWith("/api/ai/profiles/") && pathname.endsWith("/models")) {
      return sendJson(res, 200, {
        status: "success",
        models: [
          { id: "gpt-4o-mini", name: "gpt-4o-mini" },
          { id: "local-rule", name: "本地规则引擎" },
        ],
      });
    }
    if (pathname === "/api/ai/agent/threads") {
      if (req.method === "GET") {
        return sendJson(res, 200, aiThreads);
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const thread = {
          id: `thr_${Date.now()}`,
          title: String(body.title || "新对话"),
          account: xwechat.config.account,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          messages: [],
        };
        aiThreads.unshift(thread);
        return sendJson(res, 200, thread);
      }
    }
    if (pathname.startsWith("/api/ai/agent/threads/")) {
      const parts = pathname.split("/").filter(Boolean);
      const threadId = parts[4];
      const thread = aiThreads.find((t) => t.id === threadId);
      if (parts[5] === "messages" && req.method === "POST") {
        const body = await readJsonBody(req);
        const prompt = String(body.content || body.message || body.prompt || "");
        const reply = {
          id: `aimsg_${Date.now()}`,
          role: "assistant",
          content: `【本地 AI 工作台】已收到提问：“${prompt}”。当前已连接本地微信库（账号 ${xwechat.config.account}），可在设置中填入 OpenAI 兼容 Key 启用远程大模型推理。`,
          created_at: new Date().toISOString(),
        };
        if (thread) {
          thread.messages.push({ id: `umsg_${Date.now()}`, role: "user", content: prompt, created_at: new Date().toISOString() });
          thread.messages.push(reply);
          thread.updated_at = new Date().toISOString();
        }
        return sendJson(res, 200, { status: "success", message: reply });
      }
      return sendJson(res, 200, thread || { id: threadId, title: "新对话", messages: [] });
    }

    if (pathname === "/openapi.json") {
      sendJson(res, 200, buildOpenApiSpec(port));
      return;
    }

    if (pathname === "/docs" || pathname === "/api-docs") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(buildDocsHtml(port));
      return;
    }

    if (pathname === "/mcp" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        sendJson(res, 200, handleMcp(body));
      } catch (err) {
        sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: String(err.message || err) } });
      }
      return;
    }

    if (pathname === "/api/accounts") {
      sendJson(res, 200, { accounts: store.getAccounts() });
      return;
    }

    if (pathname === "/api/contacts") {
      sendJson(res, 200, { contacts: store.getContacts(url.searchParams.get("account") || "") });
      return;
    }

    if (pathname === "/api/chats") {
      sendJson(res, 200, { chats: store.getChats(url.searchParams.get("account") || "") });
      return;
    }

    if (pathname === "/api/messages") {
      const account = url.searchParams.get("account") || "";
      const chatId = url.searchParams.get("chatId") || "";
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 100)));
      const offset = Math.max(0, Number(url.searchParams.get("offset") || 0));
      sendJson(res, 200, store.getMessages({ account, chatId, limit, offset }));
      return;
    }

    if (pathname === "/api/stats/wrapped") {
      sendJson(res, 200, store.getWrappedStats(url.searchParams.get("account") || ""));
      return;
    }

    if (pathname === "/api/export") {
      const chatId = url.searchParams.get("chatId") || "";
      const format = url.searchParams.get("format") || "md";
      const exported = store.exportChat(chatId, format);
      if (!exported) {
        sendJson(res, 404, { error: "Chat not found" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": exported.contentType,
        "Content-Disposition": `attachment; filename="${exported.filename}"`,
      });
      res.end(exported.content);
      return;
    }

    if (pathname === "/api/import" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const result = store.importArchive(body);
        broadcastEvent("archive_imported", result);
        sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err.message || err) });
      }
      return;
    }

    if (pathname === "/api/messages/send" && req.method === "POST") {
      const body = await readJsonBody(req);
      const msg = store.sendMessage(body);
      if (!msg) return sendJson(res, 404, { ok: false, error: "Chat not found" });
      broadcastEvent("message_added", msg);
      return sendJson(res, 200, { ok: true, message: msg });
    }

    if (pathname === "/api/messages/edit" && req.method === "POST") {
      const body = await readJsonBody(req);
      const msg = store.editMessage(body.id, body);
      if (!msg) return sendJson(res, 404, { ok: false, error: "Message not found" });
      broadcastEvent("message_updated", msg);
      return sendJson(res, 200, { ok: true, message: msg });
    }

    if (pathname === "/api/messages/batch-edit" && req.method === "POST") {
      const body = await readJsonBody(req);
      const updated = store.batchEditMessages(body.ids || [], body.patch || {});
      broadcastEvent("messages_batch_updated", { count: updated.length });
      return sendJson(res, 200, { ok: true, count: updated.length, messages: updated });
    }

    if (pathname === "/api/messages/restore" && req.method === "POST") {
      const body = await readJsonBody(req);
      const msg = store.restoreMessage(body.id);
      if (!msg) return sendJson(res, 404, { ok: false, error: "No snapshot to restore" });
      broadcastEvent("message_updated", msg);
      return sendJson(res, 200, { ok: true, message: msg });
    }

    if (pathname === "/api/messages/backfill" && req.method === "POST") {
      const body = await readJsonBody(req);
      const msg = store.backfillMessage(body);
      if (!msg) return sendJson(res, 404, { ok: false, error: "Chat not found" });
      broadcastEvent("message_added", msg);
      return sendJson(res, 200, { ok: true, message: msg });
    }

    if (pathname === "/api/messages/delete" && req.method === "POST") {
      const body = await readJsonBody(req);
      const ok = store.deleteMessage(body.id);
      if (ok) broadcastEvent("message_deleted", { id: body.id });
      return sendJson(res, ok ? 200 : 404, { ok });
    }

    if (pathname === "/api/scheduled") {
      if (req.method === "GET") {
        return sendJson(res, 200, { tasks: store.getScheduledTasks(url.searchParams.get("account") || "") });
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const task = store.addScheduledTask(body);
        return sendJson(res, 200, { ok: true, task });
      }
      if (req.method === "DELETE") {
        const id = url.searchParams.get("id") || "";
        return sendJson(res, 200, { ok: store.deleteScheduledTask(id) });
      }
    }

    if (pathname === "/api/automation/rules") {
      if (req.method === "GET") {
        return sendJson(res, 200, { rules: store.getAutomationRules(url.searchParams.get("account") || "") });
      }
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const rule = store.addAutomationRule(body);
        return sendJson(res, 200, { ok: true, rule });
      }
      if (req.method === "DELETE") {
        const id = url.searchParams.get("id") || "";
        return sendJson(res, 200, { ok: store.deleteAutomationRule(id) });
      }
    }

    if (pathname === "/api/wechat-db/inspect" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const info = inspectWeChatDb({
          dbPath: body.dbPath,
          keyHex: body.keyHex,
          cipherVersion: body.cipherVersion || "auto",
          cacheDir: dbCacheDir,
        });
        return sendJson(res, 200, info);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: String(err.message || err) });
      }
    }

    if (pathname === "/api/wechat-db/sync" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const extracted = extractWeChatMessages({
          dbPath: body.dbPath,
          keyHex: body.keyHex,
          cipherVersion: body.cipherVersion || "auto",
          cacheDir: dbCacheDir,
          limit: body.limit || 500,
        });
        const imported = store.importArchive({
          account: body.account,
          chats: extracted.chats,
          messages: extracted.messages,
        });
        broadcastEvent("archive_imported", imported);
        return sendJson(res, 200, {
          ok: true,
          format: extracted.format,
          decrypted: extracted.decrypted,
          ...imported,
        });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: String(err.message || err) });
      }
    }

    if (pathname === "/api/ai/chat" && req.method === "POST") {
      const body = await readJsonBody(req);
      const prompt = String(body.prompt || "").trim();
      const apiKey = String(body.apiKey || "").trim();
      const baseUrl = String(body.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
      const model = String(body.model || "gpt-4o-mini");

      if (apiKey) {
        try {
          const aiRes = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              messages: [
                { role: "system", content: "你是微信本地数据工作台的 AI 助手，擅长总结聊天记录与起草回复。" },
                { role: "user", content: prompt },
              ],
            }),
          });
          const aiJson = await aiRes.json();
          const reply = aiJson?.choices?.[0]?.message?.content || JSON.stringify(aiJson);
          return sendJson(res, 200, { ok: true, source: "remote-llm", reply });
        } catch (err) {
          return sendJson(res, 502, { ok: false, error: `AI 接口调用失败: ${err.message}` });
        }
      }

      // Local rule-based smart fallback when no API key is configured
      const rules = store.getAutomationRules(body.account || "");
      const matched = rules.find((r) => r.enabled && r.keyword && prompt.includes(r.keyword));
      const reply = matched
        ? matched.replyTemplate
        : `【本地 AI 摘要/建议回复】已收到请求：“${prompt.slice(0, 80)}”。当前未配置外部 API Key，可在“自动化与 AI”面板填入 OpenAI 兼容接口地址与 Key 启用大模型推理。`;
      return sendJson(res, 200, { ok: true, source: "local-rule", reply });
    }

    if (pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "Access-Control-Allow-Origin": "*",
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, time: new Date().toISOString() })}\n\n`);
      sseClients.add(res);
      const timer = setInterval(() => {
        try {
          res.write(`: heartbeat ${Date.now()}\n\n`);
        } catch {
          clearInterval(timer);
          sseClients.delete(res);
        }
      }, 15_000);
      req.on("close", () => {
        clearInterval(timer);
        sseClients.delete(res);
      });
      return;
    }

    // Unhandled /api/* endpoints return JSON 404 instead of HTML SPA shell
    if (pathname.startsWith("/api/")) {
      console.log(`[wuuud-reimpl] 404 ${req.method} ${pathname}`);
      return sendJson(res, 404, { status: "error", error: `Not implemented: ${req.method} ${pathname}` });
    }

    // Redirect landing page & blocked routes directly to /chat when serving wuuud Nuxt UI
    const isLite = pathname === "/lite" || pathname.startsWith("/lite/");
    const usingWuuudNuxt = !isLite && resolvedUiDir !== LITE_UI_DIR;
    if (
      usingWuuudNuxt &&
      (pathname === "/" || BLOCKED_UI_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)))
    ) {
      res.writeHead(302, { Location: "/chat" });
      res.end();
      return;
    }

    // Static UI hosting (serves original wuuud Nuxt UI when available, or /lite for lightweight UI)
    const baseUiDir = isLite ? LITE_UI_DIR : resolvedUiDir;
    const rawRel = isLite ? pathname.replace(/^\/lite\/?/, "") : pathname.replace(/^\/+/, "");
    const relPath = rawRel || "index.html";
    let safePath = path.normalize(path.join(baseUiDir, relPath));
    if (!safePath.startsWith(baseUiDir)) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }
    const spaFallback = usingWuuudNuxt && fs.existsSync(path.join(baseUiDir, "200.html"))
      ? path.join(baseUiDir, "200.html")
      : path.join(baseUiDir, "index.html");
    let targetFile = spaFallback;
    if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
      targetFile = safePath;
    } else if (fs.existsSync(path.join(safePath, "index.html"))) {
      targetFile = path.join(safePath, "index.html");
    }
    const ext = path.extname(targetFile);
    if (usingWuuudNuxt && ext === ".html") {
      const html = fs.readFileSync(targetFile, "utf8");
      const patched = html.includes("</head>") ? html.replace("</head>", `${CLEAN_UI_INJECT}</head>`) : `${html}${CLEAN_UI_INJECT}`;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(patched);
      return;
    }
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    fs.createReadStream(targetFile).pipe(res);
  }

  server.on("close", () => {
    clearInterval(schedulerTimer);
    xwechat.closeAll();
  });

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { port } = parseArgs(process.argv.slice(2));
  const server = createAppServer({ port });
  server.listen(port, "127.0.0.1", () => {
    console.log(`[wuuud-reimpl] Backend listening on http://127.0.0.1:${port}`);
  });
}
