import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';
import { until } from './until.ts';

/**
 * The buttons that ask a session by its name to commit («Pedir a <nombre> que haga el commit»: the
 * «Terminó» card in the chat, and Control de versiones) fit their width with a long name: the words
 * go to a second line and are cut there with «…», the whole name in the tooltip and in what a screen
 * reader says. The chat never scrolls sideways for them, with the canvas beside it or not, on a 13"
 * laptop and on a phone.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const NAME = 'Revisar la integración del cobro con tarjeta en la tienda online del cliente nuevo';

/** A session in a worktree of its own, with three files it has not committed (one inside a long folder), and a long name. */
async function scene() {
  const s = await browserApp({});
  const proj = await s.project('tienda-online');
  const git = (...a: string[]) => execFileSync('git', a, { cwd: proj });
  git('init', '-q', '-b', 'main');
  await writeFile(join(proj, 'notas.txt'), 'hola\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'start');
  const trust = await s.get<{ fingerprint?: string }>(`/api/routines/repo-trust/state?path=${encodeURIComponent(proj)}`);
  if (trust.fingerprint) await s.post('/api/routines/repo-trust', { projectPath: proj, fingerprint: trust.fingerprint });
  const made = await (await s.post('/api/sessions', { cwd: proj, text: 'hola', permissionMode: 'default', worktree: 'cobro' })).json() as { id?: string; error?: string };
  assert.ok(made.id, `a session in a worktree: ${JSON.stringify(made)}`);
  const sid = made.id!;
  await until(async () => (await s.get<{ summary: { state: string } }>(`/api/sessions/${sid}`)).summary.state === 'idle', 'the session idle');
  const cwd = (await s.get<{ summary: { cwd: string } }>(`/api/sessions/${sid}`)).summary.cwd;
  const folder = join(cwd, 'carpeta/con/un/nombre/muy/largo/para/que/se/recorte');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'nuevo-0.txt'), 'x\n');
  for (let i = 1; i < 3; i++) await writeFile(join(cwd, `nuevo-${i}.txt`), 'x\n');
  await s.post(`/api/sessions/${sid}/rename`, { name: NAME });
  return { s, sid };
}

interface Fit { where: string; chat: number; out: string[]; button: { text: string; label: string; tip: string; lines: number; clipped: boolean } | null }

/** What scrolls sideways in `box`, what pokes out of it, and the asking button's facts. */
const fitOf = (box: string, button: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(box)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const out = [...el.querySelectorAll('button')].filter((b) => b.offsetParent && b.getBoundingClientRect().right > r.right + 0.5)
    .map((b) => b.textContent.trim().slice(0, 40) + ' +' + Math.round(b.getBoundingClientRect().right - r.right));
  const b = [...el.querySelectorAll('button')].find((x) => x.textContent.includes(${JSON.stringify(button)}));
  const text = b ? (b.querySelector('.btn-text') ?? b) : null;
  const lh = text ? parseFloat(getComputedStyle(text).lineHeight) || 16 : 16;
  return { where: ${JSON.stringify(box)}, chat: el.scrollWidth - el.clientWidth, out,
    button: b ? { text: b.textContent.trim(), label: b.getAttribute('aria-label') ?? b.textContent.trim(), tip: b.getAttribute('data-tip') ?? '',
      // Out of the button: the button scrolls, or its words' box reaches past its edge (inside that box,
      // the two-line cut clips what does not fit).
      lines: Math.round(text.getBoundingClientRect().height / lh),
      clipped: b.scrollWidth > b.clientWidth + 1 || text.getBoundingClientRect().right > b.getBoundingClientRect().right + 0.5,
      widths: [text.scrollWidth, text.clientWidth, b.scrollWidth, b.clientWidth].join('/') } : null };
})()`;

const CARD_BOX = '.bt-session-chat-body .chat';
const ask = (lang: 'es' | 'en') => (lang === 'es' ? 'Pedir a ' : 'Ask ');

interface Seen { where: string; lang: 'es' | 'en'; f: Fit | null }

/** First what the issue is about (nothing scrolls sideways, nothing pokes out) in every case, then the words. */
function check(all: Seen[]) {
  for (const { where, f } of all) {
    assert.ok(f?.button, `${where}: the asking button is there: ${JSON.stringify(f)}`);
    assert.ok(f.chat <= 0, `${where}: ${f.where} scrolls ${f.chat} px sideways: ${JSON.stringify(f)}`);
    assert.deepEqual(f.out, [], `${where}: no button pokes out: ${JSON.stringify(f)}`);
    assert.equal(f.button.clipped, false, `${where}: the button's words do not run out of it sideways: ${JSON.stringify(f)}`);
  }
  for (const { where, lang, f } of all) {
    const btn = f!.button!;
    assert.ok(btn.lines <= 2, `${where}: at most two lines: ${JSON.stringify(f)}`);
    assert.ok(btn.label.includes(NAME) && btn.label.startsWith(ask(lang)), `${where}: the whole name in what is read out: ${JSON.stringify(f)}`);
    assert.ok(btn.tip.includes(NAME), `${where}: the whole name in the tooltip: ${JSON.stringify(f)}`);
  }
}

