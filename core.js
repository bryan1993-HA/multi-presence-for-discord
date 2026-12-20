'use strict';
// Multi Presence for Discord core (hot-reloaded by extension.js).
// Every VS Code window writes its project to a shared folder; the oldest window (the "leader")
// sends one Discord card listing them all, 2 per page, rotating every few seconds.
const vscode = require('vscode');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// Windows: %TEMP% is already private to the user. Elsewhere /tmp is shared: one folder per uid, mode 0700.
const UID = typeof process.getuid === 'function' ? process.getuid() : null;
const DIR = path.join(os.tmpdir(), UID === null ? 'discord-multi-presence' : `discord-multi-presence-${UID}`);
const TICK_MS = 15000;      // heartbeat + leader check
const STALE_MS = 40000;     // a window silent for 40 s is considered closed
const DELETE_MS = 5 * 60000;
const PER_PAGE = 2;         // Discord shows 2 text lines under the title
const RESUME_MS = 2 * 60000; // a project reopened within 2 min keeps its duration (window reload)

let self = null;            // { id, name, openedAt, lastFocus, beat } kept by the loader across hot reloads
let rpc = null;
let tickTimer = null;
let rotateTimer = null;
let leader = false;
let entries = [];
let page = 0;
let lastPayload = '';

// ---------- Discord IPC ----------
class DiscordIpc {
  constructor(clientId, onFatal) {
    this.clientId = clientId;
    this.onFatal = onFatal;
    this.socket = null;
    this.ready = false;
    this.buf = Buffer.alloc(0);
    this.pending = undefined;
  }

  pipePath(i) {
    if (process.platform === 'win32') return `\\\\?\\pipe\\discord-ipc-${i}`;
    const base = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || '/tmp';
    return path.join(base, `discord-ipc-${i}`);
  }

  connect(i = 0) {
    if (this.socket) return;
    if (i === 0) this.unreachable = false;
    if (i > 9) { this.unreachable = true; return; }   // no Discord pipe answered
    const sock = net.createConnection(this.pipePath(i));
    sock.once('connect', () => {
      this.socket = sock;
      this.send(0, { v: 1, client_id: this.clientId });
    });
    sock.on('data', (d) => this.onData(d));
    sock.on('error', () => {
      if (this.socket !== sock) { sock.destroy(); this.connect(i + 1); }
    });
    sock.on('close', () => { if (this.socket === sock) this.reset(); });
  }

  reset() {
    if (this.socket) this.socket.destroy();
    this.socket = null;
    this.ready = false;
    this.buf = Buffer.alloc(0);
  }

  send(op, obj) {
    if (!this.socket) return;
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(body.length, 4);
    this.socket.write(Buffer.concat([head, body]));
  }

  onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 8) {
      const op = this.buf.readInt32LE(0);
      const len = this.buf.readInt32LE(4);
      if (this.buf.length < 8 + len) return;
      let msg = {};
      try { msg = JSON.parse(this.buf.subarray(8, 8 + len).toString('utf8')); } catch { /* ignore */ }
      this.buf = this.buf.subarray(8 + len);
      if (op === 3) this.send(4, msg);                       // ping -> pong
      else if (op === 2) {                                   // close (e.g. bad client id)
        this.onFatal(msg && msg.message ? msg.message : t('connection closed by Discord'));
        this.reset();
        return;
      } else if (op === 1 && msg.evt === 'READY') {
        this.ready = true;
        if (this.pending !== undefined) this.setActivity(this.pending);
      }
    }
  }

  setActivity(activity) {
    this.pending = activity;
    if (!this.ready) return;
    this.send(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: activity || undefined }, nonce: crypto.randomUUID() });
  }

  close() {
    if (this.ready) this.setActivity(null);
    const s = this.socket;
    this.socket = null;
    this.ready = false;
    if (s) setTimeout(() => s.destroy(), 200);
  }
}

// ---------- shared state between windows ----------
function cfg() { return vscode.workspace.getConfiguration('discordMultiPresence'); }

function projectName() {
  let n = vscode.workspace.name || '';
  if (cfg().get('stripRemoteSuffix', true)) n = n.replace(/\s*\[[^\]]*\]\s*$/, '');
  return n.trim();
}

