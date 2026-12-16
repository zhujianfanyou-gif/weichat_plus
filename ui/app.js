const desktop = window.wechatDesktop || null;

const state = {
  accounts: [],
  activeAccount: desktop?.initialAccount || "",
  chats: [],
  activeChatId: "",
  messages: [],
  contacts: [],
  wrapped: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

async function api(path, options = {}) {
  const res = await fetch(path, options);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

async function checkHealth() {
  const badge = $("#health-badge");
  try {
    const data = await api("/api/health");
    if (data.status === "healthy") {
      badge.textContent = `${data.service} · 在线`;
      badge.className = "badge badge-health ok";
    }
  } catch {
    badge.textContent = "后端离线";
    badge.className = "badge badge-health err";
  }
}

async function loadAccounts() {
  const data = await api("/api/accounts");
  state.accounts = data.accounts || [];
  const select = $("#account-select");
  select.innerHTML = "";
  for (const acc of state.accounts) {
    const opt = document.createElement("option");
    opt.value = acc.id;
    opt.textContent = `${acc.nickname} (${acc.alias})`;
    select.appendChild(opt);
  }
  if (!state.activeAccount && state.accounts[0]) {
    state.activeAccount = state.accounts[0].id;
  }
  select.value = state.activeAccount;
}

async function loadAccountData() {
  const q = state.activeAccount ? `?account=${encodeURIComponent(state.activeAccount)}` : "";
  const [chatsRes, contactsRes, wrappedRes, schedRes] = await Promise.all([
    api(`/api/chats${q}`),
    api(`/api/contacts${q}`),
    api(`/api/stats/wrapped${q}`),
    api(`/api/scheduled${q}`),
  ]);
  state.chats = chatsRes.chats || [];
  state.contacts = contactsRes.contacts || [];
  state.wrapped = wrappedRes;
  state.scheduled = schedRes.tasks || [];

  renderChats();
  renderContacts();
  renderWrapped();
  renderScheduled();

  if (state.chats.length > 0) {
    await selectChat(state.chats[0].id);
  } else {
    state.activeChatId = "";
    state.messages = [];
    renderMessages();
  }
}

function renderChats() {
  const filter = ($("#chat-filter").value || "").trim().toLowerCase();
  const list = $("#chat-list");
  list.innerHTML = "";

  const filtered = state.chats.filter((c) => c.title.toLowerCase().includes(filter));
  for (const chat of filtered) {
    const el = document.createElement("div");
    el.className = `chat-item ${chat.id === state.activeChatId ? "active" : ""}`;
    el.innerHTML = `
      <div class="chat-item-top">
        <span class="chat-title">${escapeHtml(chat.title)}</span>
        <span class="chat-time">${escapeHtml(formatTime(chat.lastTime))}</span>
      </div>
      <div class="chat-preview">${escapeHtml(chat.lastMessage)}</div>
    `;
    el.addEventListener("click", () => selectChat(chat.id));
    list.appendChild(el);
  }
}

async function selectChat(chatId) {
  state.activeChatId = chatId;
  renderChats();
  const chat = state.chats.find((c) => c.id === chatId);
  $("#active-chat-title").textContent = chat ? chat.title : "请选择会话";
  $("#active-chat-meta").textContent = chat ? `会话 ID: ${chat.id}` : "";
  const res = await api(`/api/messages?chatId=${encodeURIComponent(chatId)}`);
  state.messages = res.items || [];
  renderMessages();
  desktop?.notifications?.reportView({ account: state.activeAccount, chatId });
}

function renderMessages() {
  const root = $("#message-list");
  root.innerHTML = "";
  if (state.messages.length === 0) {
    root.innerHTML = `<div class="muted" style="text-align:center;margin-top:40px;">暂无消息记录</div>`;
    return;
  }
  for (const m of state.messages) {
    const row = document.createElement("div");
    row.className = `msg-row ${m.isSelf ? "self" : "other"}`;

    let bodyHtml = "";
    if (m.type === "transfer") {
      bodyHtml = `
        <div class="msg-card">
          <div style="font-size:16px;font-weight:700;">¥${escapeHtml(m.amount || "0.00")}</div>
          <div style="font-size:12px;opacity:.9;">${escapeHtml(m.statusText || "微信转账")} · ${escapeHtml(m.remark || "")}</div>
        </div>
      `;
    } else if (m.type === "file") {
      bodyHtml = `<div class="msg-bubble msg-file">📄 ${escapeHtml(m.fileName || m.content)} <span class="muted">(${escapeHtml(m.fileSize || "")})</span></div>`;
    } else {
      const quote = m.type === "quote" && m.quoteContent
        ? `<div class="msg-quote"><strong>${escapeHtml(m.quoteAuthor || "引用")}:</strong> ${escapeHtml(m.quoteContent)}</div>`
        : "";
      bodyHtml = `<div class="msg-bubble">${quote}${escapeHtml(m.content)}</div>`;
    }

    row.innerHTML = `
      <div class="msg-meta">${escapeHtml(m.senderName)} · ${escapeHtml(formatTime(m.timestamp))}${m.edited ? " (已修改)" : ""}${m.backfilled ? " (补录)" : ""}</div>
      ${bodyHtml}
      <div class="msg-actions">
        <button class="mini-btn" data-act="edit" data-id="${escapeHtml(m.id)}">编辑</button>
        ${m._original ? `<button class="mini-btn" data-act="restore" data-id="${escapeHtml(m.id)}">还原</button>` : ""}
        <button class="mini-btn" data-act="delete" data-id="${escapeHtml(m.id)}">删除</button>
      </div>
    `;
    root.appendChild(row);
  }
  root.querySelectorAll("[data-act]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      const act = btn.dataset.act;
      if (act === "edit") {
        const current = state.messages.find((x) => x.id === id);
        const nextText = window.prompt("修改消息内容：", current?.content || "");
        if (nextText !== null) {
          await api("/api/messages/edit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, content: nextText }) });
          await selectChat(state.activeChatId);
        }
      } else if (act === "restore") {
        await api("/api/messages/restore", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
        await selectChat(state.activeChatId);
      } else if (act === "delete") {
        await api("/api/messages/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
        await selectChat(state.activeChatId);
      }
    });
  });
  root.scrollTop = root.scrollHeight;
}

function renderScheduled() {
  const select = $("#sched-chat-select");
  if (select) {
    select.innerHTML = state.chats.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.title)}</option>`).join("");
  }
  const list = $("#sched-list");
  if (!list) return;
  const tasks = state.scheduled || [];
  list.innerHTML = tasks.length
    ? tasks.map((t) => `<div style="padding:8px 0;border-bottom:1px solid var(--border);"><strong>[${escapeHtml(t.status)}]</strong> ${escapeHtml(t.content)}<div class="muted">${escapeHtml(formatTime(t.sendAt))}</div></div>`).join("")
    : "暂无定时任务";
}

function renderContacts() {
  const filter = ($("#contact-filter").value || "").trim().toLowerCase();
  const root = $("#contact-grid");
  root.innerHTML = "";
  const list = state.contacts.filter(
    (c) =>
      c.name.toLowerCase().includes(filter) ||
      c.remark.toLowerCase().includes(filter) ||
      c.wxid.toLowerCase().includes(filter)
  );
  for (const c of list) {
    const card = document.createElement("div");
    card.className = "card";
    const tags = (c.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("");
    card.innerHTML = `
      <h3>${escapeHtml(c.remark || c.name)}</h3>
      <div class="muted">微信号: ${escapeHtml(c.wxid)}</div>
      <div class="muted">地区: ${escapeHtml(c.region || "未知")}</div>
      <div>${tags}</div>
    `;
    root.appendChild(card);
  }
}

function renderWrapped() {
  const root = $("#wrapped-content");
  const w = state.wrapped;
  if (!w) return;
  const maxSender = Math.max(1, ...(w.topSenders || []).map((s) => s.count));
  const senderBars = (w.topSenders || [])
    .map(
      (s) => `
      <div class="bar-row">
        <span style="width:86px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.name)}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.round((s.count / maxSender) * 100)}%"></div></div>
        <span>${s.count}</span>
      </div>`
    )
    .join("");

  root.innerHTML = `
    <div class="card">
      <div class="muted">归档消息总数</div>
      <div class="stat-number">${w.totalMessages}</div>
      <div class="muted">发出 ${w.selfMessages} · 收到 ${w.receivedMessages}</div>
    </div>
    <div class="card">
      <div class="muted">活跃会话 / 联系人</div>
      <div class="stat-number">${w.totalChats} / ${w.totalContacts}</div>
      <div class="muted">年度统计周期：${w.year}</div>
    </div>
    <div class="card" style="grid-column: 1 / -1;">
      <h3>互动排行</h3>
      ${senderBars}
    </div>
  `;
}

async function runMcpTest() {
  const choice = $("#mcp-tool-select").value;
  let rpc;
  if (choice === "tools/list") {
    rpc = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  } else if (choice === "wechat_export_chat") {
    rpc = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: choice, arguments: { chatId: state.activeChatId || "chat_chen", format: "md" } } };
  } else {
    rpc = { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: choice, arguments: { account: state.activeAccount } } };
  }
  const res = await api("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(rpc),
  });
  $("#mcp-output").textContent = JSON.stringify(res, null, 2);
}

function wireEvents() {
  $$(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      $$(".nav-item").forEach((b) => b.classList.remove("active"));
      $$(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`#tab-${btn.dataset.tab}`)?.classList.add("active");
    });
  });

  $("#account-select").addEventListener("change", async (e) => {
    state.activeAccount = e.target.value;
    await loadAccountData();
  });

  $("#chat-filter").addEventListener("input", renderChats);
  $("#contact-filter").addEventListener("input", renderContacts);

  $("#export-md-btn").addEventListener("click", () => {
    if (state.activeChatId) window.open(`/api/export?chatId=${encodeURIComponent(state.activeChatId)}&format=md`, "_blank");
  });
  $("#export-json-btn").addEventListener("click", () => {
    if (state.activeChatId) window.open(`/api/export?chatId=${encodeURIComponent(state.activeChatId)}&format=json`, "_blank");
  });

  $("#composer-send-btn").addEventListener("click", async () => {
    const input = $("#composer-input");
    const content = input.value.trim();
    if (!content || !state.activeChatId) return;
    input.value = "";
    await api("/api/messages/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account: state.activeAccount, chatId: state.activeChatId, content }),
    });
    await selectChat(state.activeChatId);
  });
  $("#composer-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#composer-send-btn").click();
  });

  $("#backfill-msg-btn").addEventListener("click", async () => {
    if (!state.activeChatId) return;
    const content = window.prompt("输入要补录的消息内容：", "这是一条历史补录记录");
    if (!content) return;
    const senderName = window.prompt("发送人名称：", "陈默") || "陈默";
    await api("/api/messages/backfill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account: state.activeAccount, chatId: state.activeChatId, senderName, content, isSelf: false }),
    });
    await selectChat(state.activeChatId);
  });

  $("#batch-edit-btn").addEventListener("click", async () => {
    if (!state.messages.length) return;
    const suffix = window.prompt("批量为当前会话所有消息追加后缀（示例： [已归档]）：", " [已归档]");
    if (!suffix) return;
    for (const m of state.messages) {
      await api("/api/messages/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: m.id, content: m.content + suffix }),
      });
    }
    await selectChat(state.activeChatId);
  });

  $("#sched-add-btn").addEventListener("click", async () => {
    const chatId = $("#sched-chat-select").value;
    const content = $("#sched-content").value.trim();
    const rawTime = $("#sched-time").value;
    if (!chatId || !content) return;
    const sendAt = rawTime ? new Date(rawTime).toISOString() : new Date(Date.now() + 10_000).toISOString();
    await api("/api/scheduled", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account: state.activeAccount, chatId, content, sendAt }),
    });
    $("#sched-content").value = "";
    await loadAccountData();
  });

  $("#ai-run-btn").addEventListener("click", async () => {
    const prompt = $("#ai-prompt").value.trim();
    if (!prompt) return;
    $("#ai-output").textContent = "思考中...";
    const res = await api("/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        account: state.activeAccount,
        prompt,
        baseUrl: $("#ai-base-url").value.trim(),
        apiKey: $("#ai-api-key").value.trim(),
      }),
    });
    $("#ai-output").textContent = res.reply || JSON.stringify(res, null, 2);
  });

  $("#mcp-run-btn").addEventListener("click", runMcpTest);

  $("#wxdb-inspect-btn")?.addEventListener("click", async () => {
    const out = $("#wxdb-output");
    out.textContent = "正在验证密钥并解析数据库结构...";
    try {
      const res = await fetch("/api/wechat-db/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dbPath: $("#wxdb-path").value.trim(),
          keyHex: $("#wxdb-key").value.trim(),
          cipherVersion: $("#wxdb-cipher").value,
        }),
      }).then((r) => r.json());
      out.textContent = JSON.stringify(res, null, 2);
    } catch (err) {
      out.textContent = `检测失败：${err.message}`;
    }
  });

  $("#wxdb-sync-btn")?.addEventListener("click", async () => {
    const out = $("#wxdb-output");
    out.textContent = "正在解密并同步本地微信消息...";
    try {
      const res = await fetch("/api/wechat-db/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          account: state.activeAccount,
          dbPath: $("#wxdb-path").value.trim(),
          keyHex: $("#wxdb-key").value.trim(),
          cipherVersion: $("#wxdb-cipher").value,
          limit: Number($("#wxdb-limit").value || 500),
        }),
      }).then((r) => r.json());
      out.textContent = JSON.stringify(res, null, 2);
      if (res.ok) await loadAccountData();
    } catch (err) {
      out.textContent = `同步失败：${err.message}`;
    }
  });

  $("#import-json-btn").addEventListener("click", async () => {
    const status = $("#import-status");
    try {
      const payload = JSON.parse($("#import-json-input").value);
      const res = await api("/api/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account: state.activeAccount, ...payload }),
      });
      status.textContent = `导入成功：${res.importedChats} 个会话，${res.importedMessages} 条消息`;
      await loadAccountData();
    } catch (err) {
      status.textContent = `导入失败：${err.message}`;
    }
  });

  $("#theme-toggle").addEventListener("click", () => {
    const html = document.documentElement;
    const next = html.dataset.theme === "dark" ? "light" : "dark";
    html.dataset.theme = next;
    desktop?.setTitleBarTheme?.(next);
  });

  if (desktop) {
    $("#env-badge").textContent = `Electron (${desktop.platform})`;
    $("#new-window-btn").hidden = false;
    $("#new-window-btn").addEventListener("click", () => desktop.openNewWindow({ account: state.activeAccount }));
    $("#electron-actions").hidden = false;
    $("#open-output-btn").addEventListener("click", () => desktop.openOutputDir());
    $("#test-notify-btn").addEventListener("click", () => desktop.notifications.test());
    desktop.getOutputDir().then((dir) => {
      $("#runtime-info").textContent = `桌面外壳：${desktop.__brand} | 输出目录：${dir}`;
    });
  } else {
    $("#runtime-info").textContent = "当前运行在纯浏览器模式（可通过 npm start 在 Electron 中启动）。";
  }

  const sse = new EventSource("/api/events");
  sse.addEventListener("archive_imported", () => void loadAccountData());
  sse.addEventListener("scheduled_sent", () => void loadAccountData());
}

async function init() {
  wireEvents();
  await checkHealth();
  await loadAccounts();
  await loadAccountData();
}

void init();
