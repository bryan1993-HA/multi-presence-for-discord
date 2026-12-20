'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { core, fake, DIR, entry, cleanup } = require('./helpers');

test.after(cleanup);

test('card: 1 project, one line, no "+N"', () => {
  const a = core.buildActivity([entry('web-app', 80)], 0);
  assert.strictEqual(a.details, 'web-app · 1 h 20');
  assert.strictEqual(a.state, undefined);
});

test('card: 2 projects, one per line', () => {
  const a = core.buildActivity([entry('web-app', 80), entry('client-crm', 5)], 0);
  assert.strictEqual(a.details, 'web-app · 1 h 20');
  assert.strictEqual(a.state, 'client-crm · 5 min');
});

test('card: 5 projects rotate 2 per page with "+N projet(s)"', () => {
  const all = ['A', 'B', 'C', 'D', 'E'].map((n, i) => entry(n, 50 - i));
  const p0 = core.buildActivity(all, 0);
  const p2 = core.buildActivity(all, 2);
  assert.strictEqual(p0.state, 'B · 49 min | +3 projets');
  assert.strictEqual(p2.details, 'E · 46 min');
  assert.strictEqual(p2.state, '+4 projets');
  assert.strictEqual(core.buildActivity(all.slice(0, 3), 1).state, '+2 projets');
  assert.match(core.buildActivity(all.slice(0, 3), 0).state, /\| \+1 projet$/);
});

test('card: same project in two windows counted once, oldest time kept', () => {
  const a = core.buildActivity([entry('web-app', 10), { ...entry('web-app', 60), id: 'w2' }], 0);
  assert.strictEqual(a.details, 'web-app · 1 h 00');
  assert.strictEqual(a.state, undefined);
});

test('card: default images = "logo" once; custom large image keeps "logo" small', () => {
  const a = core.buildActivity([entry('web-app', 5)], 0);
  assert.strictEqual(a.assets.large_image, 'logo');
  assert.strictEqual(a.assets.small_image, undefined);
  fake.settings.largeImage = 'https://example.org/s.png';
  const b = core.buildActivity([entry('web-app', 5)], 0);
  assert.strictEqual(b.assets.large_image, 'https://example.org/s.png');
  assert.strictEqual(b.assets.small_image, 'logo');
  fake.settings.smallImage = '';
  assert.strictEqual(core.buildActivity([entry('web-app', 5)], 0).assets.small_image, undefined);
  delete fake.settings.largeImage; delete fake.settings.smallImage;
});

test('privacy: hidden, alias, private (case-insensitive, "*" patterns)', () => {
  fake.settings.hidden = ['secret', 'perso-*'];
  fake.settings.privateProjects = ['CRM-*', 'Mon Site'];
  fake.settings.aliases = { 'client-crm': 'Client A' };
  const all = [entry('web-app', 50), entry('Secret', 40), entry('perso-notes', 30),
    entry('client-crm', 20), entry('crm-auto', 10), entry('mon site', 5)];
  const a = core.buildActivity(all, 0);
  assert.strictEqual(a.details, 'web-app · 50 min');
  assert.strictEqual(a.state, 'Client A · 20 min | +2 projets');
  assert.strictEqual(core.buildActivity(all, 1).details, 'Projet privé · 10 min');
  assert.strictEqual(core.buildActivity(all, 1).state, 'Projet privé · 5 min | +2 projets');
  assert.doesNotMatch(JSON.stringify(a), /Secret|perso|client-crm|crm-auto|mon site/i);
  assert.strictEqual(core.buildActivity([entry('Secret', 5)], 0), null, 'only hidden projects: no card');
  delete fake.settings.hidden; delete fake.settings.privateProjects; delete fake.settings.aliases;
});

test('languages: card in English, French, or VS Code\'s language ("auto")', () => {
  const all = ['A', 'B', 'C'].map((n, i) => entry(n, 30 - i));
  fake.settings.privateProjects = ['A'];
  fake.settings.cardLanguage = 'en';
  let a = core.buildActivity(all, 0);
  assert.strictEqual(a.details, 'Private project · 30 min');
  assert.strictEqual(a.state, 'B · 29 min | +1 project');
  assert.strictEqual(a.assets.small_text, '3 open projects');
  assert.strictEqual(core.buildActivity(all, 1).state, '+2 projects');
  fake.settings.cardLanguage = 'auto';
  fake.language = 'fr-FR';
  assert.strictEqual(core.buildActivity(all, 0).assets.small_text, '3 projets ouverts');
  fake.language = 'de';
  assert.strictEqual(core.buildActivity(all, 0).assets.small_text, '3 open projects', 'unknown language: English');
  fake.language = 'en'; fake.settings.cardLanguage = 'fr'; delete fake.settings.privateProjects;
});

test('conflicts: known extensions by their setting, others by name when active', () => {
  const ext = (id, isActive, displayName) => ({ id, isActive, packageJSON: { displayName } });
  const all = [
    ext('LeonardSSH.vscord', true, 'VSCord'),
    ext('icrawl.discord-vscode', true, 'Discord Presence'),
    ext('someone.discord-rpc-plus', true, 'Discord RPC Plus'),
    ext('someone.discord-rich-presence', false, 'Not active'),
    ext('someone.discord-snippets', true, 'Discord.js snippets'),
    ext('bryan-local.discord-multi-presence', true, 'Discord Multi Presence'),
    ext('stackrio.multi-presence-for-discord', true, 'Multi Presence for Discord'),
  ];
  const settings = { 'vscord.enable': false };
  const names = core.findConflicts(all, (k) => settings[k]).map((c) => c.name);
  assert.deepStrictEqual(names, ['Discord Presence', 'Discord RPC Plus']);
  settings['vscord.enable'] = true;
  assert.strictEqual(core.findConflicts(all, (k) => settings[k])[0].setting, 'vscord.enable');
});

