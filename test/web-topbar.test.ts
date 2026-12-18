import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The top bar: Atrás and Adelante only where there is no browser around Battuta to give them (the
 * app installed from the browser, on a computer or a phone: `display-mode: standalone`); in a
 * browser tab they would repeat the browser's own. Battuta's mark is drawn with the style's tokens.
 */
fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Topbar } = await import('../web/src/shell/Topbar.tsx');
const { standalone, isStandalone } = await import('../web/src/standalone.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const arrows = () => [tr('shell.historyBack'), tr('shell.historyForward')].filter((l) => box.querySelector(`[aria-label="${l}"]`));

test('in a browser tab: no Atrás nor Adelante (the browser has them)', async () => {
  standalone.value = false;
  await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
  assert.deepEqual(arrows(), []);
  await act(async () => { render(null, box); });
});

test('installed as an app: Atrás and Adelante', async () => {
  standalone.value = true;
  await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
  assert.deepEqual(arrows(), [tr('shell.historyBack'), tr('shell.historyForward')]);
  standalone.value = false;
  await act(async () => { render(null, box); });
});

test('what counts as installed: the app\'s own window, on a computer or a phone', () => {
  const mm = (on: string[]) => (q: string) => ({ matches: on.includes(q) }) as MediaQueryList;
  assert.equal(isStandalone({ matchMedia: mm([]), navigator: {} }), false, 'a tab');
  assert.equal(isStandalone({ matchMedia: mm(['(display-mode: standalone)']), navigator: {} }), true);
  assert.equal(isStandalone({ matchMedia: mm(['(display-mode: window-controls-overlay)']), navigator: {} }), true, 'its title bar drawn by the app');
  assert.equal(isStandalone({ matchMedia: mm([]), navigator: { standalone: true } }), true, 'iOS, from the home screen');
  assert.equal(isStandalone({ matchMedia: mm(['(display-mode: fullscreen)']), navigator: {} }), false, 'a tab in full screen keeps the browser\'s keys');
});

/** What a sighted person reads on a control: its text, without what is hidden from a screen reader. */
const visible = (el: Element): string => {
  const copy = el.cloneNode(true) as Element;
  for (const x of copy.querySelectorAll('[aria-hidden="true"]')) x.remove();
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
};

test('every control of the bar is named starting with the words it shows (voice control, screen readers)', async () => {
  const { sessions } = await import('../web/src/sessions.ts');
  const { summaryOf } = await import('./web-dom.ts');
  sessions.value = [1, 2, 3].map((i) => summaryOf({ id: `s${i}`, state: 'running' }));
  try {
    await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
    const controls = [...box.querySelectorAll<HTMLButtonElement>('.bt-brand-btn, .bt-search-trigger, .bt-topbar-running, .bt-topbar-assistant')];
    assert.equal(controls.length, 4, 'the mark, the search, the running count and the assistant');
    for (const c of controls) {
      const shown = visible(c);
      const name = c.getAttribute('aria-label') ?? shown;
      if (!shown) {
        assert.ok(name, `${c.className}: an icon-only control keeps its accessible name`);
        continue;
      }
      assert.ok(name.toLowerCase().startsWith(shown.toLowerCase()), `${c.className}: «${name}» starts with «${shown}»`);
    }
    assert.equal(box.querySelector('.bt-search-trigger .bt-kbd')?.getAttribute('aria-hidden'), 'true', 'the shortcut is not read as part of the name');
  } finally {
    sessions.value = [];
    await act(async () => { render(null, box); });
  }
});

test('on a phone the running pill keeps its number; only the word gives way', async () => {
  const { sessions } = await import('../web/src/sessions.ts');
  const { summaryOf } = await import('./web-dom.ts');
  const { readFileSync } = await import('node:fs');
  sessions.value = [1, 2, 3].map((i) => summaryOf({ id: `s${i}`, state: 'running' }));
  try {
    await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
    const pill = box.querySelector('.bt-topbar-running')!;
    assert.equal(pill.querySelector('.bt-running-n')?.textContent, '3', 'the number, apart');
    assert.equal(pill.querySelector('.bt-running-word')?.textContent, tr('shell.runningShort'), 'the word, apart');
    assert.equal(pill.getAttribute('aria-label'), `3 ${tr('shell.runningShort')}`, 'its name says both');
    assert.ok(pill.closest('.bt-running-slot'), 'the running badge sits in the slot to the left of the bell');
    const bell = box.querySelector<HTMLButtonElement>('button[aria-label^="Te toca"]')!;
    assert.ok(pill.compareDocumentPosition(bell) & Node.DOCUMENT_POSITION_FOLLOWING, 'the badge comes before the bell');
    const css = readFileSync(new URL('../web/src/shell/shell.css', import.meta.url), 'utf8');
    assert.match(css, /\.bt-running-slot \{[^}]*position:\s*absolute;[^}]*right:\s*calc\(100% \+ 6px\)/, 'absolute: the bell does not move when the badge appears');
    const phone = /@media \(max-width: 899\.98px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    assert.match(phone, /\.bt-topbar-running \.bt-running-word \{\s*display: none;/, 'the word hidden on a phone');
    assert.doesNotMatch(css, /\.bt-topbar-running > span:last-child/, 'never the whole label');
  } finally {
    sessions.value = [];
    await act(async () => { render(null, box); });
  }
});

test('the running menu opens the session in Sesiones, without the origin it had', async () => {
  const { sessions } = await import('../web/src/sessions.ts');
  sessions.value = [summaryOf({ id: 's1', name: 'La que trabaja', state: 'running', status: 'open', projectPath: '/w/p' })];
  location.hash = '#/session/s1?from=deliverables%3Ad-1';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle(2);
  try {
    await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
    const pill = box.querySelector<HTMLButtonElement>('.bt-topbar-running')!;
    await act(async () => { pill.click(); });
    await settle(2);
    const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-pop-item-btn')].find((b) => (b.textContent ?? '').includes('La que trabaja'));
    assert.ok(row, 'the running session, in the menu');
    await act(async () => { row.click(); });
    await settle(2);
    assert.equal(location.hash, '#/session/s1', 'what works goes to Sesiones, with no origin');
  } finally {
    sessions.value = [];
    location.hash = '';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await act(async () => { render(null, box); });
  }
});

test('on Buscar the page\'s own field is the only one: the bar\'s search gives way (⌘K still opens the palette)', async () => {
  const { route } = await import('../web/src/store.ts');
  const was = route.value;
  try {
    route.value = 'search';
    await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
    assert.equal(box.querySelector('.bt-search-trigger'), null, 'no second field on Buscar');
    assert.ok(box.querySelector('.bt-topbar-center'), 'its place stays, so the bar keeps its layout');
    route.value = 'sessions';
    await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
    assert.ok(box.querySelector('.bt-search-trigger'), 'everywhere else it is there');
  } finally {
    route.value = was;
    await act(async () => { render(null, box); });
  }
});

test('the mark: the style\'s accent behind a «B» in its ink, no fixed colour', async () => {
  await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
  const svg = box.querySelector('.bt-brand-logo svg')!;
  assert.equal(svg.querySelector('rect')?.getAttribute('fill'), 'var(--brand-accent)');
  assert.equal(svg.querySelector('path')?.getAttribute('fill'), 'var(--brand-accent-ink)');
  assert.equal(svg.querySelector('linearGradient'), null);
  await act(async () => { render(null, box); });
});

test('the mark is a link to the Bandeja: an address, a name, a tip and the screen it stands for', async () => {
  const { route } = await import('../web/src/store.ts');
  const was = route.value;
  try {
    route.value = 'your-turn';
    await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
    const mark = box.querySelector('.bt-brand-btn')!;
    assert.equal(mark.tagName, 'A', 'a link: ⌘+click and the middle click open it in a tab');
    assert.equal(mark.getAttribute('href'), '#/your-turn');
    const name = mark.getAttribute('aria-label')!;
    assert.equal(mark.getAttribute('data-tip'), name, 'the tip says what the name says');
    assert.equal(mark.getAttribute('aria-current'), 'page', 'on the Bandeja it is the page');
    route.value = 'sessions';
    await act(async () => { render(null, box); });
    await act(async () => { render(h(Topbar, { onOpenGuide: () => {}, onOpenPalette: () => {} }), box); });
    assert.equal(box.querySelector('.bt-brand-btn')!.getAttribute('aria-current'), null, 'elsewhere it is not');
  } finally {
    route.value = was;
    await act(async () => { render(null, box); });
  }
});

