import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { createAppServer } from "../backend/server.mjs";
import { encryptSqliteBufferForTest } from "../backend/wechat-db.mjs";

const require = createRequire(import.meta.url);
const {
  createAppWindowRegistry,
  initialAccountArgument,
  normalizeWindowAccount,
  secondInstanceAction,
} = require("../electron/app-windows.cjs");

test("app-windows registry and account normalization", () => {
  assert.equal(normalizeWindowAccount("  wxid_123  "), "wxid_123");
  assert.equal(normalizeWindowAccount("bad\naccount"), "");
  assert.equal(initialAccountArgument("alice lin"), "--wcda-window-account=alice%20lin");

  const registry = createAppWindowRegistry();
  const win1 = { webContents: { id: 1 }, isDestroyed: () => false, isVisible: () => true };
  const win2 = { webContents: { id: 2 }, isDestroyed: () => false, isVisible: () => true };

  registry.add(win1);
  registry.add(win2);
  assert.equal(registry.count(), 2);
  assert.equal(registry.loginScope(win1), "");
  assert.ok(registry.loginScope(win2).length > 10);
  assert.equal(registry.primary(), win2);

  registry.focus(win1);
  assert.equal(registry.primary(), win1);
  assert.equal(secondInstanceAction({ windows: [win1], launching: false }), "open-new");
  assert.equal(secondInstanceAction({ windows: [win1], launching: true }), "show");
});

