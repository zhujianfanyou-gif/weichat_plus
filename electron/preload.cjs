"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

function readInitialWindowAccount() {
  const prefix = "--wcda-window-account=";
  const arg = (process.argv || []).find((item) => String(item || "").startsWith(prefix));
  if (!arg) return "";
  try {
    const account = decodeURIComponent(String(arg).slice(prefix.length)).trim();
    return account.length <= 256 && !/[\x00-\x1f\x7f]/.test(account) ? account : "";
  } catch {
    return "";
  }
}

contextBridge.exposeInMainWorld("wechatDesktop", {
  __brand: "WeChatDataAnalysisDesktop",
  platform: process.platform,
  initialAccount: readInitialWindowAccount(),
  windowControlsMode: "overlay",

  minimize: () => ipcRenderer.invoke("window:minimize"),
  toggleMaximize: () => ipcRenderer.invoke("window:toggleMaximize"),
  close: () => ipcRenderer.invoke("window:close"),
  isMaximized: () => ipcRenderer.invoke("window:isMaximized"),
  setTitleBarTheme: (theme) => ipcRenderer.invoke("window:setTitleBarTheme", String(theme || "")),
  openNewWindow: (options = {}) =>
    ipcRenderer.invoke("window:openNew", { account: String(options?.account ?? "") }),

  openMediaViewer: (payload) =>
    ipcRenderer.invoke("media-viewer:open", payload).catch((err) => ({
      ok: false,
      error: String(err?.message || err || "无法打开查看窗口"),
    })),

  getBackendPort: () => ipcRenderer.invoke("backend:getPort"),
  setBackendPort: (port) => ipcRenderer.invoke("backend:setPort", Number(port)),
  getMcpLanAccess: () => ipcRenderer.invoke("backend:getMcpLanAccess"),
  setMcpLanAccess: (enabled) => ipcRenderer.invoke("backend:setMcpLanAccess", !!enabled),

  getOutputDir: () => ipcRenderer.invoke("app:getOutputDir"),
  setOutputDir: (dir) => ipcRenderer.invoke("app:setOutputDir", String(dir ?? "")),
  openOutputDir: () => ipcRenderer.invoke("app:openOutputDir"),
  chooseDirectory: (options = {}) => ipcRenderer.invoke("dialog:chooseDirectory", options),
  openExternalUrl: (url) => ipcRenderer.invoke("app:openExternalUrl", String(url ?? "")),
  getPathForFile: (file) => webUtils.getPathForFile(file),

  notifications: {
    getSettings: (account) => ipcRenderer.invoke("notifications:getSettings", String(account || "")),
    update: (patch) =>
      ipcRenderer.invoke("notifications:updateSettings", patch && typeof patch === "object" ? patch : {}),
    test: () => ipcRenderer.invoke("notifications:test"),
    reportView: (view) =>
      ipcRenderer.send("notifications:reportView", {
        account: String(view?.account || ""),
        chatId: String(view?.chatId || ""),
      }),
  },
});
