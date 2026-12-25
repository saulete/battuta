import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp, type AppOptions } from '../src/wiring.ts';
import { FakeEngine, type FakeScript } from '../src/engine/fake.ts';
import { withoutSecrets } from '../src/system/exec.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A real browser for end-to-end tests: Chrome (test/chrome.ts) driven over its DevTools protocol, no
 * new dependency. Its profile lives in the test's own temporary folder, and Chrome runs in its own
 * process group: close() ends the whole group and removes the folder, also when the test fails
 * midway, and a test process that exits takes it along.
 */

const UNIX = process.platform !== 'win32';
/** Every Chrome still open, ended if the test process goes without closing it. */
const open = new Set<ChildProcess>();
const endTree = (p: ChildProcess) => {
  if (p.exitCode !== null || p.pid === undefined) return;
  try { if (UNIX) process.kill(-p.pid, 'SIGKILL'); else p.kill('SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* gone */ } }
};
process.once('exit', () => { for (const p of open) endTree(p); });
// Cut by a signal (the runner's limit, Ctrl+C): Chrome goes first, then the signal does what it does.
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.once(sig, () => { for (const p of open) endTree(p); process.kill(process.pid, sig); });
}

export interface Page {
  /** Exceptions thrown in the page and console.error calls, in order. */
  errors: string[];
  /** Every URL the page asked for, in order (Network.requestWillBeSent). */
  requests: string[];
  goto(url: string): Promise<void>;
  /** An expression in the page (an async one is awaited); its value, as JSON. */
  eval<T = unknown>(expression: string): Promise<T>;
  /** Waits until `expression` is truthy in the page; its value. */
  waitFor<T = unknown>(expression: string, what: string, ms?: number): Promise<T>;
  /** Clicks the first visible button, link, tab or menu item whose text or name is exactly `label`. */
  click(label: string, within?: string): Promise<void>;
  /** Presses the first visible element that matches `selector` with the real mouse (down and up at its centre), as a person does. */
  mouseClick(selector: string): Promise<void>;
  /** Moves the real mouse over the first visible element that matches `selector`, with no press. */
  mouseMove(selector: string): Promise<void>;
  /** Moves the real mouse to a point of the page, with decimals as a real pointer has, with no press. */
  mouseTo(x: number, y: number): Promise<void>;
  /** Presses the real mouse where `mouseTo` left it. */
  mousePress(): Promise<void>;
  /** Taps the first visible element that matches `selector` with an emulated touch (a real finger). */
  tap(selector: string): Promise<void>;
  /** Presses a key with the real keyboard (`Tab`, `ArrowRight`…), as a person does. */
  key(name: string): Promise<void>;
  /** Types into the first visible input or textarea whose label (or aria-label/placeholder) contains `label`. */
  type(label: string, value: string): Promise<void>;
  /** The page's visible text. */
  text(): Promise<string>;
  /** A PNG of what is on screen, saved at `path` (a check of how it looks, not a test). */
  screenshot(path: string): Promise<void>;
  setViewport(width: number, height: number): Promise<void>;
  /** Emulates a touch screen: `(pointer: coarse)` and `(hover: none)`, as on a phone. */
  touch(): Promise<void>;
  /** The page has the focus, as the window a person looks at: without it Chrome sends no `focusin`. */
  focused(): Promise<void>;
  /**
   * The system's light or dark, as the operating system would say it (`prefers-color-scheme`), for a
   * page whose theme follows the system. Writing `data-theme` by hand does not hold: the app writes
   * its own theme back whenever its state comes again.
   */
  colorScheme(scheme: 'light' | 'dark'): Promise<void>;
  /** Blocks the requests whose URL matches a pattern (`*woff2*`), also across navigations; `[]` lets them through again. */
  block(patterns: string[]): Promise<void>;
}

/**
 * The middle of the first visible element that matches `selector`, brought into view, once it stands
 * still (the same place on two frames) and that point is on the element itself: while the page still
 * moves (a picture that loads above it, a panel or a menu coming in), the press would land elsewhere.
 * Null until then.
 */
function pointOn(selector: string): string {
  return `(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.offsetParent !== null);
    if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect();
    return new Promise((ok) => requestAnimationFrame(() => {
      const again = el.getBoundingClientRect();
      if (again.left !== r.left || again.top !== r.top || again.width !== r.width || again.height !== r.height) return ok(null);
      const x = r.left + r.width / 2; const y = r.top + r.height / 2; const hit = document.elementFromPoint(x, y);
      ok(hit && (hit === el || el.contains(hit)) ? { x, y } : null);
    })); })()`;
}

/**
 * Watches where the next press goes in this page (`window.__btPress.got`): `it` when it reaches the
 * element `selector` names (or something inside it), the tag and class of another element when it
 * lands there, and `none` while no element of this page has had it.
 */
function watchPress(selector: string): string {
  return `(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.offsetParent !== null);
    window.__btPress = { el, got: 'none' };
    if (!window.__btPressWatch) {
      window.__btPressWatch = true;
      const seen = (e) => { const p = window.__btPress; if (!p || p.got !== 'none') return;
        const t = e.target; p.got = p.el && t instanceof Node && (t === p.el || p.el.contains(t)) ? 'it'
          : t instanceof Element ? (t.tagName.toLowerCase() + (t.className && typeof t.className === 'string' ? '.' + t.className.trim().split(/\\s+/).join('.') : '')) : String(t); };
      window.addEventListener('pointerdown', seen, true);
      window.addEventListener('mousedown', seen, true);
    }
    return true; })()`;
}

/**
 * The DevTools address of a Chrome that is starting, once it listens: from its «DevTools listening
 * on» line, or from the `DevToolsActivePort` file it writes in its profile (the caller removes an old
 * one before it starts Chrome). It waits for that, not for a fixed time: on a busy machine Chrome can
 * take far longer than on an idle one. A Chrome that exits first fails with what it said.
 */
export async function chromeListening(proc: ChildProcess, profile: string): Promise<string> {
  let err = '';
  let url: string | null = null;
  let exited = false;
  proc.stderr!.on('data', (d: Buffer) => { err += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(err); if (m) url = m[1]!; });
  proc.once('exit', () => { exited = true; });
  const fromFile = async (): Promise<string | null> => {
    const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    const [port, path] = text.split('\n');
    return port && path && /^\d+$/.test(port.trim()) ? `ws://127.0.0.1:${port.trim()}${path.trim()}` : null;
  };
  await until(async () => url !== null || exited || (url = await fromFile()) !== null, 'Chrome listening (its DevTools address)');
  if (!url) throw new Error(`chrome exited: ${err.slice(-500)}`);
  return url;
}

/** Opens Chrome headless with its profile under `dir`. */
export async function openBrowser(chrome: string, dir: string, width = 1440, height = 900, o: { ignoreCertificateErrors?: boolean } = {}): Promise<{ page: Page; close: () => Promise<void> }> {
  const profile = join(dir, 'chrome-profile');
  await mkdir(profile, { recursive: true });
  // A Chrome opened before on this profile left its port here: only the one about to start counts.
  await rm(join(profile, 'DevToolsActivePort'), { force: true });
  const proc = spawn(chrome, ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', ...(o.ignoreCertificateErrors ? ['--ignore-certificate-errors'] : []), 'about:blank'], {
    stdio: ['ignore', 'ignore', 'pipe'], env: withoutSecrets(), detached: UNIX,
  });
  open.add(proc);
  const close = async () => {
    endTree(proc);
    open.delete(proc);
    await new Promise<void>((r) => { if (proc.exitCode !== null || proc.signalCode) r(); else { proc.once('exit', () => r()); setTimeout(r, 3000); } });
  };
  try {
    const wsUrl = await chromeListening(proc, profile);
    const targets = await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
    let id = 0;
    const waiting = new Map<number, { res: (v: Record<string, unknown>) => void; rej: (e: Error) => void }>();
    const loaded: (() => void)[] = [];
    const errors: string[] = [];
    const requests: string[] = [];
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data)) as { id?: number; method?: string; result?: Record<string, unknown>; error?: { message: string }; params?: Record<string, unknown> };
      if (m.id) {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.error) w?.rej(new Error(m.error.message)); else w?.res(m.result ?? {});
      }
      if (m.method === 'Page.loadEventFired') loaded.splice(0).forEach((f) => f());
      if (m.method === 'Network.requestWillBeSent') requests.push(String((m.params as { request?: { url?: string } } | undefined)?.request?.url ?? ''));
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params!.exceptionDetails as { text: string; exception?: { description?: string } };
        errors.push(`exception: ${d.exception?.description ?? d.text}`);
      }
      if (m.method === 'Runtime.consoleAPICalled' && m.params!.type === 'error') {
        const args = (m.params!.args as { value?: unknown; description?: string }[]).map((a) => String(a.value ?? a.description ?? ''));
        errors.push(`console.error: ${args.join(' ')}`);
      }
    });
    const send = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((res, rej) => {
      const n = ++id;
      waiting.set(n, { res, rej });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    const evalIn = async <T>(expression: string): Promise<T> => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }) as { result: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } } };
      if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value as T;
    };
    /** Where `mouseTo` left the pointer. */
    let pointer = { x: 0, y: 0 };
    const page: Page = {
      errors,
      requests,
      goto: async (url) => { const onLoad = new Promise<void>((r) => loaded.push(r)); await send('Page.navigate', { url }); await onLoad; },
      eval: evalIn,
      waitFor: async <T>(expression: string, what: string, ms = 20_000) => {
        const end = Date.now() + ms;
        for (;;) {
          const v = await evalIn<T>(expression).catch(() => undefined);
          if (v) return v;
          if (Date.now() > end) throw new Error(`timed out waiting for ${what}; page: ${(await evalIn<string>('document.body.innerText').catch(() => '')).slice(0, 1500)}`);
          await new Promise((r) => setTimeout(r, 100));
        }
      },
      click: async (label, within = 'body') => {
        const sel = 'button, a, [role=tab], [role=menuitem], [role=option], summary';
        const expr = `(() => { const root = document.querySelector(${JSON.stringify(within)}); if (!root) return 'no-root';
          const els = [...root.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.offsetParent !== null && !e.disabled);
          const want = ${JSON.stringify(label)};
          const el = els.find((e) => e.textContent.trim() === want || e.getAttribute('aria-label') === want);
          if (!el) return 'missing'; el.scrollIntoView({ block: 'center' }); el.click(); return 'ok'; })()`;
        const end = Date.now() + 10_000;
        for (;;) {
          const r = await evalIn<string>(expr);
          if (r === 'ok') return;
          if (Date.now() > end) throw new Error(`no visible «${label}» to press (${r}); page: ${(await evalIn<string>('document.body.innerText')).slice(0, 1500)}`);
          await new Promise((res) => setTimeout(res, 100));
        }
      },
      mouseClick: async (selector) => {
        const end = Date.now() + 20_000;
        for (;;) {
          const at = await page.waitFor<{ x: number; y: number }>(pointOn(selector), `a visible ${selector} to press`);
          await evalIn(watchPress(selector));
          for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
            await send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
          }
          // Where the press went. The page can still move between the point and the press, when
          // something outside it takes the focus: a PDF viewer that finishes loading in a frame
          // scrolls itself into view. A press that reached no element of this page (a frame took it)
          // pressed nothing here, and is aimed again. One that landed on another element fails, with
          // that element named. A new page (the press navigated) is the press done.
          const got = await evalIn<string | undefined>('window.__btPress ? window.__btPress.got : undefined').catch(() => undefined);
          if (got === undefined || got === 'it') return;
          if (got !== 'none') throw new Error(`the press on ${selector} landed on ${got}`);
          if (Date.now() > end) throw new Error(`the press on ${selector} never reached it: something in a frame took it each time`);
        }
      },
      mouseMove: async (selector) => {
        const at = await page.waitFor<{ x: number; y: number }>(pointOn(selector), `a visible ${selector} to move the mouse over`);
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
      },
      mouseTo: async (x, y) => { pointer = { x, y }; await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); },
      mousePress: async () => {
        for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...pointer, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
      },
      tap: async (selector) => {
        const at = await page.waitFor<{ x: number; y: number }>(pointOn(selector), `a visible ${selector} to tap`);
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y, radiusX: 1, radiusY: 1, force: 1, id: 1 }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      },
      key: async (name) => {
        const codes: Record<string, number> = { Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
        const k = { key: name, code: name, windowsVirtualKeyCode: codes[name] ?? 0 };
        // Enter carries its character: a button's default action (press it) happens with it.
        if (name === 'Enter') await send('Input.dispatchKeyEvent', { type: 'keyDown', ...k, text: '\r', unmodifiedText: '\r' });
        else await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
      },
      type: async (label, value) => {
        const expr = `(() => { const want = ${JSON.stringify(label)};
          const fields = [...document.querySelectorAll('input, textarea')].filter((e) => e.offsetParent !== null && !e.disabled);
          const named = (e) => [e.getAttribute('aria-label'), e.getAttribute('placeholder'), ...[...(e.labels ?? [])].map((l) => l.textContent),
            e.getAttribute('aria-labelledby') ? (document.getElementById(e.getAttribute('aria-labelledby'))?.textContent ?? '') : ''].filter(Boolean).join(' ');
          const el = fields.find((e) => named(e).includes(want));
          if (!el) return 'missing';
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
          el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`;
        const end = Date.now() + 10_000;
        for (;;) {
          if (await evalIn<string>(expr) === 'ok') return;
          if (Date.now() > end) throw new Error(`no field «${label}» to type in; page: ${(await evalIn<string>('document.body.innerText')).slice(0, 1500)}`);
          await new Promise((res) => setTimeout(res, 100));
        }
      },
      text: () => evalIn<string>('document.body.innerText'),
      screenshot: async (path) => {
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        await writeFile(path, Buffer.from(String(shot.data), 'base64'));
      },
      // Each one answers once the page sees it: the command returns before the page has its new size
      // or pointer, and a slow machine read the old ones (a phone's column at 382, a desktop font).
      setViewport: async (w, h) => {
        await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, screenWidth: w, screenHeight: h, deviceScaleFactor: 1, mobile: w < 600 });
        await page.waitFor(`screen.width === ${w} && screen.height === ${h}`, `the window at ${w}×${h}`);
      },
      touch: async () => {
        await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await page.waitFor(`matchMedia('(pointer: coarse)').matches`, 'a touch screen');
      },
      focused: async () => {
        await send('Emulation.setFocusEmulationEnabled', { enabled: true });
        await page.waitFor('document.hasFocus()', 'the page with the focus');
      },
      colorScheme: async (scheme) => {
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
        await page.waitFor(`matchMedia('(prefers-color-scheme: ${scheme})').matches`, `the system in ${scheme}`);
      },
      block: async (patterns) => { await send('Network.setBlockedURLs', { urls: patterns }); },
    };
    await page.setViewport(width, height);
    return { page, close: async () => { try { ws.close(); } catch { /* closed */ } await close(); } };
  } catch (e) {
    await close();
    throw e;
  }
}