async function open(page: Page, hash: string, box: string, lang: 'es' | 'en') {
  await goTo(page, hash);
  await page.waitFor(`[...(document.querySelector(${JSON.stringify(box)})?.querySelectorAll('button') ?? [])].some((b) => b.textContent.includes(${JSON.stringify(ask(lang))}) && b.textContent.includes('commit'))`, `the asking button in ${box} at ${hash}`);
}

test('«Pedir a <nombre largo> que haga el commit» fits: the chat never scrolls sideways, canvas beside or not, 13" and phone, Spanish and English', { skip, timeout: 300_000 }, async () => {
  const { s, sid } = await scene();
  const seen: Seen[] = [];
  try {
    for (const lang of ['es', 'en'] as const) {
      await s.post('/api/settings/general', { language: lang });
      for (const [w, h] of [[1280, 800], [390, 844]] as const) {
        const b = await openBrowser(chrome!, s.dir, w, h);
        try {
          await signIn(b.page, s);
          const where = `${lang} ${w} px`;
          await open(b.page, `#/session/${sid}`, CARD_BOX, lang);
          seen.push({ where: `${where}, the «Terminó» card`, lang, f: await b.page.eval<Fit>(fitOf(CARD_BOX, NAME)) });
          if (w >= 900) {
            // The canvas beside: the chat is narrow.
            await open(b.page, `#/session/${sid}/files`, CARD_BOX, lang);
            await b.page.waitFor(`document.querySelector('.bt-work-toolbar')`, 'the canvas beside');
            seen.push({ where: `${where}, canvas beside, the «Terminó» card`, lang, f: await b.page.eval<Fit>(fitOf(CARD_BOX, NAME)) });
          }
          // Control de versiones (as the canvas on a computer, the whole screen on a phone).
          await open(b.page, `#/session/${sid}/git`, '.git-summary', lang);
          seen.push({ where: `${where}, Control de versiones`, lang, f: await b.page.eval<Fit>(fitOf('.git-summary', NAME)) });
          if (w === 390) {
            const panel = await b.page.eval<{ pad: number; overflow: number; name: string; dir: string; nameWidth: number; nameFits: boolean; dirClipped: boolean }>(`(() => {
              const left = document.querySelector('.git-left');
              const root = document.querySelector('.git');
              const row = [...document.querySelectorAll('.git-file')].find((r) => r.querySelector('.git-path-name')?.textContent === 'nuevo-0.txt');
              const fileRect = row?.getBoundingClientRect();
              const nameEl = row?.querySelector('.git-path-name');
              const dirEl = row?.querySelector('.git-path-dir');
              const nr = nameEl?.getBoundingClientRect();
              return {
                pad: parseFloat(getComputedStyle(left).paddingLeft),
                overflow: root.scrollWidth - root.clientWidth,
                name: nameEl?.textContent ?? '',
                dir: dirEl?.textContent ?? '',
                nameWidth: nr?.width ?? 0,
                nameFits: !!fileRect && !!nr && nr.left >= fileRect.left - 0.5 && nr.right <= fileRect.right + 0.5,
                dirClipped: !!dirEl && dirEl.scrollWidth > dirEl.clientWidth,
              };
            })()`);
            assert.ok(panel.pad >= 16, `${where}: the git panel keeps its inner margin (${panel.pad} px)`);
            assert.ok(panel.overflow <= 0, `${where}: the git panel does not scroll sideways`);
            assert.equal(panel.name, 'nuevo-0.txt', `${where}: the file name stays whole: ${JSON.stringify(panel)}`);
            assert.ok(panel.nameWidth > 0, `${where}: the file name is visible: ${JSON.stringify(panel)}`);
            assert.ok(panel.nameFits, `${where}: the file name fits inside its row: ${JSON.stringify(panel)}`);
            assert.ok(panel.dirClipped, `${where}: the long folder is the clipped part: ${JSON.stringify(panel)}`);
          }
        } finally {
          await b.close();
        }
      }
    }
    check(seen);
  } finally {
    await s.close();
  }
});