// True when DIR exists (created if needed) and, on POSIX, is a real folder owned by us that nobody else can
// write to or read. Otherwise the folder is not used at all (someone may have planted it or a symlink).
function dirOk(create) {
  try {
    if (create) fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(DIR);
    if (!st.isDirectory()) return false;
    if (UID === null) return true;
    return st.uid === UID && (st.mode & 0o077) === 0;
  } catch { return false; }
}

// Files in DIR may be partial or forged: keep only well-formed entries.
function validEntry(e) {
  return !!e && typeof e === 'object'
    && typeof e.id === 'string' && /^[\w-]{1,64}$/.test(e.id)
    && typeof e.name === 'string' && e.name.length <= 256
    && Number.isFinite(e.openedAt) && Number.isFinite(e.beat || 0)
    && (e.lastFocus === undefined || Number.isFinite(e.lastFocus))
    && (e.closedAt === undefined || Number.isFinite(e.closedAt));
}

function readEntry(p) {
  const e = JSON.parse(fs.readFileSync(p, 'utf8'));
  return validEntry(e) ? e : null;
}

function writeSelf() {
  self.name = projectName();
  self.beat = Date.now();
  const file = path.join(DIR, `${self.id}.json`);
  if (!self.name) { try { fs.unlinkSync(file); } catch { /* none */ } return; }
  if (!dirOk(true)) return;
  try {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(self));
    fs.renameSync(tmp, file);
  } catch { /* next tick */ }
}

function readAll() {
  const now = Date.now();
  const out = [];
  let files = [];
  if (!dirOk(false)) return out;
  try { files = fs.readdirSync(DIR); } catch { return out; }
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    const p = path.join(DIR, f);
    try {
      const e = readEntry(p);
      if (!e) continue;
      if (e.closedAt) {                                      // closed window, kept for resume
        if (now - e.closedAt > RESUME_MS) fs.unlinkSync(p);
        continue;
      }
      const age = now - (e.beat || 0);
      if (age > DELETE_MS) { fs.unlinkSync(p); continue; }
      if (age <= STALE_MS && e.name) out.push(e);
    } catch { /* partial or deleted */ }
  }
  return out;
}

function isLeader(all) {
  if (!self.name) return false;
  const first = all.slice().sort((a, b) => (a.openedAt - b.openedAt) || a.id.localeCompare(b.id))[0];
  return !!first && first.id === self.id;
}

// ---------- card text ----------
function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return '< 1 min';
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

// ---------- languages ----------
// VS Code messages: vscode.l10n (English source, translations in l10n/bundle.l10n.<lang>.json).
function t(msg, ...args) {
  if (vscode.l10n && typeof vscode.l10n.t === 'function') return vscode.l10n.t(msg, ...args);
  return msg.replace(/\{(\d+)\}/g, (_, i) => String(args[i]));
}

// Card text is read by Discord friends: its own language setting ("auto" = VS Code's language).
const plural = (n, word) => `${word}${n > 1 ? 's' : ''}`;
const CARD_TEXT = {
  en: {
    private: 'Private project',
    more: (n) => `+${n} ${plural(n, 'project')}`,
    open: (n) => `${n} open ${plural(n, 'project')}`,
  },
  fr: {
    private: 'Projet privé',
    more: (n) => `+${n} ${plural(n, 'projet')}`,
    open: (n) => `${n} ${plural(n, 'projet')} ${plural(n, 'ouvert')}`,
  },
};

function cardText() {
  let lang = cfg().get('cardLanguage', 'auto');
  if (!CARD_TEXT[lang]) lang = String((vscode.env && vscode.env.language) || 'en').slice(0, 2).toLowerCase();
  return CARD_TEXT[lang] || CARD_TEXT.en;
}

// ---------- privacy ----------
const PRIVATE = '\u0000private';   // marker replaced by the card's "private project" text

// Case-insensitive name match; "*" matches anything (e.g. "client-*").
function matches(pattern, name) {
  if (typeof pattern !== 'string' || !pattern.trim()) return false;
  const re = pattern.trim().split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp(`^${re}$`, 'i').test(name);
}