test('buttons: none by default, max 2, invalid ones skipped', () => {
  assert.strictEqual(core.buildActivity([entry('A', 5)], 0).buttons, undefined);
  fake.settings.buttons = [
    { label: '  Site ', url: ' https://example.org ' },
    { label: 'x'.repeat(33), url: 'https://example.org/long-label' },
    { label: 'Script', url: 'javascript:alert(1)' },
    { label: 'Broken', url: 'not a url' },
    { label: 'No url' },
    'text',
    { label: 'GitHub', url: 'https://github.com/example' },
    { label: 'Third', url: 'https://example.org/3' },
  ];
  assert.deepStrictEqual(core.buildActivity([entry('A', 5)], 0).buttons, [
    { label: 'Site', url: 'https://example.org' },
    { label: 'GitHub', url: 'https://github.com/example' },
  ]);
  fake.settings.buttons = 'oops';
  assert.strictEqual(core.buildActivity([entry('A', 5)], 0).buttons, undefined);
  delete fake.settings.buttons;
});

test('pause: no activity sent while paused, normal card after resume', () => {
  const all = [entry('A', 5)];
  assert.strictEqual(core.currentActivity(all, 0).details, 'A · 5 min');
  fake.settings.paused = true;
  assert.strictEqual(core.currentActivity(all, 0), null);
  fake.settings.paused = false;
  assert.strictEqual(core.currentActivity(all, 0).details, 'A · 5 min');
  delete fake.settings.paused;
});

test('active project: last focused comes first with a marker; none when tied or alone', () => {
  const now = Date.now();
  const all = [entry('A', 50), entry('B', 40), entry('C', 30)];
  all[2].lastFocus = now; all[0].lastFocus = now - 5000;
  let a = core.buildActivity(all, 0);
  assert.strictEqual(a.details, '✏️ C · 30 min');
  assert.strictEqual(a.state, 'A · 50 min | +1 projet');
  assert.strictEqual(core.buildActivity(all, 1).details, 'B · 40 min');
  fake.settings.activeMarker = '';
  assert.strictEqual(core.buildActivity(all, 0).details, 'C · 30 min', 'marker turned off, still first');
  delete fake.settings.activeMarker;
  all[0].lastFocus = now;   // tie: keep the opening order
  assert.strictEqual(core.buildActivity(all, 0).details, 'A · 50 min');
  all[0].lastFocus = now - 5000;
  fake.settings.hidden = ['C'];   // working in a hidden project: no other project gets the marker
  a = core.buildActivity(all, 0);
  assert.strictEqual(a.details, 'A · 50 min');
  assert.doesNotMatch(JSON.stringify(a), /✏️|C ·/);
  delete fake.settings.hidden;
  const alone = [entry('Solo', 10)]; alone[0].lastFocus = now;
  assert.strictEqual(core.buildActivity(alone, 0).details, 'Solo · 10 min', 'no marker for a single project');
});

test('reload: same project resumes its duration, another project does not', () => {
  fake.wsName = 'web-app';
  const w1 = { id: 'w1', openedAt: Date.now() - 80 * 60000, lastFocus: Date.now(), beat: 0 };
  core.activate({ subscriptions: [] }, w1);
  core.deactivate(false);
  assert.ok(JSON.parse(fs.readFileSync(path.join(DIR, 'w1.json'))).closedAt, 'closed marker written');

  const w2 = { id: 'w2', openedAt: Date.now(), lastFocus: Date.now(), beat: 0 };
  core.activate({ subscriptions: [] }, w2);
  assert.strictEqual(Math.round((Date.now() - w2.openedAt) / 60000), 80);
  core.deactivate(false);

  fake.wsName = 'client-crm';
  const w3 = { id: 'w3', openedAt: Date.now(), lastFocus: Date.now(), beat: 0 };
  core.activate({ subscriptions: [] }, w3);
  assert.strictEqual(Math.round((Date.now() - w3.openedAt) / 60000), 0);
  core.deactivate(false);
});

test('shared folder: forged or partial files are ignored, never resumed', () => {
  fs.mkdirSync(DIR, { recursive: true });
  const old = Date.now() - 90 * 60000;
  fs.writeFileSync(path.join(DIR, 'bad1.json'), JSON.stringify({ id: '../x', name: 'Forge', openedAt: old, closedAt: Date.now() }));
  fs.writeFileSync(path.join(DIR, 'bad2.json'), JSON.stringify({ id: 'b2', name: 'Forge', openedAt: 'yesterday', closedAt: Date.now() }));
  fs.writeFileSync(path.join(DIR, 'bad3.json'), '{"id":"b3","name":"Forge","open');
  fake.wsName = 'Forge';
  const w = { id: 'w4', openedAt: Date.now(), lastFocus: Date.now(), beat: 0 };
  core.activate({ subscriptions: [] }, w);
  assert.strictEqual(Math.round((Date.now() - w.openedAt) / 60000), 0);
  core.deactivate(false);
});
