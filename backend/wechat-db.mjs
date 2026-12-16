import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "utf8");
const PAGE_SIZE = 4096;
const SALT_SIZE = 16;
const IV_SIZE = 16;

const CIPHER_PROFILES = {
  sqlcipher4: {
    name: "sqlcipher4",
    kdfIter: 256000,
    digest: "sha512",
    hmacLen: 64,
    reserveSize: 80, // 16 IV + 64 HMAC-SHA512
  },
  sqlcipher3: {
    name: "sqlcipher3",
    kdfIter: 64000,
    digest: "sha1",
    hmacLen: 20,
    reserveSize: 48, // 16 IV + 20 HMAC-SHA1 + 12 padding
  },
};

export function parseHexKey(keyHex) {
  const cleaned = String(keyHex || "")
    .trim()
    .replace(/^0x/i, "")
    .replace(/\s+/g, "");
  if (!cleaned) return null;
  if (!/^[0-9a-fA-F]{64}$/.test(cleaned)) {
    throw new Error("数据库密钥必须为 64 位十六进制字符串（32 字节）");
  }
  return Buffer.from(cleaned, "hex");
}

function deriveKeys(rawKey, salt, profile) {
  const encKey = crypto.pbkdf2Sync(rawKey, salt, profile.kdfIter, 32, profile.digest);
  const macSalt = Buffer.alloc(SALT_SIZE);
  for (let i = 0; i < SALT_SIZE; i += 1) {
    macSalt[i] = salt[i] ^ 0x3a;
  }
  const macKey = crypto.pbkdf2Sync(encKey, macSalt, 2, 32, profile.digest);
  return { encKey, macKey };
}

function verifyPageHmac(pageBuf, pageNo, macKey, profile) {
  const startOffset = pageNo === 1 ? SALT_SIZE : 0;
  const hmacOffset = PAGE_SIZE - profile.reserveSize + IV_SIZE;
  const payloadAndIv = pageBuf.subarray(startOffset, hmacOffset);
  const expectedMac = pageBuf.subarray(hmacOffset, hmacOffset + profile.hmacLen);

  const pageNoBuf = Buffer.alloc(4);
  pageNoBuf.writeUInt32LE(pageNo, 0);

  const hmac = crypto.createHmac(profile.digest, macKey);
  hmac.update(payloadAndIv);
  hmac.update(pageNoBuf);
  const actualMac = hmac.digest();
  return actualMac.length === expectedMac.length && crypto.timingSafeEqual(actualMac, expectedMac);
}

function decryptPage(pageBuf, pageNo, encKey, profile) {
  const startOffset = pageNo === 1 ? SALT_SIZE : 0;
  const ivOffset = PAGE_SIZE - profile.reserveSize;
  const ciphertext = pageBuf.subarray(startOffset, ivOffset);
  const iv = pageBuf.subarray(ivOffset, ivOffset + IV_SIZE);

  const decipher = crypto.createDecipheriv("aes-256-cbc", encKey, iv);
  decipher.setAutoPadding(false);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  const outPage = Buffer.alloc(PAGE_SIZE);
  if (pageNo === 1) {
    SQLITE_HEADER.copy(outPage, 0);
    decrypted.copy(outPage, SALT_SIZE);
  } else {
    decrypted.copy(outPage, 0);
  }
  // Trailing reserve region stays zeroed in decrypted SQLite page
  return outPage;
}

/**
 * Encrypts a plain SQLite buffer into SQLCipher 3 or 4 format (useful for testing).
 */
export function encryptSqliteBufferForTest(plainBuf, keyHex, version = "sqlcipher4") {
  const profile = CIPHER_PROFILES[version];
  if (!profile) throw new Error(`Unsupported cipher version: ${version}`);
  const rawKey = parseHexKey(keyHex);
  const salt = crypto.randomBytes(SALT_SIZE);
  const { encKey, macKey } = deriveKeys(rawKey, salt, profile);

  const pageCount = Math.ceil(plainBuf.length / PAGE_SIZE);
  const out = Buffer.alloc(pageCount * PAGE_SIZE);

  for (let i = 0; i < pageCount; i += 1) {
    const pageNo = i + 1;
    const srcPage = Buffer.alloc(PAGE_SIZE);
    plainBuf.copy(srcPage, 0, i * PAGE_SIZE, Math.min(plainBuf.length, (i + 1) * PAGE_SIZE));

    const startOffset = pageNo === 1 ? SALT_SIZE : 0;
    const ivOffset = PAGE_SIZE - profile.reserveSize;
    const plaintext = srcPage.subarray(startOffset, ivOffset);
    const iv = crypto.randomBytes(IV_SIZE);

    const cipher = crypto.createCipheriv("aes-256-cbc", encKey, iv);
    cipher.setAutoPadding(false);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);

    const dstPage = Buffer.alloc(PAGE_SIZE);
    if (pageNo === 1) salt.copy(dstPage, 0);
    ciphertext.copy(dstPage, startOffset);
    iv.copy(dstPage, ivOffset);

    const hmacOffset = ivOffset + IV_SIZE;
    const pageNoBuf = Buffer.alloc(4);
    pageNoBuf.writeUInt32LE(pageNo, 0);
    const hmac = crypto.createHmac(profile.digest, macKey);
    hmac.update(dstPage.subarray(startOffset, hmacOffset));
    hmac.update(pageNoBuf);
    hmac.digest().copy(dstPage, hmacOffset);

    dstPage.copy(out, i * PAGE_SIZE);
  }
  return out;
}

