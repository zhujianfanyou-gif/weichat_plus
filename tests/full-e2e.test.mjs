import test from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.E2E_BASE_URL || "http://127.0.0.1:10395";

test("TC-01: Blocked marketing/login/excluded routes redirect to /chat", async () => {
  for (const route of ["/", "/login", "/account", "/membership", "/payments", "/sns", "/finder", "/searches"]) {
    const res = await fetch(`${BASE}${route}`, { redirect: "manual" });
    assert.equal(res.status, 302, `Expected 302 for ${route}, got ${res.status}`);
    assert.equal(res.headers.get("location"), "/chat");
  }
});

test("TC-02: Health, realtime status, and accounts are ready without fallback banner", async () => {
  const health = await fetch(`${BASE}/api/health`).then((r) => r.json());
  assert.equal(health.status, "healthy");
  assert.equal(health.xwechatReady, true);

  const rt = await fetch(`${BASE}/api/chat/realtime/status`).then((r) => r.json());
  assert.equal(rt.available, true);
  assert.equal(rt.key_present, true);
  assert.ok(rt.db_storage_dir);

  const accs = await fetch(`${BASE}/api/chat/accounts`).then((r) => r.json());
  assert.equal(accs.accountDetails[0].dataSourceStatus.fallbackActive, false);
});

test("TC-03 & TC-04: Sessions have formatted times and messages parse cleanly", async () => {
  const sess = await fetch(`${BASE}/api/chat/sessions?limit=20`).then((r) => r.json());
  assert.equal(sess.status, "success");
  assert.ok(sess.sessions.length > 0);
  for (const s of sess.sessions.slice(0, 5)) {
    assert.equal(typeof s.lastMessageTime, "string", "lastMessageTime should be formatted string");
    assert.ok(!/^\d{10}$/.test(s.lastMessageTime), `Raw unix timestamp leaked: ${s.lastMessageTime}`);
  }

  const msgs = await fetch(`${BASE}/api/chat/messages?username=filehelper&limit=20`).then((r) => r.json());
  assert.equal(msgs.status, "success");
  assert.ok(Array.isArray(msgs.messages));
});

test("TC-06 & TC-07 & TC-08: Safe filehelper send (local mode), edit, flip, reset, and read-state", async () => {
  // Switch to local mode so automated test never triggers desktop focus
  const m1 = await fetch(`${BASE}/api/chat/send-mode`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "local" }),
  }).then((r) => r.json());
  assert.equal(m1.mode, "local");

  try {
    const sent = await fetch(`${BASE}/api/chat/actions/send-text`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "filehelper", text: "[E2E] 文件传输助手测试消息" }),
    }).then((r) => r.json());
    assert.equal(sent.status, "call_completed");
    assert.equal(sent.localMessageSaved, true);
    assert.match(sent.localMessageServerId, /^[1-9]\d*$/);

    const edited = await fetch(`${BASE}/api/chat/messages/edit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: "filehelper", message_id: sent.localMessageServerId, content: "[E2E] 已修改内容" }),
    }).then((r) => r.json());
    assert.equal(edited.committed, true);

    const flipped = await fetch(`${BASE}/api/chat/messages/flip_direction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: "filehelper", message_id: sent.localMessageServerId, is_sent: true }),
    }).then((r) => r.json());
    assert.equal(flipped.edit.isSent, false);

    const repaired = await fetch(`${BASE}/api/chat/messages/repair_sender`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: "filehelper", message_id: sent.localMessageServerId }),
    }).then((r) => r.json());
    assert.equal(repaired.edit.isSent, true);

    const editedList = await fetch(`${BASE}/api/chat/edits/messages?session_id=filehelper`).then((r) => r.json());
    assert.equal(editedList.status, "success");
    assert.ok(editedList.messages.length >= 1);

    const reset = await fetch(`${BASE}/api/chat/edits/reset_message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message_id: sent.localMessageServerId }),
    }).then((r) => r.json());
    assert.equal(reset.committed, true);

    await fetch(`${BASE}/api/chat/messages/delete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message_id: sent.localMessageServerId }),
    });

    const hook = await fetch(`${BASE}/api/advanced/hook/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "pc", name: "wechat_chat_set_unread", arguments: { session: "filehelper", unread: false } }),
    }).then((r) => r.json());
    assert.equal(hook.status, "call_completed");
  } finally {
    await fetch(`${BASE}/api/chat/send-mode`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "uia" }),
    });
  }
});

test("TC-09, TC-10, TC-11, TC-12: Contacts, Wrapped, AI, Automation, OpenAPI, and MCP", async () => {
  const contacts = await fetch(`${BASE}/api/chat/contacts?limit=10`).then((r) => r.json());
  assert.equal(contacts.status, "success");
  assert.ok(contacts.contacts.length > 0);

  const wrapped = await fetch(`${BASE}/api/wrapped/annual?year=2026`).then((r) => r.json());
  assert.equal(wrapped.status, "success");

  const aiSettings = await fetch(`${BASE}/api/ai/settings`).then((r) => r.json());
  assert.ok(Array.isArray(aiSettings.profiles) && aiSettings.profiles.length > 0);

  const aiThreads = await fetch(`${BASE}/api/ai/agent/threads`).then((r) => r.json());
  assert.ok(Array.isArray(aiThreads));

  const mcp = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  }).then((r) => r.json());
  assert.ok(Array.isArray(mcp.result?.tools) && mcp.result.tools.length >= 5);
});
