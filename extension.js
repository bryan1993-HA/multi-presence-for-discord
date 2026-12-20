'use strict';
// Loader: runs core.js. In development only (a ".dev-hot-reload" file next to this one, never shipped),
// it also reloads core.js as soon as the file changes, so an update needs no window reload.
// The window's entry (id, opening time) survives reloads.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CORE = path.join(__dirname, 'core.js');
const state = { id: crypto.randomUUID(), name: '', openedAt: Date.now(), lastFocus: Date.now(), beat: 0 };
let core = null;
let subs = [];
let reloadTimer = null;
let globalState = null;

function loadCore() {
  delete require.cache[require.resolve(CORE)];
  return require(CORE);
}

function start(mod) {
  const ctx = { subscriptions: [], globalState };
  mod.activate(ctx, state);
  core = mod;
  subs = ctx.subscriptions;
}

function stop(keepFile) {
  if (core) { try { core.deactivate(keepFile); } catch { /* ignore */ } }
  for (const d of subs) { try { d.dispose(); } catch { /* ignore */ } }
  core = null;
  subs = [];
}

function hotReload() {
  let next;
  try { next = loadCore(); } catch (e) {
    vscode.window.showWarningMessage(vscode.l10n.t('Multi Presence for Discord: invalid new version, previous one kept ({0})', e.message));
    return;
  }
  stop(true);
  start(next);
}

function activate(context) {
  globalState = context.globalState;
  start(loadCore());
  if (!fs.existsSync(path.join(__dirname, '.dev-hot-reload'))) return;
  fs.watchFile(CORE, { interval: 2000 }, (cur, prev) => {
    if (cur.mtimeMs === prev.mtimeMs) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(hotReload, 500);
  });
  context.subscriptions.push({ dispose: () => fs.unwatchFile(CORE) });
}

function deactivate() {
  fs.unwatchFile(CORE);
  stop(false);
}

module.exports = { activate, deactivate };
