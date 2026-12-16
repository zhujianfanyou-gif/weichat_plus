"use strict";

const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { app, BrowserWindow, dialog, ipcMain, Notification, shell } = require("electron");
const {
  createAppWindowRegistry,
  initialAccountArgument,
  normalizeWindowAccount,
  secondInstanceAction,
} = require("./app-windows.cjs");

const DEFAULT_PORT = 10392;
const registry = createAppWindowRegistry();

let backendProcess = null;
let backendPort = DEFAULT_PORT;
let mcpLanAccess = false;
let launching = true;
let outputDir = path.join(app.getPath("userData"), "output");
let notificationSettings = { enabled: true, sound: true, position: "bottom-right" };

function ensureOutputDir() {
  fs.mkdirSync(outputDir, { recursive: true });
}

function checkBackendHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/health`, { timeout: 1500 }, (res) => {
      let body = "";
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => {
        try {
          const parsed = JSON.parse(body);
          resolve(
            res.statusCode === 200 &&
              parsed?.status === "healthy" &&
              parsed?.service === "微信解密工具"
          );
        } catch {
          resolve(false);
        }
      });
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForBackend(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkBackendHealth(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function startBackend() {
  ensureOutputDir();
  if (await checkBackendHealth(backendPort)) return true;

  const serverScript = path.join(__dirname, "..", "backend", "server.mjs");
  backendProcess = spawn(process.execPath, [serverScript, "--port", String(backendPort)], {
    env: {
      ...process.env,
      WCDA_PORT: String(backendPort),
      WCDA_OUTPUT_DIR: outputDir,
      WCDA_MCP_LAN: mcpLanAccess ? "1" : "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  backendProcess.on("exit", () => {
    backendProcess = null;
  });

  return waitForBackend(backendPort);
}

function createMainWindow(account = "") {
  const normalizedAccount = normalizeWindowAccount(account);
  const additionalArguments = [];
  const accountArg = initialAccountArgument(normalizedAccount);
  if (accountArg) additionalArguments.push(accountArg);

  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: "WeChat Data Analysis (Reimplemented)",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#f5f6f8",
      symbolColor: "#1f2937",
      height: 40,
    },
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments,
    },
  });

  registry.add(win);
  win.on("focus", () => registry.focus(win));
  win.on("closed", () => registry.remove(win));

  win.loadURL(`http://127.0.0.1:${backendPort}/`);
  return win;
}

function registerIpcHandlers() {
  ipcMain.handle("window:minimize", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.handle("window:toggleMaximize", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });

  ipcMain.handle("window:close", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.handle("window:isMaximized", (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() || false;
  });

  ipcMain.handle("window:setTitleBarTheme", (event, theme) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || typeof win.setTitleBarOverlay !== "function") return;
    const isDark = theme === "dark";
    win.setTitleBarOverlay({
      color: isDark ? "#111827" : "#f5f6f8",
      symbolColor: isDark ? "#f3f4f6" : "#1f2937",
      height: 40,
    });
  });

  ipcMain.handle("window:openNew", (_event, options) => {
    const win = createMainWindow(options?.account || "");
    return { ok: true, id: win.id };
  });

  ipcMain.handle("media-viewer:open", (event, payload) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const viewer = new BrowserWindow({
      width: 900,
      height: 680,
      parent: owner || undefined,
      title: payload?.title || "媒体查看器",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    if (owner) registry.addViewer(viewer, owner);
    viewer.on("closed", () => registry.removeViewer(viewer));
    const safeUrl = String(payload?.url || "");
    if (safeUrl.startsWith("http://127.0.0.1:") || safeUrl.startsWith("data:")) {
      viewer.loadURL(safeUrl);
    } else {
      viewer.loadURL("data:text/html;charset=utf-8," + encodeURIComponent("<h3>无效媒体地址</h3>"));
    }
    return { ok: true };
  });

  ipcMain.handle("backend:getPort", () => backendPort);
  ipcMain.handle("backend:setPort", (_event, port) => {
    const parsed = Number(port);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      return { ok: false, error: "端口号需在 1024-65535 之间" };
    }
    backendPort = parsed;
    return { ok: true, port: backendPort };
  });

  ipcMain.handle("backend:getMcpLanAccess", () => mcpLanAccess);
  ipcMain.handle("backend:setMcpLanAccess", (_event, enabled) => {
    mcpLanAccess = !!enabled;
    return { ok: true, enabled: mcpLanAccess };
  });

  ipcMain.handle("app:getOutputDir", () => outputDir);
  ipcMain.handle("app:setOutputDir", (_event, dir) => {
    const target = String(dir || "").trim();
    if (!target) return { ok: false, error: "目录不能为空" };
    outputDir = target;
    ensureOutputDir();
    return { ok: true, outputDir };
  });
  ipcMain.handle("app:openOutputDir", () => {
    ensureOutputDir();
    return shell.openPath(outputDir);
  });

  ipcMain.handle("dialog:chooseDirectory", async (event, options) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: options?.title || "选择目录",
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? { canceled: true, path: "" } : { canceled: false, path: result.filePaths[0] };
  });

  ipcMain.handle("app:openExternalUrl", (_event, url) => {
    try {
      const parsed = new URL(url);
      if (["http:", "https:"].includes(parsed.protocol)) {
        return shell.openExternal(parsed.href);
      }
    } catch {}
    return false;
  });

  ipcMain.handle("notifications:getSettings", () => ({ success: true, settings: notificationSettings }));
  ipcMain.handle("notifications:updateSettings", (_event, patch) => {
    notificationSettings = { ...notificationSettings, ...patch };
    return { success: true, settings: notificationSettings };
  });
  ipcMain.handle("notifications:test", () => {
    if (Notification.isSupported()) {
      new Notification({
        title: "WeChat Data Analysis",
        body: "桌面通知测试成功",
      }).show();
    }
    return { success: true };
  });
  ipcMain.on("notifications:reportView", () => {});
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const action = secondInstanceAction({ windows: registry.list(), launching });
    if (action === "open-new") {
      createMainWindow();
    } else {
      const primary = registry.primary();
      if (primary) {
        if (primary.isMinimized()) primary.restore();
        primary.show();
        primary.focus();
      }
    }
  });

  app.whenReady().then(async () => {
    registerIpcHandlers();
    await startBackend();
    createMainWindow();
    launching = false;
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", () => {
    if (backendProcess && !backendProcess.killed) {
      backendProcess.kill();
    }
  });
}