function listSetting(key) {
  const v = cfg().get(key, []);
  return Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [];
}

function aliasFor(name) {
  const map = cfg().get('aliases', {});
  if (!map || typeof map !== 'object') return '';
  for (const [k, v] of Object.entries(map)) {
    if (typeof v === 'string' && v.trim() && matches(k, name)) return v.trim();
  }
  return '';
}

// Name shown on the card, or null when the project must not appear at all.
// Order: hidden, then alias, then private.
function displayName(name) {
  if (listSetting('hidden').some((p) => matches(p, name))) return null;
  const alias = aliasFor(name);
  if (alias) return alias;
  if (listSetting('privateProjects').some((p) => matches(p, name))) return PRIVATE;
  return name;
}

function projects(all) {
  const byName = new Map();
  for (const e of all) {
    const cur = byName.get(e.name);
    if (!cur) byName.set(e.name, { name: e.name, openedAt: e.openedAt, lastFocus: e.lastFocus });
    else { cur.openedAt = Math.min(cur.openedAt, e.openedAt); cur.lastFocus = Math.max(cur.lastFocus, e.lastFocus); }
  }
  const out = [];
  const txt = cardText();
  for (const p of byName.values()) {
    const shown = displayName(p.name);
    if (shown !== null) out.push({ ...p, name: shown === PRIVATE ? txt.private : shown, real: p.name });
  }
  // Stable order (by opening time) so pages do not reshuffle while rotating...
  out.sort((a, b) => (a.openedAt - b.openedAt) || a.real.localeCompare(b.real));
  // ...except the active project (the window focused last) comes first, when there is a clear one.
  // It is chosen among all projects, hidden ones included: working in a hidden project marks nothing.
  const focus = (p) => Number(p.lastFocus) || 0;
  let top = null;
  let tie = false;
  for (const p of byName.values()) {
    if (focus(p) <= 0) continue;
    if (!top || focus(p) > focus(top)) { top = p; tie = false; } else if (focus(p) === focus(top)) tie = true;
  }
  const i = top && !tie ? out.findIndex((p) => p.real === top.name) : -1;
  if (i >= 0) {
    const [active] = out.splice(i, 1);
    active.active = true;
    out.unshift(active);
  }
  return out;
}

// Up to 2 link buttons (Discord limits: label <= 32 characters, URL <= 512, http or https only).
// Invalid entries are skipped rather than sent: Discord rejects the whole activity otherwise.
function cardButtons() {
  const list = cfg().get('buttons', []);
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const b of list) {
    if (out.length === 2) break;
    if (!b || typeof b !== 'object' || typeof b.label !== 'string' || typeof b.url !== 'string') continue;
    const label = b.label.trim();
    const url = b.url.trim();
    if (!label || [...label].length > 32 || url.length > 512) continue;
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    } catch { continue; }
    out.push({ label, url });
  }
  return out;
}

function buildActivity(all, pageIndex) {
  const now = Date.now();
  const txt = cardText();
  const list = projects(all);
  if (!list.length) return null;
  // Marker before the active project, only when there is more than one project to tell apart.
  const markerSetting = cfg().get('activeMarker', '✏️');
  const marker = typeof markerSetting === 'string' ? [...markerSetting.trim()].slice(0, 8).join('') : '';
  const items = list.map((p) => `${p.active && marker && list.length > 1 ? `${marker} ` : ''}${p.name} · ${duration(now - p.openedAt)}`);

  const pages = Math.ceil(items.length / PER_PAGE);
  const k = ((pageIndex % pages) + pages) % pages;
  const shown = items.slice(k * PER_PAGE, k * PER_PAGE + PER_PAGE);
  const others = items.length - shown.length;
  const more = others > 0 ? txt.more(others) : '';

  const clip = (s) => (s.length > 128 ? s.slice(0, 127) + '…' : s.padEnd(2, ' '));
  let details = shown[0];
  let state = shown[1] || '';
  if (more) state = state ? `${state} | ${more}` : more;

  // An image is a public HTTPS URL or the key of an asset uploaded to the Discord app ("logo").
  const large = (cfg().get('largeImage', 'logo') || '').trim();
  const small = (cfg().get('smallImage', 'logo') || '').trim();
  const activity = {
    details: clip(details),
    timestamps: { start: Math.min(...list.map((p) => p.openedAt)) },
    assets: {
      large_image: large || undefined,
      large_text: clip(items.join(' | ')),
      small_image: small && small !== large ? small : undefined,
      small_text: txt.open(items.length),
    },
  };
  if (state) activity.state = clip(state);
  const buttons = cardButtons();
  if (buttons.length) activity.buttons = buttons;
  return activity;
}