export function prepareReadableSqlite({ dbPath, keyHex, cipherVersion = "auto", cacheDir }) {
  const resolvedPath = path.resolve(String(dbPath || "").trim());
  if (!resolvedPath || !fs.existsSync(resolvedPath)) {
    throw new Error(`找不到数据库文件: ${resolvedPath}`);
  }
  const stat = fs.statSync(resolvedPath);
  if (!stat.isFile() || stat.size < 100) {
    throw new Error("目标路径不是有效的 SQLite 数据库文件");
  }

  const fd = fs.openSync(resolvedPath, "r");
  const firstPage = Buffer.alloc(Math.min(PAGE_SIZE, stat.size));
  try {
    fs.readSync(fd, firstPage, 0, firstPage.length, 0);
  } finally {
    fs.closeSync(fd);
  }

  if (firstPage.subarray(0, 16).equals(SQLITE_HEADER)) {
    return { readablePath: resolvedPath, format: "plain-sqlite", decrypted: false };
  }

  if (cipherVersion === "plain") {
    throw new Error("文件头不是明文 SQLite，请提供 64 位十六进制密钥或切换为自动识别");
  }

  const rawKey = parseHexKey(keyHex);
  if (!rawKey) {
    throw new Error("该数据库已加密，请提供 64 位十六进制微信数据库密钥");
  }
  if (firstPage.length < PAGE_SIZE) {
    throw new Error("加密数据库文件长度不足 4096 字节");
  }

  const salt = firstPage.subarray(0, SALT_SIZE);
  const candidates =
    cipherVersion === "sqlcipher3"
      ? [CIPHER_PROFILES.sqlcipher3]
      : cipherVersion === "sqlcipher4"
        ? [CIPHER_PROFILES.sqlcipher4]
        : [CIPHER_PROFILES.sqlcipher4, CIPHER_PROFILES.sqlcipher3];

  let matched = null;
  for (const profile of candidates) {
    const keys = deriveKeys(rawKey, salt, profile);
    if (verifyPageHmac(firstPage, 1, keys.macKey, profile)) {
      matched = { profile, keys };
      break;
    }
  }

  if (!matched) {
    throw new Error("密钥校验失败（SQLCipher 4 / 3 HMAC 均未通过），请检查密钥与数据库文件是否匹配");
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const cacheHash = crypto
    .createHash("sha256")
    .update(`${resolvedPath}:${stat.size}:${stat.mtimeMs}:${matched.profile.name}`)
    .digest("hex")
    .slice(0, 16);
  const outPath = path.join(cacheDir, `${path.basename(resolvedPath, path.extname(resolvedPath))}-${cacheHash}.sqlite`);
  if (fs.existsSync(outPath) && fs.statSync(outPath).size === Math.floor(stat.size / PAGE_SIZE) * PAGE_SIZE) {
    return { readablePath: outPath, format: matched.profile.name, decrypted: true, cached: true };
  }

  const srcFd = fs.openSync(resolvedPath, "r");
  const dstFd = fs.openSync(outPath, "w");
  const pageBuf = Buffer.alloc(PAGE_SIZE);
  const totalPages = Math.floor(stat.size / PAGE_SIZE);
  try {
    for (let i = 0; i < totalPages; i += 1) {
      fs.readSync(srcFd, pageBuf, 0, PAGE_SIZE, i * PAGE_SIZE);
      const dec = decryptPage(pageBuf, i + 1, matched.keys.encKey, matched.profile);
      fs.writeSync(dstFd, dec, 0, PAGE_SIZE, i * PAGE_SIZE);
    }
  } finally {
    fs.closeSync(srcFd);
    fs.closeSync(dstFd);
  }

  return { readablePath: outPath, format: matched.profile.name, decrypted: true };
}

function mapWeChat3Type(typeNum) {
  const t = Number(typeNum);
  if (t === 1) return "text";
  if (t === 3) return "image";
  if (t === 34) return "voice";
  if (t === 43) return "video";
  if (t === 47) return "emoji";
  if (t === 49) return "file";
  if (t === 10000) return "system";
  return "text";
}

export function inspectWeChatDb({ dbPath, keyHex, cipherVersion = "auto", cacheDir }) {
  const prep = prepareReadableSqlite({ dbPath, keyHex, cipherVersion, cacheDir });
  const db = new DatabaseSync(prep.readablePath, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => String(r.name));

    const hasWeChat3Msg = tables.includes("MSG");
    const wechat4MsgTables = tables.filter((t) => /^Msg_[0-9a-fA-F]+$/.test(t));

    let schemaType = "generic-sqlite";
    let estimatedMessages = 0;
    if (hasWeChat3Msg) {
      schemaType = "wechat-3.x-msg";
      estimatedMessages = Number(db.prepare("SELECT COUNT(*) AS c FROM MSG").get()?.c || 0);
    } else if (wechat4MsgTables.length > 0) {
      schemaType = "wechat-4.x-msg";
      for (const tbl of wechat4MsgTables.slice(0, 50)) {
        estimatedMessages += Number(db.prepare(`SELECT COUNT(*) AS c FROM "${tbl}"`).get()?.c || 0);
      }
    }

    return {
      ok: true,
      format: prep.format,
      decrypted: prep.decrypted,
      schemaType,
      tableCount: tables.length,
      tables: tables.slice(0, 30),
      estimatedMessages,
    };
  } finally {
    db.close();
  }
}