/**
 * A Battuta for the browser: its own data folder (settings past the first-time steps, the demo
 * offer answered), the fake engine with `turns`, and `opts` for createApp. Signed in at `base`.
 */
export async function browserApp(turns: FakeScript['turns'], opts: Partial<AppOptions> = {}, moreEnv: (dir: string) => Promise<Record<string, string>> = async () => ({})) {
  const t = await tempDir();
  const home = join(t.dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', modules: { start: 'development' }, firstTime: 'done', prepare: 'done' }));
  await writeFile(join(home, 'demo-project.json'), JSON.stringify({ offer: 'answered' }));
  const engine = new FakeEngine({ turns });
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...(await moreEnv(t.dir)) }, port: 0, engine, ...opts });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session: login } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': login, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  /** A one-time address that signs the browser in (it never carries the token). */
  const signInUrl = async (hash = '') => {
    const r = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    return `${base}/#c=${r.code}${hash ? `&to=${hash}` : ''}`;
  };
  /** A project folder of this Battuta's. */
  const project = async (name = 'proyecto') => {
    const path = join(await realpath(t.dir), name);
    await mkdir(path, { recursive: true });
    await post('/api/projects', { path });
    return path;
  };
  /** A session that started with `text` and finished its turn (the fake engine answers it). */
  const session = async (cwd: string, text: string) => {
    const { id } = (await (await post('/api/sessions', { cwd, text, permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await get<{ summary: { state: string } }>(`/api/sessions/${id}`)).summary.state === 'idle', `session «${text}» idle`);
    return id;
  };
  return { app, engine, dir: t.dir, home, base, post, get, signInUrl, project, session, async close() { await app.close().catch(() => {}); await t.cleanup(); } };
}

/** The browser signed in at `s`, on the shell. */
export async function signIn(page: Page, s: { signInUrl: () => Promise<string> }): Promise<void> {
  await page.goto(await s.signInUrl());
  await page.waitFor('document.querySelector(".bt-app-shell")', 'the app shell');
}

/** Goes to a hash address and waits for it. */
export async function goTo(page: Page, hash: string): Promise<void> {
  await page.eval(`location.hash = ${JSON.stringify(hash)}`);
  await page.waitFor(`location.hash === ${JSON.stringify(hash)}`, hash);
}
