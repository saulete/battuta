import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { createHash } from 'node:crypto';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { zipOf } from './archive-fixtures.ts';
import { until } from './until.ts';
import type { BinaryRelease } from '../src/system/assistant-binary.ts';

/**
 * A session's screen never scrolls sideways: not the page, not the chat. Its header (state, «responde
 * a …», the work tabs, «Parar», ⓘ, «···»), what the chat holds (long code, a path or a word
 * with no break, a one-line command, reasoning, a task's line) and the box's bar (engine, model,
 * permissions) fit their width, at several window widths, with the work canvas closed and open. The
 * engine and the model never paint over each other.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const LONG = 'x'.repeat(40);
const PATH = `/Users/someone/Projects/a-very-long-project-name/${'deeply/nested/'.repeat(8)}file-with-a-long-name.ts`;
const WORD = `superlongidentifierwithoutanybreak_${'abcdefghij'.repeat(12)}`;
const COMMAND = `node --test ${'test/some-really-long-test-file-name.test.ts '.repeat(6)}`.trim();
const ANSWER = [
  'Aquí va lo que cambié:',
  '',
  '```ts',
  `export const value = computeSomethingVeryLong(${'argumentNumber, '.repeat(14)}last);`,
  '```',
  '',
  `La ruta es ${PATH} y el identificador ${WORD}.`,
  '',
  `| columna | otra |\n|---|---|\n| ${WORD} | ${LONG} |`,
].join('\n');

const turns = {
  ancho: [
    { event: { type: 'assistant', messageId: 'w0', parentToolUseId: null, blocks: [{ kind: 'thinking', text: `Pienso en ${WORD} y en ${PATH}.` }] } },
    { event: { type: 'assistant', messageId: 'w1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'tw1', name: 'Bash', input: { command: COMMAND } }] } },
    { event: { type: 'tool-result', toolUseId: 'tw1', text: `${WORD}\n${PATH}`, isError: false } },
    { event: { type: 'assistant', messageId: 'w2', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'tw2', name: 'Read', input: { file_path: PATH } }] } },
    { event: { type: 'tool-result', toolUseId: 'tw2', text: 'ok', isError: false } },
    { event: { type: 'task', phase: 'started', taskId: 'k1', description: `Background ${WORD}` } },
    { event: { type: 'task', phase: 'done', taskId: 'k1', description: `Background command "${WORD}" completed (exit code 0)`, status: 'completed' } },
    { text: ANSWER },
  ],
} as never;

/** The window at `width`, and the page laid out for it: the phone's bottom bar there below 900 px, gone above. */
async function atWidth(page: Page, width: number, height: number): Promise<void> {
  await page.setViewport(width, height);
  // The bar is always in the page; it shows only on a phone.
  await page.waitFor(`innerWidth === ${width} && (document.querySelector('.bt-mobile-bar')?.offsetParent != null) === ${width < 900}`, `the page laid out at ${width} px`);
}

/**
 * A browser at each size in turn: a desktop window resized, and a phone opened at its own width (a
 * desktop window shrunk with a session open keeps the list beside it: not what a phone shows).
 */
async function eachScreen(s: { dir: string; signInUrl: () => Promise<string> }, sizes: readonly (readonly [number, number])[], fn: (page: Page, width: number, i: number) => Promise<void>): Promise<void> {
  let b: Awaited<ReturnType<typeof openBrowser>> | null = null;
  let phone = false;
  try {
    for (const [i, [width, height]] of sizes.entries()) {
      if (!b || phone !== width < 500) {
        await b?.close();
        b = await openBrowser(chrome!, s.dir, width, height);
        phone = width < 500;
        await signIn(b.page, s);
      }
      await atWidth(b.page, width, height);
      await fn(b.page, width, i);
    }
  } finally {
    await b?.close();
  }
}

