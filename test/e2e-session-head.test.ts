import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';
import { until } from './until.ts';

/**
 * A session's header as a real browser draws it: always two lines. The first says who it is (the
 * name, never squeezed out: at least about 12 characters, whole when there is room) and its state,
 * with ⓘ and «···»; the second holds the context (assistant, model, where, «responde a …») and the
 * work tabs. It follows the header's own width, not the screen's: a pane of 900 px keeps the whole
 * name on any screen, and a very narrow one folds the tabs into one button that opens them as a menu.
 * Nothing pokes out of the header at any width, on a computer or a phone.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const NAME = 'Worktrees para OpenCode con un nombre largo';
const SHORT = 'Fix login';

interface Head {
  pane: number; height: number; nameW: number; nameFull: number; ch12: number; truncated: boolean; nameLine1: boolean;
  metaLine2: boolean; childLine2: boolean; tabsLine2: boolean; tabsShown: boolean; folded: boolean; out: string[];
  badgeW: number; badgeMin: number; badgeFull: number; badgeMax: number;
}

/** The header of the session on screen, measured. */
const measure = `(() => {
  const head = document.querySelector('.bt-session-pane .bt-session-head');
  const h = head.getBoundingClientRect();
  const top = head.querySelector('.bt-session-head-top').getBoundingClientRect();
  const sub = head.querySelector('.bt-session-head-sub')?.getBoundingClientRect();
  const name = head.querySelector('.session-name');
  const btn = name.querySelector('.name-btn') ?? name;
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;width:12ch';
  name.append(probe);
  const ch12 = probe.getBoundingClientRect().width;
  probe.remove();
  const shown = (el) => !!el && el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden';
  const line2 = (sel) => { const el = head.querySelector(sel); if (!shown(el) || !sub) return false; const r = el.getBoundingClientRect(); return r.top >= top.bottom - 1 && r.bottom <= sub.bottom + 1; };
  const clipped = (el) => { for (let p = el.parentElement; p && p !== head; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o !== 'visible') return true; } return false; };
  const out = [...head.querySelectorAll('*')].filter((el) => {
    if (!shown(el) || clipped(el)) return false;
    const r = el.getBoundingClientRect();
    return r.right > h.right + 0.5 || r.left < h.left - 0.5;
  }).slice(0, 6).map((el) => el.tagName.toLowerCase() + '.' + [...el.classList].join('.'));
  const n = name.getBoundingClientRect();
  return { pane: Math.round(h.width), height: Math.round(h.height), nameW: n.width, nameFull: btn.scrollWidth, ch12, truncated: btn.scrollWidth > btn.clientWidth + 1,
    nameLine1: n.bottom <= top.bottom + 1, metaLine2: line2('.bt-session-meta'), childLine2: line2('.bt-session-child-of'),
    tabsLine2: line2('.bt-session-panels'), tabsShown: shown(head.querySelector('.bt-session-panels')), folded: shown(head.querySelector('.bt-work-tabs-fold')), out,
    badgeW: head.querySelector('.bt-session-head-title > .ds-badge')?.getBoundingClientRect().width ?? 0,
    badgeMin: parseFloat(getComputedStyle(head.querySelector('.bt-session-head-title > .ds-badge') ?? head).minWidth) || 0,
    badgeFull: (() => { const b = head.querySelector('.bt-session-head-title > .ds-badge'); const t = b?.querySelector('.bt-session-state'); return b && t ? b.getBoundingClientRect().width + t.scrollWidth - t.clientWidth : 0; })(),
    badgeMax: parseFloat(getComputedStyle(head.querySelector('.bt-session-head-title > .ds-badge') ?? head).maxWidth) || Infinity,
    line1: [...head.querySelector('.bt-session-head-top').querySelectorAll(':scope > * > *')].map((k) => (k.className || k.tagName) + ' ' + Math.round(k.getBoundingClientRect().width)).join(', ') };
})()`;