// ---------- main loop ----------
function stopRpc() {
  if (rpc) { rpc.close(); rpc = null; }
  lastPayload = '';
}

// ---------- pause + status bar ----------
// The pause is a user setting: shared by every window at once, and kept after a restart.
function isPaused() { return cfg().get('paused', false) === true; }

// What the leader sends: nothing while paused.
function currentActivity(all, pageIndex) {
  return isPaused() ? null : buildActivity(all, pageIndex);
}

// The leader shares the Discord connection state so every window's button can show it.
const STATUS_FILE = 'leader.status';
let statusItem = null;

function writeStatus() {
  if (!dirOk(true)) return;
  // "connected" is false only once every Discord pipe failed: not while the connection is starting.
  const status = { connected: !(rpc && rpc.unreachable), projects: projects(entries).length, at: Date.now() };
  try { fs.writeFileSync(path.join(DIR, STATUS_FILE), JSON.stringify(status)); } catch { /* next tick */ }
}

function readStatus() {
  try {
    if (!dirOk(false)) return null;
    const s = JSON.parse(fs.readFileSync(path.join(DIR, STATUS_FILE), 'utf8'));
    const fresh = s && typeof s.connected === 'boolean' && Number.isFinite(s.at) && Date.now() - s.at < STALE_MS;
    return fresh ? { connected: s.connected, projects: Number.isInteger(s.projects) ? s.projects : 0 } : null;
  } catch { return null; }
}

function updateStatusBar() {
  if (!statusItem) return;
  const st = readStatus();
  if (isPaused()) {
    statusItem.text = '$(debug-pause) Discord';
    statusItem.tooltip = t('Discord card paused: click to resume or for more options.');
  } else if (st && !st.connected) {
    statusItem.text = '$(warning) Discord';
    statusItem.tooltip = t('Discord is not running or cannot be reached.');
  } else {
    statusItem.text = '$(broadcast) Discord';
    statusItem.tooltip = st ? t('Discord card visible: {0} project(s).', st.projects) : t('Multi Presence for Discord');
  }
}

async function setPaused(paused) {
  await cfg().update('paused', paused, vscode.ConfigurationTarget.Global);
}

