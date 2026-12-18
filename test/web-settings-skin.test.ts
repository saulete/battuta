import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { button, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';

/**
 * Settings › Appearance skin selector (lockable via brand.lockedSkin) and the 22 sections + AGPL §13 SourceLink.
 */
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/settings/general': { language: 'es', theme: 'light', cloneDir: '/w/Projects', dataDir: '/w/data', autostart: false },
  'POST /api/ui': undefined,
  'GET /api/release': { mode: null, enabled: false },
  'GET /api/demo-project': { offer: 'answered', state: 'none', path: '/w/demo', projectId: null, sessions: 0, working: 0, routines: 0 },
  'GET /api/folder-trust/list': { folders: [], repos: [], review: [] },
});

const { appState, route, routeId, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Settings } = await import('../web/src/screens/Settings.tsx');

const tr = () => t.value;
const allModules = MODULES.map((m) => m.id);
const box = document.createElement('div');
document.body.append(box);

async function showSettings(section?: string) {
  await act(async () => {
    route.value = 'settings';
    routeId.value = section ?? null;
  });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Settings, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}

afterEach(async () => {
  await act(async () => { render(null, box); });
  delete document.documentElement.dataset.skin;
  server.calls.length = 0;
});

test('Settings › Appearance renders warm, corp, terra skins when unlocked and persists selection', async () => {
  appState.value = stateOf({
    lang: 'es',
    ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, skin: { id: 'warm' } },
  });
  await showSettings('appearance');

  const group = box.querySelector(`[role="radiogroup"][aria-label="${tr()('design.skinLabel')}"]`);
  assert.ok(group, 'skin radiogroup renders when unlocked');
  const radios = [...group.querySelectorAll('[role="radio"]')];
  assert.deepEqual(radios.map((r) => text(r)), [
    tr()('design.skins.warm'),
    tr()('design.skins.corp'),
    tr()('design.skins.terra'),
  ]);
  assert.equal(radios[0]!.getAttribute('aria-checked'), 'true');

  const corpBtn = button(group, tr()('design.skins.corp'));
  await act(async () => { corpBtn.click(); });
  await act(async () => { await settle(); });

  assert.equal(document.documentElement.dataset.skin, 'corp', 'updates document.documentElement.dataset.skin immediately');
  assert.equal(appState.value?.ui.skin?.id, 'corp', 'updates appState.ui.skin');
  assert.deepEqual(server.to('POST /api/ui').map((c) => c.body), [{ skin: { id: 'corp' } }]);
});

test('Settings › Appearance does NOT render skin selector when brand.lockedSkin is set', async () => {
  appState.value = stateOf({
    lang: 'es',
    brand: { lockedSkin: 'corp' },
    ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, skin: { id: 'warm' } },
  });
  await showSettings('appearance');

  const group = box.querySelector(`[role="radiogroup"][aria-label="${tr()('design.skinLabel')}"]`);
  assert.equal(group, null, 'skin selector must not render when locked');
  const content = text(box);
  assert.doesNotMatch(content, new RegExp(tr()('design.skins.warm')));
  assert.doesNotMatch(content, new RegExp(tr()('design.skins.corp')));
  assert.doesNotMatch(content, new RegExp(tr()('design.skins.terra')));
});

test('Settings › Appearance links to the design scheme with its existing name and no new copy', async () => {
  appState.value = stateOf({
    lang: 'es',
    ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, skin: { id: 'warm' } },
  });
  await showSettings('appearance');
  const link = box.querySelector<HTMLAnchorElement>('a[href="#/design"]');
  assert.ok(link, 'the design scheme opens from Apariencia');
  assert.equal(text(link), tr()('design.menu'));
  assert.equal(text(link), 'Diseño', 'the row says «Diseño»');
  assert.equal(tr()('design.title'), 'Esquema de diseño', 'the page keeps its title');
  assert.doesNotMatch(text(box), /Abrir el esquema/);
});