interface Fit { width: number; canvas: boolean; page: number; chat: number; wide: string[]; overlap: string | null; cross: number }
/** What scrolls sideways (page, chat), what pokes out of the chat, and whether engine and model overlap. */
const measure = `(() => {
  const doc = document.documentElement;
  const chat = document.querySelector('.bt-session-chat-body .chat');
  const c = chat.getBoundingClientRect();
  // What pokes out, to say which element when the chat scrolls (the scroll widths are the guard: an
  // element inside a clipping box can still widen the chat, as a hidden text placed past it did).
  const wide = [...chat.querySelectorAll('*')].filter((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || r.right <= c.right + 1) return false;
    // Inside its own scroll box (a code block, a command's output): that box scrolls, not the chat.
    for (let p = el.parentElement; p && p !== chat; p = p.parentElement) {
      const s = getComputedStyle(p);
      if ((s.overflowX === 'auto' || s.overflowX === 'scroll' || s.overflowX === 'hidden' || s.overflowX === 'clip') && p.getBoundingClientRect().right <= c.right + 1) return false;
    }
    return true;
  }).slice(0, 8).map((el) => el.tagName.toLowerCase() + '.' + [...el.classList].join('.') + ' +' + Math.round(el.getBoundingClientRect().right - c.right));
  const sel = document.querySelector('.bt-session-composer-area .bt-engine-selectors');
  const problems = [];
  if (sel) {
    const kids = [...sel.querySelectorAll(':scope > button, :scope > .ds-popover-wrap > button')].filter((b) => b.offsetParent);
    // Each one's text inside its own box, and the boxes apart.
    for (const k of kids) if (k.scrollWidth > k.clientWidth + 1) problems.push('text out of its button: ' + k.className + ' ' + k.scrollWidth + '>' + k.clientWidth);
    for (let i = 1; i < kids.length; i++) {
      const a = kids[i - 1], b = kids[i];
      if (a.getBoundingClientRect().right > b.getBoundingClientRect().left + 0.5) problems.push('buttons overlap: ' + a.className + ' / ' + b.className);
    }
  }
  const overlap = problems.length ? problems.join(' | ') : null;
  // On the same line, the selectors never reach into the right group (a long name is cut inside its button).
  const right = document.querySelector('.bt-session-composer-area .bt-composer-right');
  const cross = sel && right && Math.abs(sel.getBoundingClientRect().top - right.getBoundingClientRect().top) < 4
    ? Math.max(0, Math.round(sel.getBoundingClientRect().right - right.getBoundingClientRect().left)) : 0;
  return { width: innerWidth, canvas: !!document.querySelector('.bt-work-toolbar'), page: doc.scrollWidth - doc.clientWidth, chat: chat.scrollWidth - chat.clientWidth, wide, overlap, cross };
})()`;

test('a session with wide things in it: no sideways scroll in the page nor the chat, and engine and model apart', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp(turns);
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const proj = await s.project('un-proyecto-con-un-nombre-bastante-largo');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: proj });
    await writeFile(join(proj, 'notas.txt'), 'hola\n');
    // A coordinator with a long name, so the header says «responde a …».
    const boss = await s.session(proj, 'hola');
    await s.post(`/api/sessions/${boss}/rename`, { name: 'Pulido de la coordinación de las sesiones de la tarde' });
    const sid = await s.session(proj, 'ancho');
    await s.post(`/api/sessions/${sid}/parent`, { parentId: boss });
    await s.post(`/api/sessions/${sid}/rename`, { name: 'Worktrees para OpenCode con un nombre largo' });
    await signIn(page, s);
    for (const width of [1100, 1280, 1440]) {
      await atWidth(page, width, 900);
      for (const hash of [`#/session/${sid}`, `#/session/${sid}/files`]) {
        await goTo(page, hash);
        const canvas = hash.endsWith('/files');
        // The screen of this address, not the one before it: the canvas there or gone.
        await page.waitFor(`document.querySelector('.bt-session-chat-body .chat pre') && document.querySelector('.bt-engine-selectors') && ${canvas ? '' : '!'}document.querySelector('.bt-work-toolbar')`, `the chat and the box at ${width}`);
        const f = await page.eval<Fit>(measure);
        assert.equal(f.canvas, canvas);
        const where = `${width} px, canvas ${f.canvas ? 'open' : 'closed'}`;
        assert.ok(f.page <= 0, `${where}: the page scrolls ${f.page} px sideways: ${JSON.stringify(f)}`);
        assert.ok(f.chat <= 0, `${where}: the chat scrolls ${f.chat} px sideways: ${JSON.stringify(f)}`);
        assert.deepEqual(f.wide, [], `${where}: nothing pokes out of the chat`);
        assert.equal(f.overlap, null, `${where}: engine and model apart`);
        assert.ok(f.cross <= 0.5, `${where}: the selectors do not reach the right group`);
      }
    }
  } finally {
    await b.close();
    await s.close();
  }
});