// Command: the menu opened by the status bar button.
async function openMenu() {
  const paused = isPaused();
  const items = [
    paused
      ? { label: `$(play) ${t('Resume the card')}`, run: () => setPaused(false) }
      : { label: `$(debug-pause) ${t('Pause the card')}`, description: t('hides it from Discord'), run: () => setPaused(true) },
    { label: `$(lock) ${t('Privacy of this project…')}`, run: choosePrivacy },
    { label: `$(refresh) ${t('Reconnect to Discord')}`, run: reconnect },
    { label: `$(gear) ${t('Settings')}`, run: () => vscode.commands.executeCommand('workbench.action.openSettings', 'discordMultiPresence') },
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Multi Presence for Discord' });
  if (pick) await pick.run();
}

function reconnect() { stopRpc(); tick(); }

function push() {
  if (!leader || !rpc) return;
  const activity = currentActivity(entries, page);
  const payload = JSON.stringify(activity);
  if (payload !== lastPayload || !rpc.ready) {
    rpc.setActivity(activity);
    if (rpc.ready) lastPayload = payload;
  }
}

function rotate() {
  if (!leader) return;
  entries = readAll();
  const pages = Math.max(1, Math.ceil(projects(entries).length / PER_PAGE));
  page = (page + 1) % pages;
  push();
  writeStatus();
  updateStatusBar();
}

function tick() {
  writeSelf();
  entries = readAll();
  leader = isLeader(entries);
  if (!leader) { stopRpc(); updateStatusBar(); return; }
  warnConflicts().catch(() => { /* a message box that failed is not worth breaking the card */ });

  const clientId = String(cfg().get('clientId', '')).trim();
  if (!/^\d{15,22}$/.test(clientId)) { stopRpc(); return; }

  if (rpc && rpc.clientId !== clientId) stopRpc();
  if (!rpc) {
    rpc = new DiscordIpc(clientId, (why) => vscode.window.showWarningMessage(t('Multi Presence for Discord: {0}', why)));
  }
  if (!rpc.socket) { lastPayload = ''; rpc.connect(); }
  push();
  writeStatus();
  updateStatusBar();
}

function startRotation() {
  if (rotateTimer) clearInterval(rotateTimer);
  // Discord accepts about 5 updates per 20 s: never faster than one page every 4 s.
  const s = Math.max(4, Number(cfg().get('rotateSeconds', 4)) || 4);
  rotateTimer = setInterval(rotate, s * 1000);
}

// After a window reload, take back the opening time of the same project if it was closed
// (or stopped answering) less than RESUME_MS ago.
function resumeDuration() {
  const name = projectName();
  if (!name) return;
  const now = Date.now();
  let files = [];
  if (!dirOk(false)) return;
  try { files = fs.readdirSync(DIR); } catch { return; }
  for (const f of files) {
    if (!f.endsWith('.json') || f === `${self.id}.json`) continue;
    const p = path.join(DIR, f);
    try {
      const e = readEntry(p);
      if (!e || e.name !== name || !e.openedAt) continue;
      const closed = e.closedAt ? now - e.closedAt : null;
      const silent = now - (e.beat || 0);
      const crashed = !e.closedAt && silent > STALE_MS && silent < STALE_MS + RESUME_MS;
      if ((closed !== null && closed <= RESUME_MS) || crashed) {
        self.openedAt = Math.min(self.openedAt, e.openedAt);
        fs.unlinkSync(p);
      }
    } catch { /* partial or deleted */ }
  }
}

// ---------- other Discord extensions ----------
// Discord shows one activity per user: another Rich Presence extension would replace our card.
// Known ones can be turned off by a setting; others are guessed from their id or name.
const KNOWN_CONFLICTS = { 'leonardssh.vscord': 'vscord.enable', 'icrawl.discord-vscode': 'discord.enabled' };
const CONFLICT_RE = /discord.*(presence|rpc|status)|(presence|rpc).*discord/i;
let globalState = null;

function findConflicts(exts, getSetting) {
  const out = [];
  for (const e of exts || []) {
    const id = String((e && e.id) || '').toLowerCase();
    if (!id || /\.(discord-multi-presence|multi-presence-for-discord)$/.test(id)) continue;   // this one
    const name = (e.packageJSON && e.packageJSON.displayName) || e.id;
    const setting = KNOWN_CONFLICTS[id];
    if (setting ? getSetting(setting) !== false : e.isActive && (CONFLICT_RE.test(id) || CONFLICT_RE.test(name))) {
      out.push({ id: e.id, name, setting });
    }
  }
  return out;
}

async function warnConflicts() {
  if (self.conflictChecked) return;
  self.conflictChecked = true;   // once per window, kept across hot reloads
  if (globalState && globalState.get('noConflictWarning')) return;
  const all = (vscode.extensions && vscode.extensions.all) || [];
  const list = findConflicts(all, (k) => vscode.workspace.getConfiguration().get(k));
  if (!list.length) return;
  const off = t('Turn it off');
  const never = t('Don\'t show again');
  const pick = await vscode.window.showWarningMessage(
    t('Another Discord extension is active: {0}. Discord shows only one activity, so it will replace this card.',
      list.map((c) => c.name).join(', ')), off, never);
  if (pick === off) {
    for (const c of list) {
      if (c.setting) await vscode.workspace.getConfiguration().update(c.setting, false, vscode.ConfigurationTarget.Global);
      else await vscode.commands.executeCommand('extension.open', c.id);
    }
  } else if (pick === never && globalState) {
    await globalState.update('noConflictWarning', true);
  }
}

// Command: choose how the current project appears on the card (writes the user settings).
async function choosePrivacy() {
  const name = projectName();
  if (!name) { vscode.window.showInformationMessage(t('No project open in this window.')); return; }
  const pick = await vscode.window.showQuickPick([
    { label: t('Show its name'), mode: 'show' },
    { label: t('Show another name…'), mode: 'alias' },
    { label: t('Show "{0}"', cardText().private), mode: 'private' },
    { label: t('Do not show it'), mode: 'hidden' },
  ], { placeHolder: t('On the Discord card, "{0}" should…', name) });
  if (!pick) return;
  let alias = '';
  if (pick.mode === 'alias') {
    alias = (await vscode.window.showInputBox({ prompt: t('Name shown instead of "{0}"', name), value: aliasFor(name) }) || '').trim();
    if (!alias) return;
  }
  const same = (s) => typeof s === 'string' && s.trim().toLowerCase() === name.toLowerCase();
  const G = vscode.ConfigurationTarget.Global;
  const hidden = listSetting('hidden').filter((s) => !same(s));
  const priv = listSetting('privateProjects').filter((s) => !same(s));
  const aliases = { ...(cfg().get('aliases', {}) || {}) };
  for (const k of Object.keys(aliases)) if (same(k)) delete aliases[k];
  if (pick.mode === 'hidden') hidden.push(name);
  if (pick.mode === 'private') priv.push(name);
  if (pick.mode === 'alias') aliases[name] = alias;
  await cfg().update('hidden', hidden, G);
  await cfg().update('privateProjects', priv, G);
  await cfg().update('aliases', aliases, G);
  const now = displayName(name);
  const wanted = { show: name, alias, private: PRIVATE, hidden: null }[pick.mode];
  if (now !== wanted) {
    vscode.window.showWarningMessage(t('A "*" pattern in the settings still applies to "{0}".', name));
  }
}

function activate(context, state) {
  self = state;
  globalState = context.globalState || null;
  self.lastFocus = self.lastFocus || Date.now();
  if (!self.resumed) { self.resumed = true; resumeDuration(); }
  if (vscode.window.createStatusBarItem) {
    statusItem = vscode.window.createStatusBarItem('discordMultiPresence.status', vscode.StatusBarAlignment.Right, 100);
    statusItem.name = 'Multi Presence for Discord';
    statusItem.command = 'discordMultiPresence.menu';
    updateStatusBar();
    statusItem.show();
    context.subscriptions.push(statusItem);
  }
  tick();
  tickTimer = setInterval(tick, TICK_MS);
  startRotation();

  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((s) => { if (s.focused) { self.lastFocus = Date.now(); writeSelf(); } }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => writeSelf()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      // A new client id is handled by tick(); other settings only change the card: resend it.
      if (e.affectsConfiguration('discordMultiPresence')) { lastPayload = ''; startRotation(); tick(); updateStatusBar(); }
    }),
    vscode.commands.registerCommand('discordMultiPresence.menu', openMenu),
    vscode.commands.registerCommand('discordMultiPresence.togglePause', () => setPaused(!isPaused())),
    vscode.commands.registerCommand('discordMultiPresence.reconnect', reconnect),
    vscode.commands.registerCommand('discordMultiPresence.privacy', choosePrivacy)
  );
}

// keepFile: true on a hot reload (the new core keeps the same window entry).
function deactivate(keepFile) {
  if (tickTimer) clearInterval(tickTimer);
  if (rotateTimer) clearInterval(rotateTimer);
  tickTimer = rotateTimer = null;
  if (!keepFile && self) {
    // Leave a "closed" marker so a reload of this window can resume the duration.
    const file = path.join(DIR, `${self.id}.json`);
    try {
      if (self.name && dirOk(false)) fs.writeFileSync(file, JSON.stringify({ ...self, closedAt: Date.now() }));
      else fs.unlinkSync(file);
    } catch { /* none */ }
  }
  stopRpc();
  statusItem = null;   // disposed with the subscriptions
}

module.exports = { activate, deactivate, buildActivity, currentActivity, findConflicts };