export function extractWeChatMessages({ dbPath, keyHex, cipherVersion = "auto", cacheDir, limit = 500 }) {
  const prep = prepareReadableSqlite({ dbPath, keyHex, cipherVersion, cacheDir });
  const db = new DatabaseSync(prep.readablePath, { readOnly: true });
  const maxRows = Math.min(5000, Math.max(1, Number(limit || 500)));

  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => String(r.name));

    const chatsMap = new Map();
    const messages = [];

    if (tables.includes("MSG")) {
      const rows = db
        .prepare(
          `SELECT localId, MsgSvrID, Type, IsSender, CreateTime, StrTalker, StrContent
           FROM MSG
           ORDER BY CreateTime DESC
           LIMIT ?`
        )
        .all(maxRows);

      for (const r of rows.reverse()) {
        const talker = String(r.StrTalker || "unknown");
        const chatId = `wxdb_${talker}`;
        const ts = Number(r.CreateTime) > 0 ? new Date(Number(r.CreateTime) * 1000).toISOString() : new Date().toISOString();
        const isSelf = Number(r.IsSender) === 1;
        const content = String(r.StrContent || "");

        if (!chatsMap.has(chatId)) {
          chatsMap.set(chatId, {
            id: chatId,
            targetId: talker,
            title: talker,
            isGroup: talker.endsWith("@chatroom"),
            lastMessage: content,
            lastTime: ts,
            messageCount: 0,
          });
        }
        const chat = chatsMap.get(chatId);
        chat.lastMessage = content;
        chat.lastTime = ts;
        chat.messageCount += 1;

        messages.push({
          id: `wx3_${r.MsgSvrID || r.localId}`,
          chatId,
          senderId: isSelf ? "self" : talker,
          senderName: isSelf ? "我" : talker,
          isSelf,
          type: mapWeChat3Type(r.Type),
          content,
          timestamp: ts,
        });
      }
    } else {
      const msgTables = tables.filter((t) => /^Msg_[0-9a-fA-F]+$/.test(t));
      const nameById = new Map();
      if (tables.includes("Name2Id")) {
        for (const row of db.prepare("SELECT rowid, user_name FROM Name2Id").all()) {
          nameById.set(Number(row.rowid), String(row.user_name || ""));
        }
      }

      let remaining = maxRows;
      for (const tbl of msgTables) {
        if (remaining <= 0) break;
        const rows = db
          .prepare(
            `SELECT local_id, CAST(server_id AS TEXT) AS server_id, local_type, create_time, message_content, real_sender_id
             FROM "${tbl}"
             ORDER BY create_time DESC
             LIMIT ?`
          )
          .all(Math.min(remaining, 200));

        const chatId = `wx4_${tbl}`;
        for (const r of rows.reverse()) {
          const sender = nameById.get(Number(r.real_sender_id)) || `sender_${r.real_sender_id ?? 0}`;
          const ts = Number(r.create_time) > 0 ? new Date(Number(r.create_time) * 1000).toISOString() : new Date().toISOString();
          const content = Buffer.isBuffer(r.message_content)
            ? r.message_content.toString("utf8")
            : String(r.message_content || "");

          if (!chatsMap.has(chatId)) {
            chatsMap.set(chatId, {
              id: chatId,
              targetId: tbl,
              title: tbl,
              isGroup: false,
              lastMessage: content,
              lastTime: ts,
              messageCount: 0,
            });
          }
          const chat = chatsMap.get(chatId);
          chat.lastMessage = content;
          chat.lastTime = ts;
          chat.messageCount += 1;

          messages.push({
            id: `wx4_${tbl}_${r.server_id || r.local_id}`,
            chatId,
            senderId: sender,
            senderName: sender,
            isSelf: false,
            type: mapWeChat3Type(r.local_type),
            content,
            timestamp: ts,
          });
          remaining -= 1;
        }
      }
    }

    return {
      format: prep.format,
      decrypted: prep.decrypted,
      chats: [...chatsMap.values()],
      messages,
    };
  } finally {
    db.close();
  }
}