test('Settings › About keeps SourceLink (AGPL §13) and the 22 sections sit in nine menu groups', async () => {
  appState.value = stateOf({
    lang: 'es',
    version: '0.3.0',
    source: 'https://github.com/saulete/battuta',
    capabilities: { openLocal: true, server: true },
    modules: { profile: 'custom', start: 'development', on: allModules, ask: false },
  });
  await showSettings('about');

  const navButtons = [...box.querySelectorAll('.st-nav .nav-item:not(.st-status)')];
  assert.equal(navButtons.length, 9, 'the nine groups appear when modules and server capability are enabled');
  assert.deepEqual(navButtons.map((b) => text(b)), [
    tr()('settings.groups.ai'), tr()('settings.groups.general'), tr()('settings.groups.security'),
    tr()('settings.groups.folders'), tr()('settings.groups.data'), tr()('settingsMail.section'),
    tr()('settings.connectors'), tr()('settings.server'), tr()('settings.about'),
  ]);
  assert.equal(navButtons[8]!.getAttribute('aria-current'), 'page', 'Acerca de is the chosen group');
  assert.equal(text(box.querySelector('.ds-page-title')), tr()('settings.about'), 'the title is the group\'s name');

  const sourceLink = box.querySelector(`a[href="https://github.com/saulete/battuta"]`);
  assert.ok(sourceLink, 'SourceLink (AGPL §13) is rendered in Settings › About');
  assert.equal(text(sourceLink), tr()('settings.sourceCode'));

  // Alias #/settings/general still lands on appearance, inside the General group.
  await showSettings('general');
  assert.equal(text(box.querySelector('.ds-page-title')), tr()('settings.groups.general'));
  const tabs = [...box.querySelectorAll('.ds-page-tabs [role="tab"]')];
  assert.deepEqual(tabs.map((t) => text(t)), [
    tr()('settings.appearance'), tr()('settings.notifications'), tr()('shortcuts.title'), tr()('modules.title'), tr()('settings.network'),
  ]);
  assert.equal(tabs[0]!.getAttribute('aria-selected'), 'true', 'the old link opens Apariencia');

  // Conditional sections hide when their capability/module is off (server, cleanup, history, connectedFolders, connectors, mail -> 15).
  appState.value = stateOf({
    lang: 'es',
    capabilities: { openLocal: true, server: false },
    modules: { profile: 'office', start: 'office', on: ['settings', 'projects', 'sessions'], ask: false },
  });
  await showSettings('models');
  const filteredNav = [...box.querySelectorAll('.st-nav .nav-item:not(.st-status)')];
  assert.equal(filteredNav.length, 6, 'the groups with nothing visible (server, connectors, mail) hide');
});

test('CSS rules cover [data-offline] for .ds-seg-btn / .ds-btn and preserve overflow: auto on .ft-modal', () => {
  const css = readFileSync('web/src/shell/shared.css', 'utf8');
  assert.match(css, /\.ft-modal\s*\{[^}]*overflow:\s*auto/);
  assert.match(css, /\[data-offline\]\s*\.ds-seg-btn/);
  assert.match(css, /\[data-offline\]\s*\.ds-btn/);
  assert.match(css, /\[data-offline\]\s*\.connection-bar\s*\.ds-btn/);
});

