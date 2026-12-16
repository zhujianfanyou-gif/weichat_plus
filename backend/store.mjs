import fs from "node:fs";
import path from "node:path";

const DEFAULT_STORE = {
  accounts: [
    {
      id: "wxid_demo_alice",
      nickname: "林清浅",
      alias: "alice_lin",
      avatarColor: "#07c160",
      device: "Windows Desktop",
      messageCount: 1284,
      lastSyncAt: "2026-12-16T14:00:00+08:00",
    },
    {
      id: "wxid_demo_work",
      nickname: "林清浅 (工作号)",
      alias: "alice_work",
      avatarColor: "#2563eb",
      device: "macOS Desktop",
      messageCount: 412,
      lastSyncAt: "2026-12-15T19:30:00+08:00",
    },
  ],
  contacts: [
    { id: "wxid_chen", account: "wxid_demo_alice", name: "陈默", remark: "陈默 (架构师)", wxid: "chenmo_dev", region: "上海", tags: ["技术", "同事"], isGroup: false },
    { id: "wxid_su", account: "wxid_demo_alice", name: "苏晚", remark: "苏晚", wxid: "suwan_design", region: "杭州", tags: ["设计", "好友"], isGroup: false },
    { id: "wxid_zhou", account: "wxid_demo_alice", name: "周远", remark: "周总", wxid: "zhouyuan_pm", region: "北京", tags: ["产品"], isGroup: false },
    { id: "group_ai_lab", account: "wxid_demo_alice", name: "AI 逆向与架构研习社 (18)", remark: "", wxid: "49821039@chatroom", region: "", tags: ["群聊", "技术"], isGroup: true },
    { id: "group_weekend", account: "wxid_demo_alice", name: "周末徒步小分队 (6)", remark: "", wxid: "88120394@chatroom", region: "", tags: ["群聊", "生活"], isGroup: true },
    { id: "wxid_client_a", account: "wxid_demo_work", name: "张经理", remark: "华东区-张经理", wxid: "zhang_ops", region: "苏州", tags: ["客户"], isGroup: false },
  ],
  chats: [
    { id: "chat_chen", account: "wxid_demo_alice", targetId: "wxid_chen", title: "陈默 (架构师)", isGroup: false, unread: 0, lastMessage: "OpenAPI 和 MCP 接口已经按 10392 端口对齐好了。", lastTime: "2026-12-16T13:52:00+08:00", messageCount: 5 },
    { id: "chat_ai_lab", account: "wxid_demo_alice", title: "AI 逆向与架构研习社 (18)", targetId: "group_ai_lab", isGroup: true, unread: 2, lastMessage: "[转账] ¥200.00 已收款 - 算力分摊", lastTime: "2026-12-16T12:18:00+08:00", messageCount: 4 },
    { id: "chat_su", account: "wxid_demo_alice", targetId: "wxid_su", title: "苏晚", isGroup: false, unread: 0, lastMessage: "新版深色模式配色方案发你了，看看对比度。", lastTime: "2026-12-15T21:10:00+08:00", messageCount: 3 },
    { id: "chat_weekend", account: "wxid_demo_alice", targetId: "group_weekend", isGroup: true, unread: 0, lastMessage: "周六上午 8:30 龙井村集合！", lastTime: "2026-12-14T18:40:00+08:00", messageCount: 2 },
    { id: "chat_client_a", account: "wxid_demo_work", targetId: "wxid_client_a", title: "华东区-张经理", isGroup: false, unread: 0, lastMessage: "下周二对齐一下归档导出格式。", lastTime: "2026-12-15T16:20:00+08:00", messageCount: 2 },
  ],
  messages: [
    { id: "m_101", account: "wxid_demo_alice", chatId: "chat_chen", senderId: "wxid_chen", senderName: "陈默", isSelf: false, type: "text", content: "刚跑了一遍静态分析，Electron 主进程和本地后端是通过 10392 端口通信的。", timestamp: "2026-12-16T13:40:00+08:00" },
    { id: "m_102", account: "wxid_demo_alice", chatId: "chat_chen", senderId: "wxid_demo_alice", senderName: "林清浅", isSelf: true, type: "text", content: "对，而且 preload 里暴露了 window.wechatDesktop 给 Nuxt/Web 前端调用。", timestamp: "2026-12-16T13:43:00+08:00" },
    { id: "m_103", account: "wxid_demo_alice", chatId: "chat_chen", senderId: "wxid_chen", senderName: "陈默", isSelf: false, type: "quote", quoteAuthor: "林清浅", quoteContent: "而且 preload 里暴露了 window.wechatDesktop 给 Nuxt/Web 前端调用。", content: "多窗口模式还带了 --wcda-window-account 参数来做账号隔离。", timestamp: "2026-12-16T13:46:00+08:00" },
    { id: "m_104", account: "wxid_demo_alice", chatId: "chat_chen", senderId: "wxid_demo_alice", senderName: "林清浅", isSelf: true, type: "file", fileName: "wuuud-architecture-notes.md", fileSize: "48.2 KB", content: "wuuud-architecture-notes.md", timestamp: "2026-12-16T13:49:00+08:00" },
    { id: "m_105", account: "wxid_demo_alice", chatId: "chat_chen", senderId: "wxid_chen", senderName: "陈默", isSelf: false, type: "text", content: "OpenAPI 和 MCP 接口已经按 10392 端口对齐好了。", timestamp: "2026-12-16T13:52:00+08:00" },

    { id: "m_201", account: "wxid_demo_alice", chatId: "chat_ai_lab", senderId: "wxid_zhou", senderName: "周远", isSelf: false, type: "text", content: "大家好，今天测试一下 MCP JSON-RPC 2.0 检索本地聊天记录。", timestamp: "2026-12-16T11:30:00+08:00" },
    { id: "m_202", account: "wxid_demo_alice", chatId: "chat_ai_lab", senderId: "wxid_su", senderName: "苏晚", isSelf: false, type: "text", content: "支持导出成 Markdown 和 JSON 之后，配合知识库非常好用。", timestamp: "2026-12-16T11:45:00+08:00" },
    { id: "m_203", account: "wxid_demo_alice", chatId: "chat_ai_lab", senderId: "wxid_demo_alice", senderName: "林清浅", isSelf: true, type: "text", content: "我把年度总结图表和统一搜索也接进来了。", timestamp: "2026-12-16T12:05:00+08:00" },
    { id: "m_204", account: "wxid_demo_alice", chatId: "chat_ai_lab", senderId: "wxid_chen", senderName: "陈默", isSelf: false, type: "transfer", amount: "200.00", remark: "算力分摊", statusText: "已收款", content: "[转账] ¥200.00 已收款 - 算力分摊", timestamp: "2026-12-16T12:18:00+08:00" },

    { id: "m_301", account: "wxid_demo_alice", chatId: "chat_su", senderId: "wxid_su", senderName: "苏晚", isSelf: false, type: "text", content: "Hi，年度总结页面的卡片圆角建议统一成 12px。", timestamp: "2026-12-15T20:55:00+08:00" },
    { id: "m_302", account: "wxid_demo_alice", chatId: "chat_su", senderId: "wxid_demo_alice", senderName: "林清浅", isSelf: true, type: "text", content: "收到，已调整 CSS 变量。", timestamp: "2026-12-15T21:02:00+08:00" },
    { id: "m_303", account: "wxid_demo_alice", chatId: "chat_su", senderId: "wxid_su", senderName: "苏晚", isSelf: false, type: "text", content: "新版深色模式配色方案发你了，看看对比度。", timestamp: "2026-12-15T21:10:00+08:00" },

    { id: "m_401", account: "wxid_demo_alice", chatId: "chat_weekend", senderId: "wxid_zhou", senderName: "周远", isSelf: false, type: "text", content: "这周天气不错，去九溪十八涧走一圈？", timestamp: "2026-12-14T18:10:00+08:00" },
    { id: "m_402", account: "wxid_demo_alice", chatId: "chat_weekend", senderId: "wxid_su", senderName: "苏晚", isSelf: false, type: "text", content: "周六上午 8:30 龙井村集合！", timestamp: "2026-12-14T18:40:00+08:00" },

    { id: "m_501", account: "wxid_demo_work", chatId: "chat_client_a", senderId: "wxid_client_a", senderName: "张经理", isSelf: false, type: "text", content: "你好，Q4 的会话归档数据准备好了吗？", timestamp: "2026-12-15T16:05:00+08:00" },
    { id: "m_502", account: "wxid_demo_work", chatId: "chat_client_a", senderId: "wxid_demo_work", senderName: "林清浅 (工作号)", isSelf: true, type: "text", content: "下周二对齐一下归档导出格式。", timestamp: "2026-12-15T16:20:00+08:00" },
  ],
  scheduledTasks: [
    {
      id: "sched_demo_1",
      account: "wxid_demo_alice",
      chatId: "chat_weekend",
      content: "提醒：明天上午 8:30 龙井村集合，记得带水！",
      sendAt: "2026-12-17T08:00:00+08:00",
      status: "pending",
      createdAt: "2026-12-16T14:00:00+08:00",
    },
  ],
  automationRules: [
    {
      id: "rule_demo_1",
      account: "wxid_demo_alice",
      name: "MCP 文档自动回复",
      keyword: "文档",
      replyTemplate: "API 文档请访问 http://127.0.0.1:10392/docs，OpenAPI 在 /openapi.json。",
      useAi: false,
      enabled: true,
    },
  ],
};

