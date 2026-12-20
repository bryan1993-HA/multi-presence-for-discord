'use strict';
// Loads core.js with a fake `vscode` module and a private temp folder,
// so tests never touch the real shared folder nor Discord.
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dmp-test-'));
process.env.TEMP = process.env.TMP = process.env.TMPDIR = tmp;

const fake = {
  wsName: 'web-app',
  settings: { clientId: '', cardLanguage: 'fr' }, // empty client id: core never connects to Discord in tests
  language: 'en',
};
const noop = () => ({ dispose() {} });
const vscodeStub = {
  workspace: {
    get name() { return fake.wsName; },
    getConfiguration: () => ({ get: (k, d) => (k in fake.settings ? fake.settings[k] : d) }),
    onDidChangeWorkspaceFolders: noop,
    onDidChangeConfiguration: noop,
  },
  window: { onDidChangeWindowState: noop, showWarningMessage() {}, showInformationMessage() {} },
  commands: { registerCommand: noop, executeCommand() {} },
  env: { get language() { return fake.language; } },
};

const orig = Module._load;
Module._load = function (req, ...a) {
  return req === 'vscode' ? vscodeStub : orig.call(this, req, ...a);
};

const core = require('../core.js');
const DIR = path.join(tmp, process.getuid ? `discord-multi-presence-${process.getuid()}` : 'discord-multi-presence');

function entry(name, minutesAgo) {
  const now = Date.now();
  // lastFocus 0 = never focused: no active project unless a test sets one.
  return { id: name, name, openedAt: now - minutesAgo * 60000, lastFocus: 0, beat: now };
}

module.exports = { core, fake, DIR, entry, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