/** The pane held to `width` px (null: as the window lays it out), and the header measured once it has followed. */
async function headAt(page: Page, width: number | null, when?: string): Promise<Head> {
  await page.eval(`(() => { const p = document.querySelector('.bt-session-pane'); p.style.maxWidth = ${width ? `'${width}px'` : `''`}; return true; })()`);
  if (width) await page.waitFor(`Math.round(document.querySelector('.bt-session-pane .bt-session-head').getBoundingClientRect().width) === ${width}`, `the header at ${width} px`);
  if (when) await page.waitFor(when, `the header at ${width} px: ${when}`);
  // What folds settles over a few frames (the ResizeObserver, then the page's render), and the pane
  // can change width again when what works beside it finishes loading. The whole measure is the
  // condition, width included: the height alone does not move when the meta changes line. Three
  // reads 100 ms apart, so a change a few frames later still resets it.
  let last = '';
  let same = 0;
  return until(async () => {
    const head = await page.eval<Head>(measure).catch(() => null);
    if (!head) return null;
    const now = JSON.stringify(head);
    same = now === last ? same + 1 : 0;
    last = now;
    return same >= 2 ? head : null;
  }, `the header at ${width ?? 'its own width'} to settle`, 60_000, 100);
}

async function scene() {
  const s = await browserApp({});
  const proj = await s.project('un-proyecto-con-un-nombre-bastante-largo');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: proj });
  await writeFile(join(proj, 'notas.txt'), 'hola\n');
  const boss = await s.session(proj, 'hola');
  await s.post(`/api/sessions/${boss}/rename`, { name: 'Pulido de la coordinación de las sesiones de la tarde' });
  const sid = await s.session(proj, 'otra');
  await s.post(`/api/sessions/${sid}/parent`, { parentId: boss });
  await s.post(`/api/sessions/${sid}/rename`, { name: NAME });
  // A short name beside the same long state («Acabó · la recoge «…»»).
  const short = await s.session(proj, 'corta');
  await s.post(`/api/sessions/${short}/parent`, { parentId: boss });
  await s.post(`/api/sessions/${short}/rename`, { name: SHORT });
  // A session from outside Battuta: a transcript where Claude Code keeps them.
  const outside = '6e6e6e6e-0000-4000-8000-0000000000aa';
  const folder = join(s.dir, 'claude', 'projects', '-proyecto');
  await mkdir(folder, { recursive: true });
  const line = (o: Record<string, unknown>) => JSON.stringify(o);
  await writeFile(join(folder, `${outside}.jsonl`), [
    line({ type: 'user', uuid: 'u', parentUuid: null, cwd: proj, entrypoint: 'cli', message: { role: 'user', content: 'Ordena las facturas del trimestre por cliente' } }),
    line({ type: 'assistant', uuid: 'a', parentUuid: 'u', cwd: proj, message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Hecho' }] } }),
  ].join('\n') + '\n');
  const old = new Date(Date.now() - 60_000);
  await utimes(join(folder, `${outside}.jsonl`), old, old);
  return { s, sid, short, outside };
}

const fits = (where: string, f: Head) => {
  assert.ok(f.nameLine1, `${where}: the name on the first line: ${JSON.stringify(f)}`);
  assert.ok(f.nameW >= Math.min(f.ch12, f.nameFull) - 1, `${where}: the name keeps at least 12 characters: ${JSON.stringify(f)}`);
  assert.deepEqual(f.out, [], `${where}: nothing pokes out of the header: ${JSON.stringify(f)}`);
  // On a narrow header (560 px or less, a phone) a long name goes down to its 12 characters before the
  // state is cut, up to the state's share: «Te toca…» or «P…» says nothing.
  if (f.pane <= 560) {
    if (f.badgeW < Math.min(f.badgeFull, f.badgeMax) - 1) assert.ok(!f.truncated || f.nameW <= f.ch12 + 2, `${where}: the state is cut while the name still has ${f.nameW} px: ${JSON.stringify(f)}`);
    return;
  }
  // Wider, the name gives way last: cut only once the state is down to its least (its dot and a few letters).
  if (f.truncated) assert.ok(f.badgeW <= f.badgeMin + 2, `${where}: the name is cut while the state still has ${f.badgeW} px: ${JSON.stringify(f)}`);
};

/** A short name (12 characters or fewer) is never cut, however narrow the header. */
const shortWhole = (where: string, f: Head) => {
  fits(where, f);
  assert.equal(f.truncated, false, `${where}: the short name whole: ${JSON.stringify(f)}`);
};

test('a computer: the name whole in 1280, 1470 and 1920 px windows and in a 900 px pane, context and tabs on the second line, the header not much taller; the same for a session from outside Battuta', { skip, timeout: 300_000 }, async () => {
  const { s, sid, outside } = await scene();
  const b = await openBrowser(chrome!, s.dir, 1280, 800);
  try {
    await signIn(b.page, s);
    for (const [w, h] of [[1280, 800], [1470, 956], [1920, 1080]] as const) {
      await b.page.setViewport(w, h);
      await goTo(b.page, `#/session/${sid}`);
      await b.page.waitFor(`document.querySelector('.bt-session-head .bt-session-panels [role="tab"]') && innerWidth === ${w}`, `the session at ${w}`);
      for (const pane of [null, 900]) {
        if (pane && w < 1470) continue; // at 1280 the pane is already under 900 px
        const f = await headAt(b.page, pane);
        const where = `${w} px window, pane ${f.pane}`;
        fits(where, f);
        assert.equal(f.truncated, false, `${where}: the whole name: ${JSON.stringify(f)}`);
        assert.ok(f.metaLine2 && f.childLine2, `${where}: the meta and «responde a …» on the second line: ${JSON.stringify(f)}`);
        assert.ok(f.tabsLine2 && !f.folded, `${where}: the tabs on the second line, not folded: ${JSON.stringify(f)}`);
        assert.ok(f.height <= 84, `${where}: two compact lines, ${f.height} px: ${JSON.stringify(f)}`);
      }
    }
    // A canvas beside: the tabs go with it, the second line holds the context alone.
    await b.page.setViewport(1280, 800);
    await goTo(b.page, `#/session/${sid}/files`);
    await b.page.waitFor(`document.querySelector('.bt-work-toolbar') && !document.querySelector('.bt-session-head .bt-session-panels')`, 'the canvas beside');
    const c = await headAt(b.page, null);
    fits(`canvas beside, pane ${c.pane}`, c);
    assert.ok(c.metaLine2, `canvas beside: the meta on the second line: ${JSON.stringify(c)}`);
    // A session from outside Battuta: the same two lines.
    await goTo(b.page, `#/outside/${outside}`);
    await b.page.waitFor(`document.querySelector('.bt-session-pane .bt-session-head .session-name') && document.querySelector('.bt-session-head .bt-session-panels [role="tab"]')`, 'the outside session');
    const o = await headAt(b.page, null);
    fits(`outside session, pane ${o.pane}`, o);
    assert.ok(o.metaLine2 && o.tabsLine2 && !o.folded && !o.truncated, `outside session: meta and tabs on the second line, the name whole: ${JSON.stringify(o)}`);
    // Narrow (it has fewer tabs, so they may still fit): nothing out, the name kept, the meta there.
    const n = await headAt(b.page, 250);
    fits(`outside session, pane ${n.pane}`, n);
    assert.ok(n.metaLine2, `outside session at 250 px: the meta on the second line: ${JSON.stringify(n)}`);
  } finally {
    await b.close();
    await s.close();
  }
});

const FOLDED = `!!document.querySelector('.bt-session-head .bt-work-tabs-fold')`;
const UNFOLDED = `!document.querySelector('.bt-session-head .bt-work-tabs-fold')`;

test('a very narrow header folds the tabs into one button and unfolds them when it widens; the focus follows; a menu by keyboard; the name stays', { skip, timeout: 300_000 }, async () => {
  const { s, sid, short } = await scene();
  const b = await openBrowser(chrome!, s.dir, 1280, 800);
  try {
    await signIn(b.page, s);
    // A short name beside a long state, at 250 px: whole.
    await goTo(b.page, `#/session/${short}`);
    await b.page.waitFor(`document.querySelector('.bt-session-head .session-name')?.textContent === ${JSON.stringify(SHORT)}`, 'the short-named session');
    shortWhole('a 250 px header, short name', await headAt(b.page, 250, FOLDED));
    await headAt(b.page, null, UNFOLDED);

    await goTo(b.page, `#/session/${sid}`);
    await b.page.waitFor(`document.querySelector('.bt-session-head .bt-session-panels [role="tab"]')`, 'the session');
    // A tab with the keyboard's focus when the tabs fold: the focus goes to the button that stands for them.
    await b.page.eval(`document.querySelector('.bt-session-head .bt-session-panels [role="tab"][tabindex="0"]').focus(); true`);
    const f = await headAt(b.page, 250, FOLDED);
    fits('a 250 px header', f);
    assert.ok(f.folded && !f.tabsShown, `250 px: the tabs folded into one button: ${JSON.stringify(f)}`);
    assert.equal(await b.page.eval(`document.activeElement?.classList.contains('bt-work-tabs-fold')`), true, 'the focus moved to the folded button');
    assert.equal(await b.page.eval(`document.querySelector('.bt-session-head .bt-head-measure')?.inert`), true, 'the hidden tabs are inert');
    // Its menu open when the header widens: the tabs come back, the menu goes, the focus lands on a tab.
    await b.page.eval(`document.querySelector('.bt-session-head .bt-work-tabs-fold').click(); true`);
    await b.page.waitFor(`document.activeElement?.getAttribute('role') === 'menuitemradio'`, 'the focus in the menu');
    const wide = await headAt(b.page, null, UNFOLDED);
    assert.ok(wide.tabsShown && !wide.folded && wide.tabsLine2, `wide again: the tabs back on the second line: ${JSON.stringify(wide)}`);
    await b.page.waitFor(`!document.querySelector('.ds-work-tabs-menu')`, 'the menu closed');
    // The focus is put on the tab once the tabs are drawn again, after the menu goes: waited for.
    await b.page.waitFor(`!!document.activeElement?.closest('.bt-session-head .bt-session-panels [role="tab"]')`, 'the focus on a tab, not on the page');

    await headAt(b.page, 250, FOLDED);
    const tabs = await b.page.eval<number>(`document.querySelectorAll('.bt-session-panels [role="tab"]').length`);
    const btn = `document.querySelector('.bt-session-head .bt-work-tabs-fold')`;
    assert.equal(await b.page.eval(`${btn}.getAttribute('aria-haspopup')`), 'menu');
    assert.equal(await b.page.eval(`${btn}.getAttribute('aria-expanded')`), 'false');
    await b.page.eval(`${btn}.focus(); ${btn}.click(); true`);
    await b.page.waitFor(`document.querySelector('[role="menu"] [role="menuitemradio"]')`, 'the panels menu');
    assert.equal(await b.page.eval(`${btn}.getAttribute('aria-expanded')`), 'true');
    assert.equal(await b.page.eval(`document.querySelectorAll('[role="menu"] [role="menuitemradio"]').length`), tabs, 'every panel in the menu');
    // The arrows walk it; Intro opens the one reached.
    await b.page.waitFor(`document.activeElement?.getAttribute('role') === 'menuitemradio'`, 'the focus in the menu');
    const first = await b.page.eval<string>(`document.activeElement.textContent`);
    await b.page.eval(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); true`);
    const second = await b.page.eval<string>(`document.activeElement.textContent`);
    assert.notEqual(second, first, 'ArrowDown moves to the next panel');
    await b.page.click('Ficheros', '[role="menu"]');
    await b.page.waitFor(`location.hash.endsWith('/files')`, 'the files panel open');
  } finally {
    await b.close();
    await s.close();
  }
});

test('a phone: the same two lines, the name kept (a short one whole), the tabs on the second line, nothing out of the header', { skip, timeout: 300_000 }, async () => {
  const { s, sid, short } = await scene();
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  try {
    await signIn(b.page, s);
    await goTo(b.page, `#/session/${sid}`);
    await b.page.waitFor(`document.querySelector('.bt-session-head .session-name')`, 'the session');
    const f = await headAt(b.page, null);
    fits('390 px phone', f);
    assert.ok(f.childLine2, `phone: the context («responde a …», the last to give way) on the second line: ${JSON.stringify(f)}`);
    // This session's tabs fit at 390 px: drawn on the second line, not folded.
    assert.ok(f.tabsLine2 && !f.folded, `phone: the tabs on the second line, not folded: ${JSON.stringify(f)}`);
    await goTo(b.page, `#/session/${short}`);
    await b.page.waitFor(`document.querySelector('.bt-session-head .session-name')?.textContent === ${JSON.stringify(SHORT)}`, 'the short-named session');
    shortWhole('390 px phone, short name', await headAt(b.page, null));

    // A turn that ended well, in a session with a longer name: its state is whole.
    const plain = await s.session(await s.project('otro'), 'hola');
    await s.post(`/api/sessions/${plain}/rename`, { name: 'refactor-webhooks-de-pagos' });
    await goTo(b.page, `#/session/${plain}`);
    await b.page.waitFor(`document.querySelector('.bt-session-head .bt-session-state')?.textContent === 'Para ver'`, 'the session to see');
    const p = await headAt(b.page, null);
    fits('390 px phone, to see', p);
    assert.ok(p.badgeW >= p.badgeFull - 0.5, `phone: «Para ver» whole: ${JSON.stringify(p)}`);
  } finally {
    await b.close();
    await s.close();
  }
});

/** A session in a worktree with 44 files it has not committed (the git pill), answering to a coordinator with a long name. */
async function pillScene() {
  const s = await browserApp({});
  const proj = await s.project('battuta');
  const git = (...a: string[]) => execFileSync('git', a, { cwd: proj });
  git('init', '-q', '-b', 'main');
  await writeFile(join(proj, 'notas.txt'), 'hola\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'start');
  const trust = await s.get<{ fingerprint?: string }>(`/api/routines/repo-trust/state?path=${encodeURIComponent(proj)}`);
  if (trust.fingerprint) await s.post('/api/routines/repo-trust', { projectPath: proj, fingerprint: trust.fingerprint });
  const boss = await s.session(proj, 'hola');
  await s.post(`/api/sessions/${boss}/rename`, { name: 'Coordinación de conectores y correo' });
  const made = (await (await s.post('/api/sessions', { cwd: proj, text: 'otra', permissionMode: 'default', worktree: 'eres-la-sesion-h39q' })).json()) as { id?: string; error?: string };
  assert.ok(made.id, `a session in a worktree: ${JSON.stringify(made)}`);
  const sid = made.id!;
  await until(async () => (await s.get<{ summary: { state: string } }>(`/api/sessions/${sid}`)).summary.state === 'idle', 'the session idle');
  const cwd = (await s.get<{ summary: { cwd: string } }>(`/api/sessions/${sid}`)).summary.cwd;
  for (let i = 0; i < 44; i++) await writeFile(join(cwd, `nuevo-${i}.txt`), 'x\n');
  await s.post(`/api/sessions/${sid}/parent`, { parentId: boss });
  await s.post(`/api/sessions/${sid}/rename`, { name: 'Eres la sesión de conectores' });
  return { s, sid };
}

/** The second line: whether it scrolls, and what of it is past its right edge (the hidden copies kept for measuring aside). */
const lineFit = `(() => {
  const line = document.querySelector('.bt-session-pane .bt-session-head-sub');
  const r = line.getBoundingClientRect();
  const past = [...line.querySelectorAll('*')].filter((el) => !el.closest('.bt-head-measure') && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > r.right + 0.5)
    .slice(0, 4).map((el) => el.tagName.toLowerCase() + '.' + [...el.classList].join('.') + ' +' + Math.round(el.getBoundingClientRect().right - r.right));
  const pill = line.querySelector('.git-pill');
  return { scroll: line.scrollWidth - line.clientWidth, past, pillShown: !!pill && !pill.closest('.bt-head-measure') };
})()`;

test('the git pill never pokes out of the header: a long coordinator, laptop widths from 1280 to 400 px', { skip, timeout: 300_000 }, async () => {
  const { s, sid } = await pillScene();
  const b = await openBrowser(chrome!, s.dir, 1280, 800);
  try {
    await signIn(b.page, s);
    for (const [w, h] of [[1280, 800], [1470, 956]] as const) {
      await b.page.setViewport(w, h);
      await goTo(b.page, `#/session/${sid}`);
      await b.page.waitFor(`document.querySelector('.bt-session-head .git-pill') && document.querySelector('.bt-session-head .bt-session-child-of') && innerWidth === ${w}`, `the pill at ${w}`);
      // The pane's own width first; then only narrower ones (with the rail unfolded, a 1280 px window
      // may already leave less than 800 px, a width the pane can never reach).
      let natural = Infinity;
      for (const pane of [null, 800, 700, 600, 500, 400]) {
        if (pane !== null && pane >= natural) continue;
        const f = await headAt(b.page, pane);
        if (pane === null) natural = f.pane;
        const where = `${w} px window, pane ${f.pane}`;
        fits(where, f);
        const l = await b.page.eval<{ scroll: number; past: string[]; pillShown: boolean }>(lineFit);
        assert.ok(l.scroll <= 0 && !l.past.length, `${where}: the second line never overflows: ${JSON.stringify(l)}`);
      }
    }
  } finally {
    await b.close();
    await s.close();
  }
});

test('«···» keeps Cerrar, Archivar and Borrar in sight on a phone and in a low window', { skip, timeout: 300_000 }, async () => {
  const { s, sid } = await scene();
  const b = await openBrowser(chrome!, s.dir, 1280, 420);
  try {
    await signIn(b.page, s);
    for (const [w, h] of [[1280, 420], [1280, 900], [390, 844], [844, 390]] as const) {
      await b.page.setViewport(w, h);
      await goTo(b.page, `#/session/${sid}`);
      await b.page.waitFor(`document.querySelector('.bt-session-head .bt-session-more-btn') && innerWidth === ${w}`, `the session at ${w}×${h}`);
      await b.page.eval(`document.querySelector('.bt-session-head .bt-session-more-btn').click(); true`);
      await b.page.waitFor(`document.querySelector('.bt-session-menu .menu-foot')`, 'the menu');
      const seen = `(() => [...document.querySelectorAll('.bt-session-menu .menu-foot [role="menuitem"]')].map((el) => {
        const r = el.getBoundingClientRect();
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return el.firstChild.textContent + ':' + (r.top >= 0 && r.bottom <= innerHeight && !!at && el.contains(at));
      }))()`;
      await b.page.waitFor(`(${seen}).join() === 'Cerrar la sesión:true,Archivar:true,Borrar…:true'`, `the foot in sight at ${w}×${h}`);
      // What scrolls above it reaches its last entry with the keyboard, never under the foot.
      const last = await b.page.eval<boolean>(`(() => {
        const list = document.querySelector('.bt-session-menu .menu-scroll');
        const el = [...list.querySelectorAll('[role="menuitem"]')].at(-1);
        el.focus();
        const r = el.getBoundingClientRect();
        return r.bottom <= document.querySelector('.bt-session-menu .menu-foot').getBoundingClientRect().top + 1;
      })()`);
      assert.ok(last, `${w}×${h}: the last entry above the foot`);
      await b.page.eval(`document.querySelector('.bt-session-head .bt-session-more-btn').click(); true`);
      await b.page.waitFor(`!document.querySelector('.bt-session-menu')`, 'the menu closed');
    }
  } finally {
    await b.close();
    await s.close();
  }
});