export function createStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "archive-store.json");

  let data;
  if (fs.existsSync(dbPath)) {
    try {
      data = JSON.parse(fs.readFileSync(dbPath, "utf8"));
      data.scheduledTasks ||= [];
      data.automationRules ||= [];
    } catch {
      data = structuredClone(DEFAULT_STORE);
    }
  } else {
    data = structuredClone(DEFAULT_STORE);
    fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), "utf8");
  }

  function save() {
    fs.writeFileSync(dbPath, JSON.stringify(data, null, 2), "utf8");
  }

  function refreshChatSummary(chatId) {
    const chat = data.chats.find((c) => c.id === chatId);
    if (!chat) return;
    const msgs = data.messages
      .filter((m) => m.chatId === chatId)
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    chat.messageCount = msgs.length;
    const last = msgs.at(-1);
    if (last) {
      chat.lastMessage = last.content;
      chat.lastTime = last.timestamp;
    }
  }

  return {
    getAccounts() {
      return data.accounts;
    },
    getContacts(account) {
      return account ? data.contacts.filter((c) => c.account === account) : data.contacts;
    },
    getChats(account) {
      return (account ? data.chats.filter((c) => c.account === account) : data.chats)
        .slice()
        .sort((a, b) => b.lastTime.localeCompare(a.lastTime));
    },
    getMessages({ account, chatId, limit = 100, offset = 0 }) {
      let list = data.messages;
      if (account) list = list.filter((m) => m.account === account);
      if (chatId) list = list.filter((m) => m.chatId === chatId);
      const total = list.length;
      const items = list.slice(offset, offset + limit);
      return { total, items };
    },
    getWrappedStats(account) {
      const msgs = account ? data.messages.filter((m) => m.account === account) : data.messages;
      const chats = account ? data.chats.filter((c) => c.account === account) : data.chats;
      const contacts = account ? data.contacts.filter((c) => c.account === account) : data.contacts;

      const bySender = new Map();
      const byHour = Array.from({ length: 24 }, () => 0);
      let selfCount = 0;

      for (const m of msgs) {
        if (m.isSelf) selfCount += 1;
        bySender.set(m.senderName, (bySender.get(m.senderName) || 0) + 1);
        const h = new Date(m.timestamp).getHours();
        if (Number.isInteger(h) && h >= 0 && h < 24) byHour[h] += 1;
      }

      const topSenders = [...bySender.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6);

      return {
        year: 2026,
        totalMessages: msgs.length,
        selfMessages: selfCount,
        receivedMessages: msgs.length - selfCount,
        totalChats: chats.length,
        totalContacts: contacts.length,
        topSenders,
        hourlyDistribution: byHour,
        monthlyTrend: [
          { month: "7月", count: 142 },
          { month: "8月", count: 198 },
          { month: "9月", count: 231 },
          { month: "10月", count: 184 },
          { month: "11月", count: 265 },
          { month: "12月", count: Math.max(120, msgs.length * 14) },
        ],
      };
    },
    exportChat(chatId, format = "md") {
      const chat = data.chats.find((c) => c.id === chatId);
      const msgs = data.messages.filter((m) => m.chatId === chatId);
      if (!chat) return null;
      if (format === "json") {
        return {
          filename: `${chat.id}.json`,
          contentType: "application/json; charset=utf-8",
          content: JSON.stringify({ chat, messages: msgs }, null, 2),
        };
      }
      const lines = [
        `# ${chat.title}`,
        `- 会话 ID: \`${chat.id}\``,
        `- 导出时间: ${new Date().toISOString()}`,
        `- 消息总数: ${msgs.length}`,
        "",
        "---",
        "",
      ];
      for (const m of msgs) {
        lines.push(`### ${m.senderName} (${m.timestamp})`);
        if (m.type === "quote" && m.quoteContent) {
          lines.push(`> ${m.quoteAuthor || "引用"}: ${m.quoteContent}`);
        }
        lines.push(m.content);
        lines.push("");
      }
      return {
        filename: `${chat.id}.md`,
        contentType: "text/markdown; charset=utf-8",
        content: lines.join("\n"),
      };
    },
    importArchive(payload) {
      const account = String(payload?.account || data.accounts[0]?.id || "wxid_demo_alice");
      let importedChats = 0;
      let importedMessages = 0;

      if (Array.isArray(payload?.chats)) {
        for (const c of payload.chats) {
          if (!c?.id || !c?.title) continue;
          if (!data.chats.some((existing) => existing.id === c.id)) {
            data.chats.push({
              id: String(c.id),
              account,
              targetId: String(c.targetId || c.id),
              title: String(c.title),
              isGroup: !!c.isGroup,
              unread: 0,
              lastMessage: String(c.lastMessage || ""),
              lastTime: String(c.lastTime || new Date().toISOString()),
              messageCount: Number(c.messageCount || 0),
            });
            importedChats += 1;
          }
        }
      }

      if (Array.isArray(payload?.messages)) {
        for (const m of payload.messages) {
          if (!m?.chatId || !m?.content) continue;
          const id = String(m.id || `imp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
          if (!data.messages.some((existing) => existing.id === id)) {
            data.messages.push({
              id,
              account,
              chatId: String(m.chatId),
              senderId: String(m.senderId || "imported"),
              senderName: String(m.senderName || "导入用户"),
              isSelf: !!m.isSelf,
              type: String(m.type || "text"),
              content: String(m.content),
              timestamp: String(m.timestamp || new Date().toISOString()),
            });
            importedMessages += 1;
            const chat = data.chats.find((c) => c.id === m.chatId);
            if (chat) {
              chat.lastMessage = String(m.content);
              chat.lastTime = String(m.timestamp || new Date().toISOString());
              chat.messageCount = (chat.messageCount || 0) + 1;
            }
          }
        }
      }

      save();
      return { importedChats, importedMessages };
    },
    sendMessage({ account, chatId, content, type = "text", senderName, isSelf = true, extra = {} }) {
      const chat = data.chats.find((c) => c.id === chatId);
      if (!chat) return null;
      const resolvedAccount = account || chat.account;
      const accObj = data.accounts.find((a) => a.id === resolvedAccount);
      const msg = {
        id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        account: resolvedAccount,
        chatId,
        senderId: isSelf ? resolvedAccount : chat.targetId || "peer",
        senderName: senderName || (isSelf ? accObj?.nickname || "我" : chat.title),
        isSelf: !!isSelf,
        type,
        content: String(content || ""),
        timestamp: new Date().toISOString(),
        ...extra,
      };
      data.messages.push(msg);
      refreshChatSummary(chatId);
      save();
      return msg;
    },
    editMessage(id, patch = {}) {
      const msg = data.messages.find((m) => m.id === id);
      if (!msg) return null;
      if (!msg._original) {
        msg._original = {
          content: msg.content,
          timestamp: msg.timestamp,
          isSelf: msg.isSelf,
          senderName: msg.senderName,
        };
      }
      if (patch.content !== undefined) msg.content = String(patch.content);
      if (patch.timestamp !== undefined) msg.timestamp = String(patch.timestamp);
      if (patch.isSelf !== undefined) msg.isSelf = !!patch.isSelf;
      if (patch.senderName !== undefined) msg.senderName = String(patch.senderName);
      msg.edited = true;
      refreshChatSummary(msg.chatId);
      save();
      return msg;
    },
    batchEditMessages(ids = [], patch = {}) {
      const updated = [];
      for (const id of ids) {
        const res = this.editMessage(id, patch);
        if (res) updated.push(res);
      }
      return updated;
    },
    restoreMessage(id) {
      const msg = data.messages.find((m) => m.id === id);
      if (!msg || !msg._original) return null;
      Object.assign(msg, msg._original);
      delete msg._original;
      delete msg.edited;
      refreshChatSummary(msg.chatId);
      save();
      return msg;
    },
    backfillMessage({ account, chatId, senderName, isSelf = false, type = "text", content, timestamp, extra = {} }) {
      const chat = data.chats.find((c) => c.id === chatId);
      if (!chat) return null;
      const msg = {
        id: `bf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        account: account || chat.account,
        chatId,
        senderId: isSelf ? chat.account : chat.targetId || "backfill",
        senderName: senderName || (isSelf ? "我" : chat.title),
        isSelf: !!isSelf,
        type: String(type || "text"),
        content: String(content || ""),
        timestamp: timestamp || new Date().toISOString(),
        backfilled: true,
        ...extra,
      };
      data.messages.push(msg);
      data.messages.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      refreshChatSummary(chatId);
      save();
      return msg;
    },
    deleteMessage(id) {
      const idx = data.messages.findIndex((m) => m.id === id);
      if (idx < 0) return false;
      const [removed] = data.messages.splice(idx, 1);
      refreshChatSummary(removed.chatId);
      save();
      return true;
    },
    getScheduledTasks(account) {
      return account ? data.scheduledTasks.filter((t) => t.account === account) : data.scheduledTasks;
    },
    addScheduledTask({ account, chatId, content, sendAt }) {
      const task = {
        id: `sched_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        account: account || data.accounts[0]?.id || "wxid_demo_alice",
        chatId,
        content: String(content || ""),
        sendAt: sendAt || new Date(Date.now() + 60_000).toISOString(),
        status: "pending",
        createdAt: new Date().toISOString(),
      };
      data.scheduledTasks.push(task);
      save();
      return task;
    },
    deleteScheduledTask(id) {
      const idx = data.scheduledTasks.findIndex((t) => t.id === id);
      if (idx < 0) return false;
      data.scheduledTasks.splice(idx, 1);
      save();
      return true;
    },
    tickScheduledTasks() {
      const now = Date.now();
      const executed = [];
      for (const task of data.scheduledTasks) {
        if (task.status === "pending" && new Date(task.sendAt).getTime() <= now) {
          const msg = this.sendMessage({
            account: task.account,
            chatId: task.chatId,
            content: task.content,
            isSelf: true,
          });
          task.status = msg ? "sent" : "failed";
          task.sentAt = new Date().toISOString();
          executed.push({ task, msg });
        }
      }
      if (executed.length > 0) save();
      return executed;
    },
    getAutomationRules(account) {
      return account ? data.automationRules.filter((r) => r.account === account) : data.automationRules;
    },
    addAutomationRule({ account, name, keyword, replyTemplate, useAi = false }) {
      const rule = {
        id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        account: account || data.accounts[0]?.id || "wxid_demo_alice",
        name: String(name || "新规则"),
        keyword: String(keyword || ""),
        replyTemplate: String(replyTemplate || ""),
        useAi: !!useAi,
        enabled: true,
      };
      data.automationRules.push(rule);
      save();
      return rule;
    },
    deleteAutomationRule(id) {
      const idx = data.automationRules.findIndex((r) => r.id === id);
      if (idx < 0) return false;
      data.automationRules.splice(idx, 1);
      save();
      return true;
    },
  };
}
