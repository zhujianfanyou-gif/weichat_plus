import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { prepareReadableSqlite } from "./wechat-db.mjs";
import { createEditsManager } from "./edits-manager.mjs";

const DEFAULT_XWECHAT_CONFIG = {
  account: process.env.WECHAT_ACCOUNT || "local_account",
  accountRoot: process.env.WECHAT_ACCOUNT_ROOT || "",
  dbStorageDir: process.env.WECHAT_DB_STORAGE_DIR || "",
  dbKeyHex: process.env.WECHAT_DB_KEY_HEX || "",
  imgXorKey: Number(process.env.WECHAT_IMG_XOR_KEY || 0),
  imgAesKey: process.env.WECHAT_IMG_AES_KEY || "",
};

function detectImageMime(buf) {
  if (!buf || buf.length < 4) return "application/octet-stream";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return "image/gif";
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return "application/octet-stream";
}

export function decryptDatBuffer(buf, { xorKey = 0, aesKey = "" } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) {
    throw new Error("无效的 .dat 图片数据");
  }

  // Already plain image
  const plainMime = detectImageMime(buf);
  if (plainMime !== "application/octet-stream") {
    return { buffer: buf, mimeType: plainMime, method: "plain" };
  }

  // WeChat 4.x V1/V2 .dat format: 07 08 56 [31|32] 08 07 + u32le aesSize + u32le xorSize + 1 byte pad
  const sig = buf.subarray(0, 6);
  if (
    buf.length >= 16 &&
    sig[0] === 0x07 &&
    sig[1] === 0x08 &&
    sig[2] === 0x56 &&
    (sig[3] === 0x31 || sig[3] === 0x32) &&
    sig[4] === 0x08 &&
    sig[5] === 0x07
  ) {
    const aesSize = buf.readUInt32LE(6);
    const xorSize = buf.readUInt32LE(10);
    const payload = buf.subarray(15);
    const aesPaddedLen = aesSize > 0 ? aesSize + (16 - (aesSize % 16)) : 0;
    const keyStr = String(aesKey || "");
    if (keyStr.length < 16) {
      throw new Error("缺少有效的 16 字节图片 AES 密钥（请配置 WECHAT_IMG_AES_KEY 或 data/xwechat-config.json）");
    }
    const keyBuf = Buffer.from(keyStr.slice(0, 16), "utf8");

    let head = Buffer.alloc(0);
    if (aesPaddedLen > 0 && payload.length >= aesPaddedLen) {
      const decipher = crypto.createDecipheriv("aes-128-ecb", keyBuf, null);
      decipher.setAutoPadding(true);
      try {
        head = Buffer.concat([decipher.update(payload.subarray(0, aesPaddedLen)), decipher.final()]);
      } catch {
        const rawDecipher = crypto.createDecipheriv("aes-128-ecb", keyBuf, null);
        rawDecipher.setAutoPadding(false);
        head = Buffer.concat([rawDecipher.update(payload.subarray(0, aesPaddedLen)), rawDecipher.final()]).subarray(0, aesSize);
      }
    }

    const tailStart = Math.max(aesPaddedLen, payload.length - xorSize);
    const middle = payload.subarray(aesPaddedLen, tailStart);
    const tail = Buffer.from(payload.subarray(tailStart));
    for (let i = 0; i < tail.length; i += 1) tail[i] ^= xorKey & 0xff;

    const out = Buffer.concat([head, middle, tail]);
    return { buffer: out, mimeType: detectImageMime(out), method: "wechat4-aes-xor" };
  }

  // Standard XOR decryption
  const out = Buffer.from(buf);
  for (let i = 0; i < out.length; i += 1) out[i] ^= xorKey & 0xff;
  return { buffer: out, mimeType: detectImageMime(out), method: "xor" };
}

function mapLocalType(localType) {
  let base = Number(localType);
  let sub = 0;
  try {
    const big = BigInt(localType);
    base = Number(big & 0xffffffffn);
    sub = Number((big >> 32n) & 0xffffffffn);
  } catch {}
  if (base === 1) return { type: 1, subType: sub, renderType: "text" };
  if (base === 3) return { type: 3, subType: sub, renderType: "image" };
  if (base === 34) return { type: 34, subType: sub, renderType: "voice" };
  if (base === 43) return { type: 43, subType: sub, renderType: "video" };
  if (base === 47) return { type: 47, subType: sub, renderType: "emoji" };
  if (base === 49) {
    if (sub === 57) return { type: 49, subType: 57, renderType: "quote" };
    return { type: 49, subType: sub, renderType: "appmsg" };
  }
  if (base === 10000) return { type: 10000, subType: sub, renderType: "system" };
  return { type: base || 1, subType: sub, renderType: "text" };
}