test('offline, icon buttons, a filter\'s ×, the origin tabs and menu entries that ask Battuta wait; the ways about the screen stay', async () => {
  const css = readFileSync('web/src/shell/shared.css', 'utf8');
  // The rules that grey out and that let through, each as one selector list.
  const rules = [...css.matchAll(/((?:\[data-offline\][^{]*))\{([^}]*)\}/g)].map((m) => ({ sel: m[1]!.replace(/\s+/g, ' '), body: m[2]! }));
  const greyed = rules.filter((r) => /pointer-events: none/.test(r.body)).map((r) => r.sel).join(',');
  const kept = rules.filter((r) => /pointer-events: auto/.test(r.body)).map((r) => r.sel).join(',');
  for (const sel of ['.ds-icon-btn', '.ds-chip-remove', '.bt-deliv-origin-tabs .ds-page-tab', '.ds-menu-item--server']) {
    assert.ok(greyed.includes(`[data-offline] ${sel}`), `${sel} waits`);
  }
  // «Reducir» in a document bar (the reader, Ficheros): the way back from an enlarged document.
  for (const sel of ['.files-expanded-bar .ds-icon-btn', '.bt-doc-shrink', '.bt-work-toolbar .ds-canvas-bar-end .ds-icon-btn', '.bt-deliv-mobile-back', '.connection-bar .ds-icon-btn']) {
    assert.ok(kept.includes(`[data-offline] ${sel}`), `${sel} stays`);
  }
  assert.ok(!/\[data-offline\] \.ds-page-tab[ ,{]/.test(greyed), 'the page tabs that only move about the screen stay');

  // A menu entry that asks Battuta is marked; one that only shows something is not.
  const { ActionMenu } = await import('../web/src/design/primitives.tsx');
  await act(async () => { render(null, box); });
  await act(async () => {
    render(h(ActionMenu, { label: 'Más', items: [
      { label: 'Apagar', server: true, onClick: () => {} },
      { label: 'Ver el texto', onClick: () => {} },
    ] }), box);
  });
  const items = [...box.querySelectorAll('[role="menuitem"]')];
  assert.ok(items[0]!.classList.contains('ds-menu-item--server'));
  assert.ok(!items[1]!.classList.contains('ds-menu-item--server'));
});

test('ClaudeCodeOffLine uses ds-sheet ds-sheet--flat without ds-banner flex conflict on .startup-row', async () => {
  const { ClaudeCodeOffLine } = await import('../web/src/screens/Status.tsx');
  appState.value = stateOf({ lang: 'es', claudeCode: { on: false, chosen: false, forced: false } });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ClaudeCodeOffLine, {}), box); });
  await act(async () => { await settle(); });

  const notice = box.querySelector('.startup-notice.status')!;
  assert.ok(notice, 'startup notice renders');
  assert.equal(notice.classList.contains('ds-banner'), false, 'must not combine .ds-banner align-items:center with .startup-notice column flex');
  assert.ok(notice.classList.contains('ds-sheet') && notice.classList.contains('ds-sheet--flat'), 'uses ds-sheet ds-sheet--flat');
  const row = notice.querySelector('.startup-row')!;
  assert.ok(row, 'startup row renders');
  assert.equal(row.classList.contains('ds-banner-body'), false);
});

test('on a phone, the pieces give the close buttons and a favourite\'s «×» 44 px for a finger', () => {
  const css = readFileSync(new URL('../web/src/design/tokens.css', import.meta.url), 'utf8');
  const block = [...css.matchAll(/@media \(max-width: 899\.98px\) and \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map((m) => m[1] ?? '').find((b) => b.includes('.ds-btn:not(.ds-btn--link)')) ?? '';
  assert.match(block, /\.ds-seg-btn \{[^}]*min-height: var\(--s-control-touch\)/, 'a segmented control reaches 44 px');
  assert.match(block, /\.ds-icon-btn,\n\s*\.ds-icon-btn--sm \{[^}]*width: var\(--s-control-touch\)/, 'an icon button is as wide as a finger');
  assert.match(block, /\.ds-icon-btn,\n\s*\.ds-icon-btn--sm \{[^}]*height: var\(--s-control-touch\)/, 'an icon button is as tall');
});

test('«Estado · 1 aviso» in Ajustes\' list reads at 4.5:1: its amber leans towards the text, locally, tokens untouched', () => {
  const css = readFileSync(new URL('../web/styles/routines.css', import.meta.url), 'utf8');
  const rule = /\.st-status\.warn \{([^}]*)\}/.exec(css)?.[1] ?? '';
  // The bare amber was 4.1:1 on the list's background in the three light skins (axe); mixed with the
  // text colour it darkens in light and lightens in dark.
  assert.match(rule, /color:\s*color-mix\(in srgb, var\(--s-amber\) \d+%, var\(--brand-ink\)\)/);
});
