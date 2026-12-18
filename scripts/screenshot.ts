/**
 * Development helper: a screenshot of a page with headless Chrome over the DevTools protocol, so a
 * phone width (390 px, below Chrome's 500 px window minimum) can be emulated.
 *   node scripts/screenshot.ts <url> <out.png> [--mobile] [--wait ms] [--width px] [--height px] [--click selector]… [--eval js]… [--after ms] [--chrome path]
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, out] = process.argv.slice(2);
if (!url || !out) throw new Error('usage: node scripts/screenshot.ts <url> <out.png> [--mobile] [--wait ms]');
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const mobile = process.argv.includes('--mobile');
const wait = Number(arg('--wait') ?? 2500);
const width = Number(arg('--width') ?? (mobile ? 390 : 1440));
const height = Number(arg('--height') ?? (mobile ? 844 : 900));
const scheme = arg('--scheme');
const chrome = arg('--chrome') ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const profile = await mkdtemp(join(tmpdir(), 'battuta-shot-'));
const proc = spawn(chrome, ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--hide-scrollbars', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
try {
  const wsUrl = await new Promise<string>((resolve, reject) => {
    let err = '';
    proc.stderr!.on('data', (d: Buffer) => { err += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(err); if (m) resolve(m[1]!); });
    setTimeout(() => reject(new Error('chrome did not start')), 15_000);
  });
  const port = new URL(wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { type: string; webSocketDebuggerUrl: string }[];
  const ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const waiting = new Map<number, (v: unknown) => void>();
  ws.addEventListener('message', (e) => { const m = JSON.parse(String(e.data)) as { id?: number; result?: unknown }; if (m.id) waiting.get(m.id)?.(m.result); });
  const send = (method: string, params: Record<string, unknown> = {}) => new Promise<unknown>((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  await send('Emulation.setDeviceMetricsOverride', mobile ? { width, height, deviceScaleFactor: 2, mobile: true } : { width, height, deviceScaleFactor: 1, mobile: false });
  if (scheme === 'light' || scheme === 'dark') await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
  await send('Page.enable');
  await send('Page.navigate', { url });
  await new Promise((r) => setTimeout(r, wait));
  // --click <css selector> (repeatable): clicks each, in order, to open a menu or a dialog first.
  // --eval <js> (repeatable, in the same order): runs it in the page, e.g. to pick a file for an input;
  // a promise is awaited, so an eval can also wait (for a change on disk to be seen).
  for (let i = 0; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a !== '--click' && a !== '--eval') continue;
    const js = a === '--click' ? `document.querySelector(${JSON.stringify(process.argv[i + 1])})?.click()` : process.argv[i + 1]!;
    await send('Runtime.evaluate', { expression: js, awaitPromise: true });
    await new Promise((r) => setTimeout(r, 600));
  }
  // --after ms: waits once more after the clicks (a menu that loads its list).
  await new Promise((r) => setTimeout(r, Number(arg('--after') ?? 0)));
  const shot = await send('Page.captureScreenshot', { format: 'png' }) as { data: string };
  await writeFile(out, Buffer.from(shot.data, 'base64'));
  ws.close();
} finally {
  proc.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