/** OpenCode made ready from a made-up program, as the API tests do: two assistants, so the box shows the engine. */
function opencodeReady() {
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const exe = Buffer.from('#!/bin/sh\necho opencode 9.9.9\n'.repeat(100));
  const zip = zipOf([{ name: 'opencode', data: exe }]);
  const release: BinaryRelease = {
    id: 'opencode', version: '9.9.9', base: 'https://github.com/example/opencode/releases/download/v9.9.9',
    assets: { 'test-os': { file: 'opencode-test.zip', size: zip.length, sha256: sha(zip), member: 'opencode', binarySize: exe.length, binarySha256: sha(exe) } },
  };
  return {
    opencodeDownload: { release, platform: 'test-os', fetch: async () => new Response(new Uint8Array(zip), { status: 200, headers: { 'content-length': String(zip.length) } }) },
    opencodeEngine: new FakeEngine(),
  };
}

test('model and permissions share a narrow bar without painting over each other: each name is cut inside its button', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({}, opencodeReady());
  try {
    assert.equal((await s.post('/api/assistants/opencode/try')).status, 202);
    await until(async () => (await s.get<{ ready?: string[] }>('/api/state')).ready?.length === 2, 'two assistants ready');
    const proj = await s.project();
    const sid = await s.session(proj, 'hola');
    // And one in the middle of a turn: its bar's right group is wider (the «Cuándo» menu's modes, stop).
    const { id: busy } = (await (await s.post('/api/sessions', { cwd: proj, text: 'hold', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await s.get<{ summary: { state: string } }>(`/api/sessions/${busy}`)).summary.state === 'running', 'a turn running');
    const cases = [[1100, `#/session/${sid}/files`], [1280, `#/session/${sid}/files`], [1100, `#/session/${sid}`], [1440, `#/session/${sid}`],
      [1100, `#/session/${busy}/files`], [1440, `#/session/${busy}`], [390, `#/session/${busy}`]] as const;
    await eachScreen(s, cases.map(([w]) => [w, w < 500 ? 844 : 900] as const), async (page, width, i) => {
      const hash = cases[i]![1];
      await goTo(page, hash);
      const canvas = hash.endsWith('/files');
      await page.waitFor(`document.querySelector('.bt-session-composer-area .bt-engine-selectors .bt-model-btn') && ${canvas ? '' : '!'}document.querySelector('.bt-work-toolbar')`, `the model in the box's bar at ${width}`);
      const f = await page.eval<Fit & { barOut: number; barOutWhat: string }>(`(() => {
        const f = ${measure};
        const bar = document.querySelector('.bt-session-composer-area .bt-composer-bar');
        const b = bar.getBoundingClientRect();
        const out = [...bar.querySelectorAll('button')].filter((x) => x.offsetParent).map((x) => ({ x, by: x.getBoundingClientRect().right - b.right })).sort((p, q) => q.by - p.by)[0];
        f.barOut = Math.max(0, out?.by ?? 0);
        f.barOutWhat = out && out.by > 0.5 ? (out.x.className + ' «' + out.x.innerText.trim().slice(0, 30) + '» bar ' + Math.round(b.left) + '-' + Math.round(b.right)) : '';
        return f;
      })()`);
      const where = `${width} px ${hash.includes(busy) ? 'running' : 'idle'}, canvas ${f.canvas ? 'open' : 'closed'}`;
      assert.equal(f.overlap, null, `${where}: ${JSON.stringify(f)}`);
      assert.ok(f.barOut <= 0.5, `${where}: a button of the bar past its right edge by ${f.barOut} px: ${f.barOutWhat}`);
      assert.ok(f.cross <= 0.5, `${where}: the selectors do not reach the right group`);

      // A much longer model name than any real one: no cap in the session, «…» inside its button and
      // the bar's buttons where they were (Enviar included).
      const long = await page.eval<Fit & { barOut: number; barOutWhat: string; maxW: string; labelCut: boolean }>(`(() => {
        const label = document.querySelector('.bt-model-btn-label');
        const was = label.textContent;
        label.textContent = 'Sonnet 4.5 (1M context) · muy alto · Claude Code · un nombre larguísimo de modelo';
        const f = ${measure};
        const btn = document.querySelector('.bt-session-composer-area .bt-model-btn');
        f.maxW = getComputedStyle(btn).maxWidth;
        f.labelCut = label.scrollWidth > label.clientWidth + 1;
        const bar = document.querySelector('.bt-session-composer-area .bt-composer-bar');
        const b = bar.getBoundingClientRect();
        const out = [...bar.querySelectorAll('button')].filter((x) => x.offsetParent).map((x) => ({ x, by: x.getBoundingClientRect().right - b.right })).sort((p, q) => q.by - p.by)[0];
        f.barOut = Math.max(0, out?.by ?? 0);
        f.barOutWhat = out && out.by > 0.5 ? (out.x.className + ' «' + out.x.innerText.trim().slice(0, 30) + '» bar ' + Math.round(b.left) + '-' + Math.round(b.right)) : '';
        label.textContent = was;
        return f;
      })()`);
      assert.equal(long.maxW, 'none', `${where}: the session's model has no width cap: ${JSON.stringify(long)}`);
      assert.equal(long.overlap, null, `${where}, long name: ${JSON.stringify(long)}`);
      assert.ok(long.barOut <= 0.5, `${where}, long name: a button of the bar past its right edge by ${long.barOut} px: ${long.barOutWhat}`);
      assert.ok(long.cross <= 0.5, `${where}, long name: the selectors do not reach the right group`);
      if (width < 500) assert.ok(long.labelCut, `${where}: a long name is cut inside its button, never painted over: ${JSON.stringify(long)}`);

      if (hash.includes(busy)) {
        // A finger at the phone width: the box and its menu use the touch sizes. Wait for the page to
        // be a touch screen and the box to redraw with its «+»: before that, the bar's «Cuándo» is
        // there only until the media query lands, and pressing it would press a button that goes.
        if (width < 500) {
          await page.touch();
          await until(() => page.eval<boolean>(`matchMedia('(pointer: coarse)').matches && !!document.querySelector('.bt-session-composer-area .bt-more-trigger') && !document.querySelector('.bt-session-composer-area .bt-composer-right .bt-when-btn')`), `the phone's box at ${width}`);
          // The running turn in the phone's box: its «+» sheet holds «Parar» and «Cuándo».
          await page.eval(`document.querySelector('.bt-session-composer-area .bt-more-trigger').click()`);
          await page.waitFor(`[...document.querySelectorAll('.bt-more-menu .bt-more-row')].some((b) => b.textContent.trim() === 'Parar')`, `the running box's actions at ${width}`);
        } else {
          // The client may still show the session as it was before the turn started: wait for the box
          // itself to offer «Cuándo» with the turn running.
          await page.waitFor(`!!document.querySelector('.bt-session-composer-area .bt-stop-btn') && document.querySelector('.bt-session-composer-area .bt-composer-right .bt-when-btn')?.getAttribute('aria-label')?.startsWith('Cuándo')`, `the running box at ${width}`);
        }
        // The «Cuándo» control: in the bar on the desk, in the open «+» sheet on a phone. One menu
        // with «Ahora / Al acabar» on top and «Programar» below; it fits the screen, and «Al acabar»
        // adds its text to the button without pushing the bar out.
        const whenBtn = width < 500 ? '.bt-more-menu .bt-when-btn' : '.bt-session-composer-area .bt-composer-right .bt-when-btn';
        await page.eval(`document.querySelector(${JSON.stringify(whenBtn)}).click()`);
        await page.waitFor(`document.querySelectorAll('.bt-later-menu [role="menuitemradio"]').length === 2`, `the «Cuándo» menu at ${width}`);
        const when = await page.eval<{ fits: boolean; radios: number }>(`(() => {
          const m = document.querySelector('.bt-later-menu');
          const r = m.getBoundingClientRect();
          return { fits: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight + 0.5,
            radios: m.querySelectorAll('[role="menuitemradio"]').length };
        })()`);
        assert.ok(when.fits, `${where}: the «Cuándo» menu fits the screen: ${JSON.stringify(when)}`);
        assert.equal(when.radios, 2, `${where}: «Ahora» and «Al acabar»`);
        if (width < 500) {
          const least = await page.eval<number>(`Math.min(...[...document.querySelectorAll('.bt-later-menu .menu-item')].map((x) => x.getBoundingClientRect().height))`);
          assert.ok(least >= 43.5, `${where}: every option of the menu is 44 px tall, the least is ${least}`);
        }
        await page.eval(`(() => { const b = [...document.querySelectorAll('.bt-later-menu [role="menuitemradio"]')].find((x) => x.textContent.trim() === 'Al acabar'); b.click(); return true; })()`);
        await page.waitFor(`document.querySelector(${JSON.stringify(whenBtn)})?.textContent.includes('Al acabar') && !document.querySelector('.bt-later-menu')`, `«Al acabar» chosen at ${width}`);
        const after = await page.eval<{ out: number; what: string; page: number; chat: number }>(`(() => {
          const bar = document.querySelector('.bt-session-composer-area .bt-composer-bar');
          const b = bar.getBoundingClientRect();
          const out = [...bar.querySelectorAll('button')].filter((x) => x.offsetParent).map((x) => ({ x, by: x.getBoundingClientRect().right - b.right })).sort((p, q) => q.by - p.by)[0];
          const chat = document.querySelector('.bt-session-chat-body .chat');
          return { out: Math.max(0, out?.by ?? 0), what: out && out.by > 0.5 ? out.x.className + ' «' + out.x.innerText.trim().slice(0, 30) + '»' : '',
            page: document.documentElement.scrollWidth - document.documentElement.clientWidth, chat: chat.scrollWidth - chat.clientWidth };
        })()`);
        assert.ok(after.out <= 0.5, `${where}, «Al acabar»: a button of the bar past its right edge by ${after.out} px: ${after.what}`);
        assert.ok(after.page <= 0, `${where}, «Al acabar»: the page scrolls ${after.page} px sideways`);
        assert.ok(after.chat <= 0, `${where}, «Al acabar»: the chat scrolls ${after.chat} px sideways`);
        // The turn is still the same one: wait for its stop control, so a stale page is not clicked.
        await page.waitFor(width < 500
          ? `[...document.querySelectorAll('.bt-more-menu .bt-more-row')].some((b) => b.textContent.trim() === 'Parar')`
          : `!!document.querySelector('.bt-session-composer-area .bt-stop-btn')`, `the turn still running at ${width}`);
        // Back to «Ahora», so the next screen starts where this one did.
        await page.eval(`document.querySelector(${JSON.stringify(whenBtn)}).click()`);
        await page.waitFor(`document.querySelectorAll('.bt-later-menu [role="menuitemradio"]').length === 2`, `the «Cuándo» menu again at ${width}`);
        await page.eval(`(() => { const b = [...document.querySelectorAll('.bt-later-menu [role="menuitemradio"]')].find((x) => x.textContent.trim() === 'Ahora'); b.click(); return true; })()`);
        await page.waitFor(`!document.querySelector(${JSON.stringify(whenBtn)})?.textContent.includes('Al acabar')`, `«Ahora» again at ${width}`);
        // The keyboard: Enter opens it, the arrows move through the modes, Esc closes it and gives the
        // focus back to the control (and the page keeps its own Esc for the turn).
        if (width === 1440 && !canvas) {
          await page.eval(`document.querySelector('.bt-when-btn').focus()`);
          await page.key('Enter');
          await page.waitFor(`document.querySelector('.bt-later-menu [role="menuitemradio"]')`, 'the menu opened with Enter');
          await page.waitFor(`document.activeElement?.textContent?.trim() === 'Ahora'`, 'the focus on the first mode');
          await page.key('ArrowDown');
          await page.waitFor(`document.activeElement?.textContent?.trim() === 'Al acabar'`, 'the arrow key moves to «Al acabar»');
          await page.key('Escape');
          await page.waitFor(`!document.querySelector('.bt-later-menu') && document.activeElement?.classList.contains('bt-when-btn')`, 'Esc closes the menu and returns the focus');
        }
      }
    });

    // The launch card keeps its own cap, so it looks as before.
    const lb = await openBrowser(chrome!, s.dir, 1280, 900);
    try {
      await signIn(lb.page, s);
      await goTo(lb.page, '#/new');
      await lb.page.waitFor(`document.querySelector('.bt-launch-card .bt-model-btn')`, 'the launch card');
      const launch = `getComputedStyle(document.querySelector('.bt-launch-card .bt-model-btn')).maxWidth`;
      assert.equal(await lb.page.eval<string>(launch), '240px', 'the launch card keeps its cap');
      await lb.page.setViewport(390, 844);
      await lb.page.touch();
      await lb.page.waitFor(`innerWidth === 390 && ${launch} === '170px'`, 'the launch card at 390 with its own cap');
    } finally {
      await lb.close();
    }
  } finally {
    await s.close();
  }
});

interface QueueFit { width: number; listScroll: number; nested: string[]; chat: number; chatFolded: number; line: number; cards: number }
/** The open queue: no scroll of its own, nothing else in the session scrolling up and down but the chat. */
const queueFit = `(() => {
  const pane = document.querySelector('.bt-session-pane');
  const chat = pane.querySelector('.bt-session-chat-body .chat');
  const list = pane.querySelector('.queue-list');
  const nested = [...pane.querySelectorAll('*')].filter((el) => {
    if (el === chat || chat.contains(el)) return false;
    const s = getComputedStyle(el);
    return (s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 1;
  }).map((el) => el.tagName.toLowerCase() + '.' + [...el.classList].join('.'));
  return { width: innerWidth, listScroll: list ? (['auto', 'scroll'].includes(getComputedStyle(list).overflowY) ? 1 : 0) : -1, nested, chat: chat.clientHeight,
    chatFolded: Number(chat.dataset.folded || 0), line: parseFloat(getComputedStyle(pane.querySelector('.chat-col') ?? chat).lineHeight) || 20,
    cards: pane.querySelectorAll('.queue-list .queue-card').length };
})()`;

test('the open queue never scrolls by itself and the chat keeps its share: 2 and 6 long messages, desktop and phone', { skip, timeout: 300_000 }, async () => {
  const s = await browserApp({});
  try {
    const proj = await s.project();
    const long = (i: number) => `Mensaje ${i}: ${'revisa el detalle de la etiqueta y dime qué falta antes de seguir con la pieza siguiente; '.repeat(4)}`;
    const busy = async (n: number) => {
      const { id } = (await (await s.post('/api/sessions', { cwd: proj, text: 'hold', permissionMode: 'default' })).json()) as { id: string };
      await until(async () => (await s.get<{ summary: { state: string } }>(`/api/sessions/${id}`)).summary.state === 'running', 'a turn running');
      for (let i = 1; i <= n; i++) await s.post(`/api/sessions/${id}/messages`, { text: long(i), mode: 'after' });
      await until(async () => (await s.get<{ summary: { queue: unknown[] } }>(`/api/sessions/${id}`)).summary.queue.length === n, `${n} waiting`);
      return id;
    };
    const two = await busy(2);
    const six = await busy(6);
    await eachScreen(s, [[1100, 900], [1440, 900], [390, 844]], async (page, width) => {
      for (const [sid, n] of [[two, 2], [six, 6]] as const) {
        await goTo(page, `#/session/${sid}`);
        await page.waitFor(`document.querySelector('.bt-session-composer-area .queue-toggle') && !document.querySelector('.bt-work-toolbar')`, `the queue line at ${width}`);
        // The chat's height with the queue folded, kept to compare.
        await page.eval(`(() => { const c = document.querySelector('.bt-session-chat-body .chat'); c.dataset.folded = String(c.clientHeight); return true; })()`);
        await page.eval(`document.querySelector('.bt-session-composer-area .queue-toggle').click()`);
        await page.waitFor(`document.querySelectorAll('.queue-list .queue-card').length > 0`, 'the open list');
        const f = await page.eval<QueueFit>(queueFit);
        const where = `${width} px, ${n} waiting`;
        assert.equal(f.cards, Math.min(n, 3), `${where}: the first three at most: ${JSON.stringify(f)}`);
        assert.equal(f.listScroll, 0, `${where}: the list is no scroll box of its own: ${JSON.stringify(f)}`);
        assert.deepEqual(f.nested, [], `${where}: nothing in the session scrolls up and down but the chat`);
        const least = Math.min(f.chatFolded / 2, 8 * f.line);
        assert.ok(f.chat >= least, `${where}: the chat keeps at least ${Math.round(least)} px (half its height or 8 lines), has ${f.chat}: ${JSON.stringify(f)}`);
        // All of them, and one long message whole: still nothing scrolls but the chat, which keeps its height.
        await page.eval(`(() => { document.querySelector('.queue-list .queue-more')?.click(); document.querySelector('.queue-list .queue-whole')?.click(); return true; })()`);
        await page.waitFor(`document.querySelectorAll('.queue-list .queue-card').length === ${n} && !!document.querySelector('.queue-list .queue-text.is-whole')`, 'every message, one whole');
        const g = await page.eval<QueueFit>(queueFit);
        assert.deepEqual(g.nested, [], `${where}, all open: nothing in the session scrolls up and down but the chat`);
        assert.ok(g.chat >= least, `${where}, all open: the chat keeps at least ${Math.round(least)} px, has ${g.chat}`);
        await page.eval(`document.querySelector('.bt-session-composer-area .queue-toggle').click()`);
      }
    });
  } finally {
    await s.close();
  }
});