function unescapeXml(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractXmlTag(xml, tag) {
  const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(xml);
  return m ? unescapeXml(m[1]).trim() : "";
}

function formatSessionTime(unixSec) {
  const n = Number(unixSec || 0);
  if (!n) return "";
  const d = new Date(n * 1000);
  const now = new Date();
  const pad = (v) => String(v).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
  }
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}

function decodeContent(raw) {
  if (raw == null) return "";
  if (raw instanceof Uint8Array) {
    let buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    // WeChat 4.x WCDB compresses message_content with ZSTD (magic: 28 b5 2f fd)
    if (buf.length >= 4 && buf[0] === 0x28 && buf[1] === 0xb5 && buf[2] === 0x2f && buf[3] === 0xfd) {
      try {
        buf = zlib.zstdDecompressSync(buf);
      } catch {}
    }
    return buf.toString("utf8").replace(/\0+$/, "");
  }
  return String(raw);
}

export function createXWeChatProvider({ dataDir, configOverride = {} }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const cacheDir = path.join(dataDir, "decrypted");
  const configPath = path.join(dataDir, "xwechat-config.json");
  const overlayPath = path.join(dataDir, "edits-overlay.json");

  let config = { ...DEFAULT_XWECHAT_CONFIG, ...configOverride };
  if (fs.existsSync(configPath)) {
    try {
      config = { ...config, ...JSON.parse(fs.readFileSync(configPath, "utf8")), ...configOverride };
    } catch {}
  } else {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
  }

  let overlay = { edits: {}, deleted: {}, added: {}, sessionState: {} };
  if (fs.existsSync(overlayPath)) {
    try {
      overlay = { ...overlay, ...JSON.parse(fs.readFileSync(overlayPath, "utf8")) };
      overlay.sessionState ||= {};
    } catch {}
  }

  function saveOverlay() {
    fs.writeFileSync(overlayPath, JSON.stringify(overlay, null, 2), "utf8");
  }

  const editsManager = createEditsManager(overlay, saveOverlay);

  const dbHandles = new Map();
  const dbStamps = new Map();
  let contactIndexCache = null;

  function isAvailable() {
    return Boolean(
      config.dbStorageDir &&
        fs.existsSync(path.join(config.dbStorageDir, "session", "session.db")) &&
        fs.existsSync(path.join(config.dbStorageDir, "contact", "contact.db"))
    );
  }

  function openDecryptedDb(relPath) {
    const fullPath = path.join(config.dbStorageDir, relPath);
    if (!fs.existsSync(fullPath)) return null;
    const st = fs.statSync(fullPath);
    const stamp = `${st.size}:${st.mtimeMs}`;
    if (dbHandles.has(relPath) && dbStamps.get(relPath) === stamp) {
      return dbHandles.get(relPath);
    }
    if (dbHandles.has(relPath)) {
      try { dbHandles.get(relPath).close(); } catch {}
      dbHandles.delete(relPath);
      if (relPath.includes("contact")) contactIndexCache = null;
    }
    const prep = prepareReadableSqlite({
      dbPath: fullPath,
      keyHex: config.dbKeyHex,
      cipherVersion: "sqlcipher4",
      cacheDir,
    });
    const handle = new DatabaseSync(prep.readablePath, { readOnly: true });
    dbHandles.set(relPath, handle);
    dbStamps.set(relPath, stamp);
    return handle;
  }

  function syncRealtime() {
    contactIndexCache = null;
    for (const rel of [path.join("session", "session.db"), path.join("contact", "contact.db"), ...listMessageDbRelPaths()]) {
      try { openDecryptedDb(rel); } catch {}
    }
    return { status: "success", synced: true, timestamp: Date.now() };
  }

  function getContactMap() {
    if (contactIndexCache) return contactIndexCache;
    const map = new Map();
    const db = openDecryptedDb(path.join("contact", "contact.db"));
    if (!db) return map;
    const rows = db
      .prepare(
        "SELECT username, alias, remark, nick_name, small_head_url, big_head_url, local_type, delete_flag FROM contact"
      )
      .all();
    for (const r of rows) {
      const username = String(r.username || "");
      if (!username) continue;
      const remark = String(r.remark || "").trim();
      const nickname = String(r.nick_name || "").trim();
      const displayName = remark || nickname || username;
      map.set(username, {
        username,
        alias: String(r.alias || ""),
        remark,
        nickname,
        displayName,
        avatar: String(r.small_head_url || r.big_head_url || ""),
        isGroup: username.endsWith("@chatroom"),
        localType: Number(r.local_type || 0),
        deleteFlag: Number(r.delete_flag || 0),
      });
    }
    contactIndexCache = map;
    return map;
  }

  function listMessageDbRelPaths() {
    const msgDir = path.join(config.dbStorageDir, "message");
    if (!fs.existsSync(msgDir)) return [];
    return fs
      .readdirSync(msgDir)
      .filter((f) => /^message_\d+\.db$/.test(f))
      .sort()
      .map((f) => path.join("message", f));
  }

  function findAllMessageTablesForUser(username) {
    const md5 = crypto.createHash("md5").update(String(username)).digest("hex");
    const tableName = `Msg_${md5}`;
    const matches = [];
    for (const rel of listMessageDbRelPaths()) {
      try {
        const db = openDecryptedDb(rel);
        if (!db) continue;
        const exists = db
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
          .get(tableName);
        if (exists) matches.push({ db, tableName, rel });
      } catch {}
    }
    return matches;
  }

  function getAccountsResponse() {
    const acc = config.account;
    const available = isAvailable();
    const contacts = available ? getContactMap() : new Map();
    const selfInfo = contacts.get(acc) || contacts.get(acc.replace(/_[0-9a-f]{4}$/i, ""));
    return {
      status: "success",
      accounts: [acc],
      currentAccount: acc,
      defaultAccount: acc,
      accountDetails: [
        {
          account: acc,
          name: acc,
          username: acc,
          nickname: selfInfo?.nickname || acc,
          displayName: selfInfo?.displayName || acc,
          avatar: selfInfo?.avatar || "",
          dataSourceStatus: {
            preferredSource: "realtime",
            activeSource: available ? "realtime" : "decrypted",
            fallbackActive: false,
            reason: "",
            message: "",
            retryAfterSeconds: 0,
          },
          db_storage_dir: config.dbStorageDir,
          session_db_path: path.join(config.dbStorageDir, "session", "session.db"),
          key_present: Boolean(config.dbKeyHex),
          native_present: true,
          decrypted: available,
          dbStorageDir: config.dbStorageDir,
        },
      ],
    };
  }

  function getSessions({ limit = 100, offset = 0, query = "" } = {}) {
    if (!isAvailable()) return { status: "success", sessions: [], total: 0 };
    const sessionDb = openDecryptedDb(path.join("session", "session.db"));
    const contacts = getContactMap();
    const needle = String(query || "").trim().toLowerCase();

    const rows = sessionDb
      .prepare(
        `SELECT username, type, unread_count, is_hidden, summary, draft, last_timestamp, sort_timestamp,
                last_msg_type, last_msg_sender, last_sender_display_name
         FROM SessionTable
         WHERE is_hidden = 0 OR is_hidden IS NULL
         ORDER BY sort_timestamp DESC, last_timestamp DESC`
      )
      .all();

    const formatted = [];
    for (const r of rows) {
      const username = String(r.username || "");
      if (!username) continue;
      // Filter out excluded internal holders / finder notices
      if (
        username === "fmessage" ||
        username === "brandsessionholder" ||
        username === "brandservicesessionholder" ||
        username === "@placeholder_foldgroup" ||
        username.includes("@finder")
      ) {
        continue;
      }
      const c = contacts.get(username);
      const displayName = c?.displayName || username;
      const summary = String(r.summary || "");
      if (
        needle &&
        !displayName.toLowerCase().includes(needle) &&
        !username.toLowerCase().includes(needle) &&
        !summary.toLowerCase().includes(needle)
      ) {
        continue;
      }
      const ts = Number(r.last_timestamp || r.sort_timestamp || 0);
      const stOverride = overlay.sessionState[username] || {};
      const unreadVal = stOverride.unreadCount !== undefined ? stOverride.unreadCount : Number(r.unread_count || 0);
      formatted.push({
        id: username,
        username,
        name: displayName,
        displayName,
        remark: c?.remark || "",
        nickname: c?.nickname || displayName,
        avatar: c?.avatar || "",
        isGroup: username.endsWith("@chatroom"),
        unreadCount: unreadVal,
        unread_count: unreadVal,
        manualUnread: stOverride.manualUnread === true,
        muted: stOverride.muted === true,
        lastMessage: summary,
        summary,
        draft: String(r.draft || ""),
        lastTimestamp: ts,
        lastMessageTime: formatSessionTime(ts),
        sortTimestamp: Number(r.sort_timestamp || ts),
        lastMsgType: Number(r.last_msg_type || 1),
        lastSenderDisplayName: String(r.last_sender_display_name || ""),
      });
    }

    const total = formatted.length;
    const sliced = formatted.slice(offset, offset + limit);
    return { status: "success", sessions: sliced, total, hasMore: offset + sliced.length < total };
  }

  function getContacts({ limit = 200, offset = 0, query = "" } = {}) {
    if (!isAvailable()) return { status: "success", contacts: [], total: 0 };
    const contacts = [...getContactMap().values()];
    const needle = String(query || "").trim().toLowerCase();
    const filtered = contacts.filter((c) => {
      if (c.deleteFlag) return false;
      if (!needle) return true;
      return (
        c.displayName.toLowerCase().includes(needle) ||
        c.username.toLowerCase().includes(needle) ||
        c.alias.toLowerCase().includes(needle)
      );
    });
    const total = filtered.length;
    return {
      status: "success",
      contacts: filtered.slice(offset, offset + limit),
      total,
      hasMore: offset + limit < total,
    };
  }

  function getMessages({ username, limit = 50, offset = 0 } = {}) {
    const target = String(username || "").trim();
    if (!target || !isAvailable()) {
      return { status: "success", messages: [], total: 0, hasMore: false };
    }

    const shards = findAllMessageTablesForUser(target);
    const contacts = getContactMap();
    const selfAccount = config.account;
    const selfBase = selfAccount.replace(/_[0-9a-f]{4}$/i, "");

    const combinedRows = [];
    let total = 0;
    const fetchWindow = offset + limit;

    for (const { db, tableName } of shards) {
      const nameById = new Map();
      try {
        for (const n of db.prepare("SELECT rowid, user_name FROM Name2Id").all()) {
          nameById.set(Number(n.rowid), String(n.user_name || ""));
        }
      } catch {}

      total += Number(db.prepare(`SELECT COUNT(*) AS c FROM "${tableName}"`).get()?.c || 0);
      const shardRows = db
        .prepare(
          `SELECT local_id, CAST(server_id AS TEXT) AS server_id, local_type, create_time, message_content, real_sender_id, status
           FROM "${tableName}"
           ORDER BY create_time DESC, local_id DESC
           LIMIT ?`
        )
        .all(fetchWindow);

      for (const r of shardRows) {
        combinedRows.push({
          ...r,
          _senderUsername: nameById.get(Number(r.real_sender_id)) || "",
        });
      }
    }

    combinedRows.sort((a, b) => {
      const td = Number(b.create_time || 0) - Number(a.create_time || 0);
      return td !== 0 ? td : Number(b.local_id || 0) - Number(a.local_id || 0);
    });

    const seenIds = new Set();
    const deduped = [];
    for (const r of combinedRows) {
      const key = String(r.server_id || `${r.create_time}_${r.local_id}`);
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      deduped.push(r);
    }

    const pageRows = deduped.slice(offset, offset + limit);
    const mapped = [];
    for (const r of pageRows.reverse()) {
      const msgId = String(r.server_id || r.local_id);
      if (overlay.deleted[msgId]) continue;

      const senderUsername = r._senderUsername || "";
      const isSent =
        senderUsername === selfAccount ||
        senderUsername === selfBase ||
        (senderUsername === "" && Number(r.status) === 2);
      const senderContact = contacts.get(senderUsername);
      let { type, renderType } = mapLocalType(r.local_type);
      const rawContent = decodeContent(r.message_content);
      const edit = overlay.edits[msgId];
      let finalContent = edit?.content ?? rawContent;
      if (target.endsWith("@chatroom") && !edit) {
        finalContent = finalContent.replace(/^[a-zA-Z0-9_.-]+:\n/, "");
      }
      const finalIsSent = edit?.isSent !== undefined ? !!edit.isSent : isSent;
      const createTime = edit?.createTime ?? Number(r.create_time || 0);

      // Parse Quote (<refermsg>), Image, Emoji, and AppMsg XML cleanly
      let imageUrl = "";
      let imageMd5 = "";
      let emojiUrl = "";
      let quoteTitle = "";
      let quoteContent = "";
      let quoteUsername = "";
      let quoteServerId = "";
      let quoteType = "";

      if ((renderType === "quote" || (renderType === "appmsg" && rawContent.includes("<refermsg>"))) && !edit) {
        renderType = "quote";
        const replyTitle = extractXmlTag(rawContent, "title");
        const referBlock = extractXmlTag(rawContent, "refermsg");
        const refDisplayName = extractXmlTag(referBlock, "displayname");
        const refFromUsr = extractXmlTag(referBlock, "fromusr");
        const refContent = extractXmlTag(referBlock, "content");
        const refSvrId = extractXmlTag(referBlock, "svrid");
        const refType = extractXmlTag(referBlock, "type");
        quoteUsername = refFromUsr;
        quoteTitle = refDisplayName || contacts.get(refFromUsr)?.displayName || refFromUsr;
        quoteContent = refContent.trim().startsWith("<") ? "[引用消息]" : refContent;
        quoteServerId = refSvrId;
        quoteType = refType;
        if (refType === "3") {
          const refMd5 = /\bmd5\s*=\s*"([0-9a-fA-F]{32})"/.exec(refContent) || /cdnthumbmd5\s*=\s*"([0-9a-fA-F]{32})"/.exec(refContent);
          if (refMd5) {
            imageMd5 = refMd5[1].toLowerCase();
            imageUrl = `/api/chat/media/image?account=${encodeURIComponent(selfAccount)}&username=${encodeURIComponent(target)}&md5=${imageMd5}`;
          }
          quoteContent = "[图片]";
        }
        finalContent = replyTitle || finalContent;
      } else if (renderType === "image") {
        const md5Match = /\bmd5\s*=\s*"([0-9a-fA-F]{32})"/.exec(rawContent) || /cdnthumbmd5\s*=\s*"([0-9a-fA-F]{32})"/.exec(rawContent);
        if (md5Match) {
          imageMd5 = md5Match[1].toLowerCase();
          imageUrl = `/api/chat/media/image?account=${encodeURIComponent(selfAccount)}&username=${encodeURIComponent(target)}&md5=${imageMd5}`;
        }
        if (finalContent.trim().startsWith("<")) {
          finalContent = "[图片]";
        }
      } else if (renderType === "video") {
        const md5Match = /\bmd5\s*=\s*"([0-9a-fA-F]{32})"/.exec(rawContent) || /\bcdnthumbmd5\s*=\s*"([0-9a-fA-F]{32})"/.exec(rawContent);
        if (md5Match) {
          imageMd5 = md5Match[1].toLowerCase();
        }
        if (finalContent.trim().startsWith("<")) {
          finalContent = "[视频]";
        }
      } else if (renderType === "emoji") {
        const cdnMatch = /\bcdnurl\s*=\s*"([^"]+)"/.exec(rawContent) || /\bthumburl\s*=\s*"([^"]+)"/.exec(rawContent);
        const md5Match = /\bmd5\s*=\s*"([0-9a-fA-F]{32})"/.exec(rawContent);
        if (cdnMatch) {
          const remoteUrl = unescapeXml(cdnMatch[1]);
          emojiUrl = `/api/chat/media/emoji?url=${encodeURIComponent(remoteUrl)}${md5Match ? `&md5=${md5Match[1]}` : ""}`;
        }
        if (finalContent.trim().startsWith("<")) {
          finalContent = "[表情]";
        }
      } else if (renderType === "appmsg" && finalContent.trim().startsWith("<")) {
        const title = extractXmlTag(finalContent, "title");
        if (title) finalContent = `[卡片] ${title}`;
      }

      const videoMd5 = renderType === "video" ? imageMd5 : "";
      const videoUrl = renderType === "video" && (videoMd5 || msgId)
        ? `/api/chat/media/video?account=${encodeURIComponent(selfAccount)}&username=${encodeURIComponent(target)}${videoMd5 ? `&md5=${videoMd5}` : ""}&server_id=${encodeURIComponent(msgId)}`
        : "";
      const videoThumbUrl = renderType === "video" && (videoMd5 || msgId)
        ? `/api/chat/media/video_thumb?account=${encodeURIComponent(selfAccount)}&username=${encodeURIComponent(target)}${videoMd5 ? `&md5=${videoMd5}` : ""}&server_id=${encodeURIComponent(msgId)}`
        : "";

      mapped.push({
        id: msgId,
        localId: Number(r.local_id || 0),
        serverId: String(r.server_id || ""),
        type,
        renderType,
        content: finalContent,
        strContent: finalContent,
        createTime,
        timestamp: createTime,
        isSent: finalIsSent,
        isSelf: finalIsSent,
        sender: senderUsername || (finalIsSent ? selfAccount : target),
        senderDisplayName: senderContact?.displayName || (finalIsSent ? "我" : contacts.get(target)?.displayName || target),
        senderAvatar: senderContact?.avatar || "",
        imageUrl: renderType === "image" ? imageUrl : "",
        imageMd5: renderType === "image" ? imageMd5 : "",
        videoMd5,
        videoThumbMd5: videoMd5,
        videoUrl,
        videoThumbUrl,
        emojiUrl,
        quoteTitle,
        quoteContent,
        quoteUsername,
        quoteServerId,
        quoteType,
        quoteImageUrl: renderType === "quote" ? imageUrl : "",
        quoteThumbUrl: renderType === "quote" ? imageUrl : "",
        edited: Boolean(edit),
      });
    }

    // Append locally added/backfilled messages for this session
    const addedList = overlay.added[target] || [];
    for (const add of addedList) {
      if (!overlay.deleted[add.id]) mapped.push(add);
    }
    mapped.sort((a, b) => Number(a.createTime || 0) - Number(b.createTime || 0));

    return {
      status: "success",
      username: target,
      messages: mapped,
      total: total + addedList.length,
      hasMore: offset + pageRows.length < total,
    };
  }

  function editMessage({ messageId, content, createTime, isSent }) {
    const id = String(messageId || "");
    if (!id) return null;
    const prev = overlay.edits[id] || {};
    overlay.edits[id] = {
      ...prev,
      ...(content !== undefined ? { content: String(content) } : {}),
      ...(createTime !== undefined ? { createTime: Number(createTime) } : {}),
      ...(isSent !== undefined ? { isSent: !!isSent } : {}),
      updatedAt: Date.now(),
    };
    saveOverlay();
    return { status: "success", id, edit: overlay.edits[id] };
  }

  function resetMessage(messageId) {
    const id = String(messageId || "");
    delete overlay.edits[id];
    delete overlay.deleted[id];
    saveOverlay();
    return { status: "success", id };
  }

  function deleteMessage(messageId) {
    const id = String(messageId || "");
    overlay.deleted[id] = true;
    saveOverlay();
    return { status: "success", id };
  }

  function addMessage({ username, content, isSent = true, createTime }) {
    const target = String(username || "").trim();
    if (!target) return null;
    const ts = Number(createTime || Math.floor(Date.now() / 1000));
    const numericId = String(Date.now()) + String(Math.floor(Math.random() * 900 + 100));
    const msg = {
      id: numericId,
      serverId: numericId,
      type: 1,
      renderType: "text",
      content: String(content || ""),
      strContent: String(content || ""),
      createTime: ts,
      timestamp: ts,
      isSent: !!isSent,
      isSelf: !!isSent,
      sender: isSent ? config.account : target,
      senderDisplayName: isSent ? "我" : target,
      edited: false,
      backfilled: true,
    };
    overlay.added[target] ||= [];
    overlay.added[target].push(msg);
    saveOverlay();
    return { status: "success", message: msg };
  }

  function getHardlinkDirMap(hlDb) {
    const map = new Map();
    for (const r of hlDb.prepare("SELECT rowid, username FROM dir2id").all()) {
      map.set(Number(r.rowid), String(r.username || ""));
    }
    return map;
  }

  function lookupMd5ByServerId(username, serverId) {
    if (!username || !serverId) return "";
    for (const { db, tableName } of findAllMessageTablesForUser(username)) {
      try {
        const row = db
          .prepare(`SELECT message_content FROM "${tableName}" WHERE CAST(server_id AS TEXT) = ? LIMIT 1`)
          .get(String(serverId));
        if (row) {
          const xml = decodeContent(row.message_content);
          const m = /\bmd5\s*=\s*"([0-9a-fA-F]{32})"/.exec(xml) || /\bcdnthumbmd5\s*=\s*"([0-9a-fA-F]{32})"/.exec(xml);
          if (m) return m[1].toLowerCase();
        }
      } catch {}
    }
    return "";
  }

  function findAndDecryptImage({ username, md5, serverId, filePath }) {
    const opts = { xorKey: config.imgXorKey, aesKey: config.imgAesKey };
    if (filePath && fs.existsSync(filePath)) {
      return decryptDatBuffer(fs.readFileSync(filePath), opts);
    }

    let targetMd5 = String(md5 || "").trim().toLowerCase();
    if (!targetMd5 && username && serverId) {
      targetMd5 = lookupMd5ByServerId(username, serverId);
    }
    if (!targetMd5) return null;

    // 1. Exact O(1) lookup via hardlink.db (image_hardlink_info_v4 + dir2id)
    try {
      const hlDb = openDecryptedDb(path.join("hardlink", "hardlink.db"));
      if (hlDb) {
        const rows = hlDb
          .prepare("SELECT file_name, dir1, dir2, type FROM image_hardlink_info_v4 WHERE LOWER(md5) = ? ORDER BY file_size DESC")
          .all(targetMd5);
        if (rows.length > 0) {
          const dirMap = getHardlinkDirMap(hlDb);
          const attachRoot = path.join(config.accountRoot, "msg", "attach");
          for (const r of rows) {
            const d1 = dirMap.get(Number(r.dir1)) || "";
            const d2 = dirMap.get(Number(r.dir2)) || "";
            const fn = String(r.file_name || "");
            const candidates = [
              path.join(attachRoot, d1, d2, "Img", fn),
              path.join(attachRoot, d2, d1, "Img", fn),
              path.join(attachRoot, d1, d2, fn),
              path.join(attachRoot, d1, "Img", fn),
            ];
            for (const c of candidates) {
              if (fs.existsSync(c) && fs.statSync(c).isFile()) {
                return decryptDatBuffer(fs.readFileSync(c), opts);
              }
            }
          }
        }
      }
    } catch {}

    // 2. Fallback: search inside msg/attach/<md5(username)>
    const attachRoot = path.join(config.accountRoot, "msg", "attach");
    if (!fs.existsSync(attachRoot) || !username) return null;
    const userHash = crypto.createHash("md5").update(String(username)).digest("hex");
    const userDir = path.join(attachRoot, userHash);
    if (!fs.existsSync(userDir)) return null;

    const findBestMatch = (dir, depth = 0) => {
      if (depth > 4 || !fs.existsSync(dir)) return null;
      const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => b.name.localeCompare(a.name));
      let thumbFallback = null;
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isFile() && ent.name.endsWith(".dat")) {
          const lower = ent.name.toLowerCase();
          if (lower.includes(targetMd5)) {
            if (!lower.includes("_t")) return full;
            if (!thumbFallback) thumbFallback = full;
          }
        } else if (ent.isDirectory()) {
          const hit = findBestMatch(full, depth + 1);
          if (hit) return hit;
        }
      }
      return thumbFallback;
    };

    const hit = findBestMatch(userDir);
    return hit ? decryptDatBuffer(fs.readFileSync(hit), opts) : null;
  }

  function findVideoFile({ username, md5, serverId, thumb = false }) {
    let targetMd5 = String(md5 || "").trim().toLowerCase();
    if (!targetMd5 && username && serverId) {
      targetMd5 = lookupMd5ByServerId(username, serverId);
    }
    if (!targetMd5) return null;

    try {
      const hlDb = openDecryptedDb(path.join("hardlink", "hardlink.db"));
      if (hlDb) {
        const rows = hlDb
          .prepare("SELECT file_name, dir1, dir2 FROM video_hardlink_info_v4 WHERE LOWER(md5) = ? ORDER BY file_size DESC")
          .all(targetMd5);
        if (rows.length > 0) {
          const dirMap = getHardlinkDirMap(hlDb);
          const videoRoot = path.join(config.accountRoot, "msg", "video");
          for (const r of rows) {
            const d1 = dirMap.get(Number(r.dir1)) || "";
            const d2 = dirMap.get(Number(r.dir2)) || "";
            const fn = String(r.file_name || "");
            const base = fn.replace(/\.mp4$/i, "");
            const names = thumb ? [`${base}_thumb.jpg`, `${base}.jpg`, `${base}_t.jpg`] : [fn];
            for (const name of names) {
              for (const c of [path.join(videoRoot, d1, name), path.join(videoRoot, d1, d2, name), path.join(videoRoot, name)]) {
                if (fs.existsSync(c) && fs.statSync(c).isFile()) {
                  return c;
                }
              }
            }
          }
        }
      }
    } catch {}
    return null;
  }

  function getWrappedAnnual(year = 2026) {
    const sessionsRes = getSessions({ limit: 2000, offset: 0 });
    const contacts = getContactMap();
    const topContacts = sessionsRes.sessions
      .filter((s) => !s.isGroup)
      .slice(0, 10)
      .map((s) => ({ username: s.username, displayName: s.displayName, avatar: s.avatar, lastTimestamp: s.lastTimestamp }));
    const topGroups = sessionsRes.sessions
      .filter((s) => s.isGroup)
      .slice(0, 10)
      .map((s) => ({ username: s.username, displayName: s.displayName, avatar: s.avatar, lastTimestamp: s.lastTimestamp }));

    return {
      status: "success",
      year: Number(year),
      account: config.account,
      summary: {
        totalSessions: sessionsRes.total,
        totalContacts: contacts.size,
        topContact: topContacts[0] || null,
        topGroup: topGroups[0] || null,
      },
      topContacts,
      topGroups,
      cards: [],
    };
  }

  function setSessionState(username, patch = {}) {
    const target = String(username || "").trim();
    if (!target) return null;
    overlay.sessionState[target] = {
      ...(overlay.sessionState[target] || {}),
      ...patch,
      updatedAt: Date.now(),
    };
    saveOverlay();
    return overlay.sessionState[target];
  }

  function getMutedSessions() {
    return Object.entries(overlay.sessionState)
      .filter(([, v]) => v?.muted === true)
      .map(([k]) => k);
  }

  function getGroupMembers(roomUsername) {
    const target = String(roomUsername || "").trim();
    if (!target || !isAvailable()) return [];
    const contactDb = openDecryptedDb(path.join("contact", "contact.db"));
    if (!contactDb) return [];
    const contacts = getContactMap();
    try {
      const rows = contactDb
        .prepare(
          `SELECT cm.member_id, n.username
           FROM chatroom_member cm
           JOIN chat_room cr ON cr.id = cm.room_id
           LEFT JOIN name2id n ON n.rowid = cm.member_id
           WHERE cr.username = ?
           LIMIT 500`
        )
        .all(target);
      return rows.map((r) => {
        const u = String(r.username || "");
        const c = contacts.get(u);
        return {
          username: u,
          displayName: c?.displayName || u,
          nickname: c?.nickname || u,
          remark: c?.remark || "",
          avatar: c?.avatar || "",
        };
      });
    } catch {
      return [];
    }
  }

  function resolveDisplayName(username) {
    const u = String(username || "").trim();
    if (!u) return "";
    if (u === "filehelper") return "文件传输助手";
    const c = getContactMap().get(u);
    return c?.remark || c?.nickname || c?.displayName || u;
  }

  function closeAll() {
    for (const db of dbHandles.values()) {
      try { db.close(); } catch {}
    }
    dbHandles.clear();
  }

  return {
    config,
    isAvailable,
    getAccountsResponse,
    getSessions,
    getContacts,
    getMessages,
    editMessage: (payload) => editsManager.editMessage(payload),
    flipDirection: (payload) => editsManager.flipDirection(payload),
    repairSender: (payload) => editsManager.repairSender(payload),
    resetMessage: (id) => editsManager.resetMessage(id),
    resetSession: (sid) => editsManager.resetSession(sid),
    listEditedSessions: () => {
      const res = editsManager.listEditedSessions();
      return {
        ...res,
        sessions: res.sessions.map((s) => ({
          ...s,
          displayName: resolveDisplayName(s.sessionId),
          name: resolveDisplayName(s.sessionId),
        })),
      };
    },
    listEditedMessages: (sid) => editsManager.listEditedMessages(sid),
    deleteMessage,
    addMessage,
    findAndDecryptImage,
    findVideoFile,
    getWrappedAnnual,
    syncRealtime,
    setSessionState,
    getMutedSessions,
    getGroupMembers,
    resolveDisplayName,
    closeAll,
  };
}
