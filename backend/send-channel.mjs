import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(__dirname, "..", "data");
const SEND_MODE_FILE = path.join(DATA_DIR, "send-mode.json");

const VALID_MODES = new Set(["uia", "local"]);
const DEFAULT_SEND_MODE = "uia";

let cachedSendMode = null;

function normalizeSendMode(mode) {
  if (typeof mode !== "string") return "";
  const normalized = mode.trim().toLowerCase();
  return VALID_MODES.has(normalized) ? normalized : "";
}

function readSendModeFromDisk() {
  try {
    if (fs.existsSync(SEND_MODE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SEND_MODE_FILE, "utf8"));
      const valid = normalizeSendMode(parsed?.mode);
      if (valid) return valid;
    }
  } catch {}
  return DEFAULT_SEND_MODE;
}

function writeSendModeToDisk(mode) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(
    SEND_MODE_FILE,
    JSON.stringify({ mode, updatedAt: new Date().toISOString() }, null, 2),
    "utf8"
  );
}

export function getSendMode() {
  if (!cachedSendMode) cachedSendMode = readSendModeFromDisk();
  return cachedSendMode;
}

export function setSendMode(mode) {
  const valid = normalizeSendMode(mode);
  if (!valid) throw new Error(`Invalid send mode "${mode}". Expected "uia" or "local".`);
  cachedSendMode = valid;
  writeSendModeToDisk(valid);
  return cachedSendMode;
}

export async function dispatchTextSend({
  targetUser,
  targetName,
  text,
  sendViaWeChatDesktop,
  addLocalMessage,
}) {
  const sessionId = typeof targetUser === "string" ? targetUser.trim() : "";
  const displayName = typeof targetName === "string" && targetName.trim() ? targetName.trim() : sessionId;
  const content = typeof text === "string" ? text : "";

  if (!sessionId) throw new Error("targetUser is required for dispatchTextSend");
  if (!content.trim()) throw new Error("text must be a non-empty string");
  if (typeof addLocalMessage !== "function") throw new TypeError("addLocalMessage callback is required");

  const mode = getSendMode();
  const operationId = crypto.randomBytes(16).toString("hex");
  const createTime = Math.floor(Date.now() / 1000);

  let uiaResult = null;
  if (mode === "uia") {
    if (typeof sendViaWeChatDesktop !== "function") {
      throw new Error("sendViaWeChatDesktop handler is required when send mode is 'uia'");
    }
    uiaResult = await sendViaWeChatDesktop({ targetName: displayName, text: content });
    if (!uiaResult?.ok) {
      return {
        status: "failed",
        ok: false,
        mode,
        operationId,
        actionAttempted: true,
        outcomeUnknown: false,
        message: uiaResult?.error || "通过电脑端微信窗口发送失败",
      };
    }
  }

  const saved = await addLocalMessage({
    username: sessionId,
    content,
    isSent: true,
    createTime,
  });
  const msg = saved?.message || saved || {};
  const numericId = String(msg.serverId || msg.id || Date.now());

  return {
    status: "call_completed",
    ok: true,
    provider: mode === "uia" ? "windows-uia" : "local",
    mode,
    operationId,
    nativeStatus: 0,
    actionAttempted: true,
    outcomeUnknown: false,
    verificationTier: "server_response_accepted",
    localMessageSaved: true,
    localCacheApplicable: true,
    localMessageServerId: numericId,
    newMessageId: numericId,
    wechatSyncApplicable: mode === "uia",
    wechatMessageSaved: mode === "uia",
    deliveredTo: displayName,
    id: numericId,
    message: msg,
    ...(uiaResult ? { uia: uiaResult } : {}),
  };
}
