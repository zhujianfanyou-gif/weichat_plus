import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PS_SCRIPT = path.join(__dirname, "wechat-uia-sender.ps1");

let sendQueue = Promise.resolve();

export function sendViaWeChatDesktop({ targetName, text }) {
  const name = String(targetName || "").trim();
  const body = String(text || "").trim();
  if (!name || !body) {
    return Promise.resolve({ ok: false, error: "缺少接收人名称或消息内容" });
  }
  if (process.platform !== "win32") {
    return Promise.resolve({ ok: false, error: "当前仅支持 Windows 电脑端微信自动发送" });
  }

  const run = () =>
    new Promise((resolve) => {
      const targetB64 = Buffer.from(name, "utf8").toString("base64");
      const textB64 = Buffer.from(body, "utf8").toString("base64");
      execFile(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-File", PS_SCRIPT, "-TargetBase64", targetB64, "-TextBase64", textB64],
        { timeout: 15_000, windowsHide: true },
        (err, stdout, stderr) => {
          const raw = String(stdout || "").trim();
          try {
            const parsed = JSON.parse(raw.split(/\r?\n/).pop() || "{}");
            if (parsed && typeof parsed.ok === "boolean") {
              resolve(parsed);
              return;
            }
          } catch {}
          if (err) {
            resolve({ ok: false, error: String(stderr || err.message || "调用微信窗口发送失败").trim() });
            return;
          }
          resolve({ ok: true, targetName: name });
        }
      );
    });

  // Serialize UIA sends so concurrent sends never collide on clipboard/focus
  const next = sendQueue.then(run, run);
  sendQueue = next.catch(() => {});
  return next;
}
