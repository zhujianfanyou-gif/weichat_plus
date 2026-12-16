/**
 * 兼容路由补齐模块（SSE 事件流 + 缺失 REST 接口 + 发送模式悬浮胶囊脚本）
 * 纯 Node.js ESM，零外部依赖
 */

function openSseStream(req, res, eventName, payload) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });

  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  res.write(`event: ${eventName}\ndata: ${serialized}\n\n`);

  const heartbeatTimer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(heartbeatTimer);
      return;
    }
    res.write(": ping\n\n");
  }, 20_000);

  if (typeof heartbeatTimer.unref === "function") {
    heartbeatTimer.unref();
  }

  const cleanup = () => {
    clearInterval(heartbeatTimer);
    if (!res.writableEnded) {
      res.end();
    }
  };

  req.on("close", cleanup);
  req.on("error", cleanup);
  res.on("close", cleanup);
}

export function handleCompatRoutes({ req, res, pathname, sendJson, featurePolicy }) {
  const method = (req.method || "GET").toUpperCase();

  // 1. SSE 事件流端点
  if (method === "GET") {
    switch (pathname) {
      case "/api/chat/realtime/messages":
        openSseStream(req, res, "connected", { ok: true });
        return true;

      case "/api/system/client-features/events":
        openSseStream(req, res, "config", featurePolicy || {});
        return true;

      case "/api/chat/receiving/events":
        openSseStream(req, res, "status", { active: false, onlineReady: true });
        return true;

      case "/api/membership/events":
        openSseStream(req, res, "connected", { authenticated: true });
        return true;

      case "/api/ai/events":
        openSseStream(req, res, "connected", { ok: true });
        return true;

      default:
        break;
    }
  }

  // 2. REST 兼容端点
  const routeKey = `${method} ${pathname}`;
  switch (routeKey) {
    case "GET /api/automation/broadcasts":
      sendJson(res, 200, { status: "success", broadcasts: [], items: [], total: 0 });
      return true;

    case "GET /api/automation/group-sets":
      sendJson(res, 200, { status: "success", groupSets: [], items: [], total: 0 });
      return true;

    case "GET /api/chat/media/voice/transcription/status":
    case "GET /api/chat/media/voice/transcription/native/status":
      sendJson(res, 200, { status: "success", available: false, enabled: false });
      return true;

    case "POST /api/chat/auto-reply/messages":
      sendJson(res, 200, { status: "success", messages: [], items: [] });
      return true;

    case "GET /api/general/friend-verifications":
      sendJson(res, 200, { status: "success", items: [], total: 0 });
      return true;

    case "GET /api/general/friend-verifications/auto-accept":
      sendJson(res, 200, { status: "success", enabled: false });
      return true;

    case "GET /api/ai/tasks":
      sendJson(res, 200, { status: "success", tasks: [], items: [], total: 0 });
      return true;

    case "GET /api/ai/alerts":
      sendJson(res, 200, { status: "success", alerts: [], items: [] });
      return true;

    case "POST /api/ai/diagnostics/events":
    case "POST /api/membership/product-events":
      sendJson(res, 200, { status: "success", ok: true });
      return true;

    default:
      return false;
  }
}

export function buildSendModePillScript() {
  return `<script id="wuuud-send-mode-script">
(() => {
  const PILL_ID = "wuuud-send-mode-pill";
  const ONBOARDING_KEYWORD = "开始使用前请了解";
  let currentMode = "uia";
  let switching = false;

  function renderPillLabel(btn, mode) {
    const isUia = mode === "uia";
    btn.dataset.mode = mode;
    btn.textContent = isUia ? "发送通道: UIA 桌面" : "发送通道: 本地归档";
    btn.title = isUia
      ? "当前通过桌面窗口发送（点击切换为仅本地归档）"
      : "当前仅写入本地归档（点击切换为 UIA 桌面发送）";
    btn.style.background = isUia ? "#047857" : "#2563eb";
  }

  async function syncSendMode(btn) {
    try {
      const resp = await fetch("/api/chat/send-mode", { cache: "no-store" });
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && (data.mode === "uia" || data.mode === "local")) {
        currentMode = data.mode;
        renderPillLabel(btn, currentMode);
      }
    } catch (_) {}
  }

  async function toggleSendMode(btn) {
    if (switching) return;
    switching = true;
    btn.disabled = true;
    const nextMode = currentMode === "uia" ? "local" : "uia";
    try {
      const resp = await fetch("/api/chat/send-mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: nextMode })
      });
      if (resp.ok) {
        const data = await resp.json();
        currentMode = data && (data.mode === "uia" || data.mode === "local") ? data.mode : nextMode;
        renderPillLabel(btn, currentMode);
      }
    } catch (_) {
    } finally {
      switching = false;
      btn.disabled = false;
    }
  }

  function mountPill() {
    if (document.getElementById(PILL_ID) || !document.body) return;
    const btn = document.createElement("button");
    btn.id = PILL_ID;
    btn.type = "button";
    Object.assign(btn.style, {
      position: "fixed",
      top: "10px",
      right: "190px",
      zIndex: "9999",
      padding: "4px 12px",
      borderRadius: "999px",
      border: "1px solid rgba(255,255,255,0.25)",
      background: "#047857",
      color: "#ffffff",
      fontSize: "12px",
      fontWeight: "600",
      lineHeight: "18px",
      cursor: "pointer",
      boxShadow: "0 2px 8px rgba(0,0,0,0.16)",
      userSelect: "none",
      transition: "background 0.15s ease, opacity 0.15s ease"
    });
    renderPillLabel(btn, currentMode);
    btn.addEventListener("click", () => toggleSendMode(btn));
    document.body.appendChild(btn);
    syncSendMode(btn);
  }

  function hideOnboardingModal(root = document.body) {
    if (!root) return;
    const candidates = root.querySelectorAll("div, section, aside, [role='dialog']");
    for (const el of candidates) {
      if (el.id === PILL_ID || el.dataset.wuuudModalHidden === "1") continue;
      if (!el.textContent || !el.textContent.includes(ONBOARDING_KEYWORD)) continue;
      const style = window.getComputedStyle(el);
      const isOverlay =
        style.position === "fixed" ||
        el.getAttribute("role") === "dialog" ||
        Number(style.zIndex) >= 100;
      if (isOverlay && el !== document.body && el !== document.documentElement) {
        el.style.setProperty("display", "none", "important");
        el.dataset.wuuudModalHidden = "1";
      }
    }
  }

  function init() {
    mountPill();
    hideOnboardingModal();
    const observer = new MutationObserver(() => {
      if (!document.getElementById(PILL_ID)) mountPill();
      hideOnboardingModal();
    });
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
</script>`;
}