test("backend HTTP, OpenAPI, MCP, and import/export endpoints", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "wuuud-reimpl-test-"));
  const server = createAppServer({ port: 0, dataDir: tempDir });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // 1. Health check
  const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
  assert.equal(health.status, "healthy");
  assert.equal(health.service, "微信解密工具");

  // 2. OpenAPI & Docs
  const openapi = await fetch(`${baseUrl}/openapi.json`).then((r) => r.json());
  assert.equal(openapi.openapi, "3.0.3");
  assert.ok(openapi.paths["/mcp"]);

  const docsRes = await fetch(`${baseUrl}/docs`);
  assert.equal(docsRes.status, 200);

  // 3. Accounts, chats, messages, wrapped
  const accounts = await fetch(`${baseUrl}/api/accounts`).then((r) => r.json());
  assert.ok(accounts.accounts.length >= 2);

  const wrapped = await fetch(`${baseUrl}/api/stats/wrapped`).then((r) => r.json());
  assert.ok(wrapped.totalMessages > 0);

  // 4. MCP JSON-RPC 2.0
  const mcpList = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  }).then((r) => r.json());
  assert.ok(mcpList.result.tools.some((tool) => tool.name === "wechat_export_chat"));

  const mcpCall = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "wechat_export_chat", arguments: { chatId: "chat_chen", format: "md" } },
    }),
  }).then((r) => r.json());
  assert.ok(mcpCall.result.content[0].text.includes("陈默"));

  // 5. Import & Export
  const imp = await fetch(`${baseUrl}/api/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chats: [{ id: "chat_test_imp", title: "导入测试群" }],
      messages: [{ chatId: "chat_test_imp", senderName: "Tester", content: "Imported ok" }],
    }),
  }).then((r) => r.json());
  assert.equal(imp.ok, true);
  assert.equal(imp.importedChats, 1);
  assert.equal(imp.importedMessages, 1);

  const expMd = await fetch(`${baseUrl}/api/export?chatId=chat_test_imp&format=md`).then((r) => r.text());
  assert.ok(expMd.includes("导入测试群"));
  assert.ok(expMd.includes("Imported ok"));

  // 6. Send, Edit, Restore, Backfill, Scheduled, AI
  const sent = await fetch(`${baseUrl}/api/messages/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatId: "chat_test_imp", content: "Original text" }),
  }).then((r) => r.json());
  assert.equal(sent.ok, true);

  const edited = await fetch(`${baseUrl}/api/messages/edit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: sent.message.id, content: "Edited text" }),
  }).then((r) => r.json());
  assert.equal(edited.message.content, "Edited text");

  const restored = await fetch(`${baseUrl}/api/messages/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: sent.message.id }),
  }).then((r) => r.json());
  assert.equal(restored.message.content, "Original text");

  const backfilled = await fetch(`${baseUrl}/api/messages/backfill`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatId: "chat_test_imp", senderName: "History", content: "Backfilled msg" }),
  }).then((r) => r.json());
  assert.equal(backfilled.ok, true);

  const sched = await fetch(`${baseUrl}/api/scheduled`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chatId: "chat_test_imp", content: "Future msg", sendAt: "2026-12-31T00:00:00Z" }),
  }).then((r) => r.json());
  assert.equal(sched.ok, true);

  const ai = await fetch(`${baseUrl}/api/ai/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "文档在哪里" }),
  }).then((r) => r.json());
  assert.equal(ai.ok, true);
  assert.ok(ai.reply.includes("10392/docs"));

  // 7. SQLCipher 4 encrypted WeChat DB inspect & sync using 64-hex key
  const plainDbPath = path.join(tempDir, "sample-msg.sqlite");
  const encDbPath = path.join(tempDir, "MSG0.db");
  // Initialize a 4096-byte page SQLite DB and set SQLite header byte 20 (reserved bytes = 80) just like SQLCipher 4
  {
    const initDb = new DatabaseSync(plainDbPath);
    initDb.exec("PRAGMA page_size = 4096; CREATE TABLE _init(x); DROP TABLE _init; VACUUM;");
    initDb.close();
    const hdrBuf = fs.readFileSync(plainDbPath);
    hdrBuf[20] = 80;
    hdrBuf.writeUInt16BE(4096 - 80, 105);
    fs.writeFileSync(plainDbPath, hdrBuf);
  }
  const db = new DatabaseSync(plainDbPath);
  db.exec(`
    CREATE TABLE MSG (
      localId INTEGER PRIMARY KEY,
      MsgSvrID TEXT,
      Type INTEGER,
      IsSender INTEGER,
      CreateTime INTEGER,
      StrTalker TEXT,
      StrContent TEXT
    );
    INSERT INTO MSG VALUES (1, 'svr_9001', 1, 0, 1765862400, 'wxid_real_friend', '来自加密 SQLCipher4 数据库的真实消息');
  `);
  db.close();

  const testKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const encryptedBuf = encryptSqliteBufferForTest(fs.readFileSync(plainDbPath), testKey, "sqlcipher4");
  fs.writeFileSync(encDbPath, encryptedBuf);

  const inspectRes = await fetch(`${baseUrl}/api/wechat-db/inspect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dbPath: encDbPath, keyHex: testKey, cipherVersion: "auto" }),
  }).then((r) => r.json());
  assert.equal(inspectRes.ok, true);
  assert.equal(inspectRes.format, "sqlcipher4");
  assert.equal(inspectRes.schemaType, "wechat-3.x-msg");
  assert.equal(inspectRes.estimatedMessages, 1);

  const syncRes = await fetch(`${baseUrl}/api/wechat-db/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dbPath: encDbPath, keyHex: testKey, cipherVersion: "auto" }),
  }).then((r) => r.json());
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.importedChats, 1);
  assert.equal(syncRes.importedMessages, 1);

  const syncedMsgs = await fetch(`${baseUrl}/api/messages?chatId=wxdb_wxid_real_friend`).then((r) => r.json());
  assert.equal(syncedMsgs.items.length, 1);
  assert.equal(syncedMsgs.items[0].content, "来自加密 SQLCipher4 数据库的真实消息");

  // 8. Edits manager & Send mode toggle
  const editRes = await fetch(`${baseUrl}/api/chat/messages/edit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: "filehelper", message_id: "90001", content: "修改后的文本" }),
  }).then((r) => r.json());
  assert.equal(editRes.committed, true);
  assert.equal(editRes.edit.content, "修改后的文本");

  const editedSessions = await fetch(`${baseUrl}/api/chat/edits/sessions`).then((r) => r.json());
  assert.ok(editedSessions.sessions.some((s) => s.sessionId === "filehelper"));

  const modeRes = await fetch(`${baseUrl}/api/chat/send-mode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "local" }),
  }).then((r) => r.json());
  assert.equal(modeRes.mode, "local");

  const localSend = await fetch(`${baseUrl}/api/chat/actions/send-text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "filehelper", text: "本地模式测试消息" }),
  }).then((r) => r.json());
  assert.equal(localSend.status, "call_completed");
  assert.equal(localSend.mode, "local");

  // Restore default uia mode
  await fetch(`${baseUrl}/api/chat/send-mode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "uia" }),
  });
});
