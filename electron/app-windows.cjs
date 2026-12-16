"use strict";

const { randomUUID } = require("node:crypto");

const INITIAL_ACCOUNT_ARG = "--wcda-window-account=";
const MAX_ACCOUNT_LENGTH = 256;

function normalizeWindowAccount(value) {
  const account = String(value ?? "").trim();
  if (!account || account.length > MAX_ACCOUNT_LENGTH) return "";
  if (/[\x00-\x1f\x7f]/.test(account)) return "";
  return account;
}

function initialAccountArgument(account) {
  const normalized = normalizeWindowAccount(account);
  return normalized ? `${INITIAL_ACCOUNT_ARG}${encodeURIComponent(normalized)}` : "";
}

function createAppWindowRegistry() {
  const ordered = [];
  const loginScopes = new WeakMap();
  const viewerOwners = new Map();
  let firstWindowRegistered = false;

  const alive = (win) => !!win && !(typeof win.isDestroyed === "function" && win.isDestroyed());

  const prune = () => {
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      if (!alive(ordered[i])) ordered.splice(i, 1);
    }
  };

  const liveViewers = () => {
    prune();
    const result = [];
    for (const [viewer, owner] of viewerOwners) {
      if (!alive(viewer)) viewerOwners.delete(viewer);
      else if (ordered.includes(owner)) result.push(viewer);
    }
    return result;
  };

  return {
    add(win) {
      if (!alive(win) || ordered.includes(win)) return;
      if (!loginScopes.has(win)) {
        loginScopes.set(win, firstWindowRegistered ? randomUUID() : "");
        firstWindowRegistered = true;
      }
      ordered.push(win);
    },
    loginScope(win) {
      if (viewerOwners.has(win)) {
        return liveViewers().includes(win) ? loginScopes.get(viewerOwners.get(win)) || "" : "";
      }
      return loginScopes.get(win) || "";
    },
    addViewer(viewer, owner) {
      prune();
      if (!alive(viewer) || !alive(owner) || !ordered.includes(owner) || ordered.includes(viewer)) {
        return false;
      }
      viewerOwners.set(viewer, owner);
      return true;
    },
    removeViewer(viewer) {
      viewerOwners.delete(viewer);
    },
    remove(win) {
      const idx = ordered.indexOf(win);
      if (idx >= 0) ordered.splice(idx, 1);
    },
    focus(win) {
      const idx = ordered.indexOf(win);
      if (idx < 0) return;
      ordered.splice(idx, 1);
      ordered.push(win);
    },
    list() {
      prune();
      return [...ordered];
    },
    primary() {
      prune();
      return ordered.at(-1) || null;
    },
    count() {
      prune();
      return ordered.length;
    },
    fromWebContentsId(id) {
      const target = Number(id);
      if (!Number.isInteger(target)) return null;
      return [...this.list(), ...liveViewers()].find((win) => Number(win.webContents?.id) === target) || null;
    },
    othersAlive(win) {
      return this.list().some((other) => other !== win);
    },
  };
}

function secondInstanceAction({ windows, launching }) {
  if (launching) return "show";
  const list = Array.isArray(windows) ? windows : [];
  const anyVisible = list.some((win) => {
    try {
      return !!win.isVisible();
    } catch {
      return false;
    }
  });
  return anyVisible ? "open-new" : "show";
}

module.exports = {
  INITIAL_ACCOUNT_ARG,
  createAppWindowRegistry,
  initialAccountArgument,
  normalizeWindowAccount,
  secondInstanceAction,
};
