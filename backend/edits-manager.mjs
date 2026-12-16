/**
 * 本地归档叠加层（Overlay）消息修改与元数据补录管理器
 * 仅作用于本地存储的叠加层副本，不修改原始数据库且不涉及进程注入。
 */

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeBoolean(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "sent" || lower === "self") return true;
    if (lower === "false" || lower === "0" || lower === "received" || lower === "other") return false;
  }
  return undefined;
}

function ensureOverlayShape(overlay) {
  if (!overlay || typeof overlay !== "object") {
    throw new TypeError("overlay must be a valid state object");
  }
  if (!overlay.edits || typeof overlay.edits !== "object") {
    overlay.edits = {};
  }
  if (!overlay.deleted || typeof overlay.deleted !== "object") {
    overlay.deleted = {};
  }
  if (!overlay.added || typeof overlay.added !== "object") {
    overlay.added = {};
  }
  return overlay;
}

export function createEditsManager(overlay, saveOverlay) {
  ensureOverlayShape(overlay);

  const persist = () => {
    if (typeof saveOverlay === "function") {
      saveOverlay();
    }
  };

  function editMessage(payload = {}) {
    ensureOverlayShape(overlay);

    const nestedEdits = payload.edits && typeof payload.edits === "object" ? payload.edits : {};
    const merged = { ...nestedEdits, ...payload };

    const sessionId = normalizeString(merged.sessionId || merged.session_id || merged.username || merged.chatId);
    const messageId = normalizeString(String(merged.messageId ?? merged.message_id ?? merged.id ?? ""));

    if (!messageId) {
      throw new Error("messageId is required for editMessage");
    }

    const existing = overlay.edits[messageId] || {};
    const resolvedSessionId = sessionId || normalizeString(existing.sessionId);
    const nowIso = new Date().toISOString();

    const nextEdit = {
      ...existing,
      messageId,
      sessionId: resolvedSessionId,
      updatedAt: nowIso,
    };

    const nextContent = merged.content ?? merged.new_content;
    if (typeof nextContent === "string") {
      nextEdit.content = nextContent;
    }

    const rawCreateTime = merged.createTime ?? merged.create_time;
    if (rawCreateTime !== undefined && rawCreateTime !== null) {
      const ts = Number(rawCreateTime);
      if (Number.isFinite(ts) && ts > 0) {
        nextEdit.createTime = ts;
      }
    }

    let resolvedIsSent = normalizeBoolean(merged.isSent ?? merged.is_sent);
    const rawSide = merged.senderSide ?? merged.sender_side;
    if (resolvedIsSent === undefined && typeof rawSide === "string") {
      const side = rawSide.trim().toLowerCase();
      if (side === "self" || side === "sent" || side === "right") resolvedIsSent = true;
      else if (side === "other" || side === "received" || side === "left") resolvedIsSent = false;
    }

    if (typeof resolvedIsSent === "boolean") {
      nextEdit.isSent = resolvedIsSent;
      nextEdit.senderSide = resolvedIsSent ? "self" : "other";
    }

    const rawSender = merged.senderUsername ?? merged.sender_username;
    if (typeof rawSender === "string" && rawSender.trim()) {
      nextEdit.senderUsername = rawSender.trim();
    }

    overlay.edits[messageId] = nextEdit;
    persist();

    return {
      status: "success",
      committed: true,
      session_id: resolvedSessionId,
      message_id: messageId,
      id: messageId,
      edit: { ...nextEdit },
      updated_message: { ...nextEdit },
    };
  }

  function flipDirection({ sessionId, messageId, currentIsSent } = {}) {
    ensureOverlayShape(overlay);
    const id = normalizeString(String(messageId ?? ""));
    if (!id) throw new Error("messageId is required for flipDirection");
    const existing = overlay.edits[id];
    const baseIsSent =
      typeof existing?.isSent === "boolean"
        ? existing.isSent
        : Boolean(normalizeBoolean(currentIsSent));
    const nextIsSent = !baseIsSent;
    return editMessage({
      sessionId: normalizeString(sessionId) || existing?.sessionId || "",
      messageId: id,
      isSent: nextIsSent,
      senderSide: nextIsSent ? "self" : "other",
    });
  }

  function repairSender({ sessionId, messageId } = {}) {
    const id = normalizeString(String(messageId ?? ""));
    if (!id) throw new Error("messageId is required for repairSender");
    return editMessage({
      sessionId: normalizeString(sessionId),
      messageId: id,
      isSent: true,
      senderSide: "self",
    });
  }

  function resetMessage(messageId) {
    ensureOverlayShape(overlay);
    const id = normalizeString(String(messageId ?? ""));
    if (!id) throw new Error("messageId is required for resetMessage");
    const existing = overlay.edits[id] || null;
    const existed = Boolean(existing) || Boolean(overlay.deleted[id]);
    delete overlay.edits[id];
    delete overlay.deleted[id];
    if (existed) persist();
    return {
      status: "success",
      committed: true,
      message_id: id,
      id,
      session_id: existing?.sessionId || "",
      removed: existed,
    };
  }

  function resetSession(sessionId) {
    ensureOverlayShape(overlay);
    const sid = normalizeString(sessionId);
    if (!sid) throw new Error("sessionId is required for resetSession");

    let removedEditsCount = 0;
    for (const [msgId, entry] of Object.entries(overlay.edits)) {
      if (entry && entry.sessionId === sid) {
        delete overlay.edits[msgId];
        removedEditsCount += 1;
      }
    }
    const removedLocalCount = Array.isArray(overlay.added[sid]) ? overlay.added[sid].length : 0;
    delete overlay.added[sid];

    if (removedEditsCount > 0 || removedLocalCount > 0) persist();
    return {
      status: "success",
      committed: true,
      session_id: sid,
      removed_edits: removedEditsCount,
      removed_local_messages: removedLocalCount,
    };
  }

  function listEditedSessions() {
    ensureOverlayShape(overlay);
    const sessionMap = new Map();
    const touch = (sid, updatedAt) => {
      const key = sid || "__unassigned__";
      let entry = sessionMap.get(key);
      if (!entry) {
        entry = { sessionId: key, username: key, editCount: 0, localCount: 0, lastUpdatedAt: updatedAt || "" };
        sessionMap.set(key, entry);
      } else if (updatedAt && updatedAt > entry.lastUpdatedAt) {
        entry.lastUpdatedAt = updatedAt;
      }
      return entry;
    };

    for (const edit of Object.values(overlay.edits)) {
      if (!edit || typeof edit !== "object") continue;
      touch(edit.sessionId, edit.updatedAt).editCount += 1;
    }
    for (const [sid, list] of Object.entries(overlay.added)) {
      if (!Array.isArray(list) || !list.length) continue;
      touch(sid, "").localCount += list.length;
    }

    const sessions = Array.from(sessionMap.values())
      .map((item) => ({ ...item, totalCount: item.editCount + item.localCount }))
      .sort((a, b) => (b.lastUpdatedAt || "").localeCompare(a.lastUpdatedAt || ""));

    return { status: "success", sessions };
  }

  function listEditedMessages(sessionId) {
    ensureOverlayShape(overlay);
    const sid = normalizeString(sessionId);
    const records = [];

    for (const [msgId, edit] of Object.entries(overlay.edits)) {
      if (!edit || typeof edit !== "object") continue;
      if (sid && edit.sessionId !== sid) continue;
      records.push({ kind: "edit", messageId: msgId, sessionId: edit.sessionId || "", ...edit });
    }
    for (const [addedSid, list] of Object.entries(overlay.added)) {
      if (sid && addedSid !== sid) continue;
      for (const localMsg of list || []) {
        records.push({ kind: "local", messageId: String(localMsg.id ?? ""), sessionId: addedSid, ...localMsg });
      }
    }

    records.sort((a, b) => (Number(b.createTime) || 0) - (Number(a.createTime) || 0));
    return { status: "success", session_id: sid, messages: records };
  }

  return {
    editMessage,
    flipDirection,
    repairSender,
    resetMessage,
    resetSession,
    listEditedSessions,
    listEditedMessages,
  };
}
