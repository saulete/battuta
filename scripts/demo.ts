/**
 * An invented, throwaway world to look at Battuta without real sessions (fake engine, made-up
 * projects: spec 2 «genérico»). It has every state of the mockup: asks of each kind, sessions
 * working, stopped, starting, a child, closed and archived ones, an outside session waiting in the
 * IDE, one stopped and one with the project's own model, a Battuta session also open in the IDE, an
 * orphan, routines of each kind, a proposal, files a session showed, usage over days and the plan limit,
 * the trash with a file whose place is taken, and an idle session with a scheduled task to take to the terminal.
 *
 *   node scripts/demo.ts build <empty folder> [--port 18791] [--lang es|en] [--limit] [--calm] [--collapsed] [--light|--dark] [--no-routines] [--fresh] [--no-git] [--profile office] [--first-start] [--damaged-index] [--lost-trash]
 *       builds the world, starts Battuta in the background and fills it through its API.
 *       (--lang en: the page and the world itself in English: projects, sessions, chats, routines,
 *       recipes and documents. Spanish by default. `shot` and `url` use the language of the build.)
 *       Battuta always runs with a made-up home folder (<folder>/user) and without your GitHub
 *       tokens or git author: a stand-in gh signed in to a made-up account lists
 *       made-up repos in «Clonar», and git signs as a made-up author (scripts/demo-env.ts).
 *       (--no-routines: Rutinas empty, with its block on how to make one; best with --calm)
 *       (--profile office: Módulos from the Oficina profile; --first-start: the first-start question)
 *       (--damaged-index: Estado says sessions.json was set aside an hour ago;
 *       --lost-trash: Ajustes › Papelera has a file with no entry, «sin origen»;
 *       --long-chat: post-noviembre has 160 earlier answers, so its chat opens with «Ver mensajes
 *       anteriores» under «En segundo plano»)
 *       (--many-queued: rss-por-etiqueta has 19 messages waiting in its queue, as a coordinator gets)
 *       (--many-answers: coordina-precios has 13 sessions answering to it, 3 alive and 10 finished)
 *       (--fresh: Estado with things to fix, as on a new computer: no stand-in gh, so gh is signed
 *       out, and git has no author; its terminal is bash with a plain prompt.
 *       Merging into main then fails for want of an author, as it would there.)
 *       (--no-git, Mac and Linux: Battuta runs as if git were not installed, for Estado and «Clonar»
 *       without git (spec 6). Only its server loses git: its PATH has every folder of yours, and those that
 *       hold a git are replaced by a copy made of links to everything in them but git. Nothing
 *       outside the demo folder is touched; the demo's own repos are still made with your git.)
 *   node scripts/demo.ts url <folder> [route]     a signed-in address (one use, 60 s)
 *   node scripts/demo.ts shot <folder> <route> <out.png> [--mobile] [--width px] [--height px] [--wait ms] [--file path] [--click selector]
 *   node scripts/demo.ts shot <folder> merge <out.png> [--mobile]   «Juntar» in refactor-webhooks › Ficheros (scripts/demo-merge.ts)
 *       Take these last: the file is put back afterwards, but each one adds a turn to refactor-webhooks
 *       (its last text, its card in Te toca and the money in Uso change), and a turn cannot be undone.
 *   node scripts/demo.ts stop <folder>            stops that Battuta and its stand-in processes
 *
 * Routes: your-turn, running, projects, project/<id>, routines[/n-trig_demo_sales/runs/run_demo_sales_1], deliverables, library[/<skill>], recipes[/<recipe>], new, search, usage, status, settings,
 * session/<id>[/files|git|terminal|activity], outside/<id>. `build` prints the ids of the main sessions.
 */
import { mkdir, writeFile, appendFile, readFile, utimes, rm, readdir, symlink } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { openSync, existsSync } from 'node:fs';
import { join, resolve, dirname, delimiter } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { makePdf, makeChartPng } from './demo-media.ts';
import { demoDocuments, makeDocx } from './demo-office.ts';
import { History, type Who } from '../src/system/history.ts';
import { RETRY, RETRY_MESSAGE, RETRY_PATH, mergeShotSteps } from './demo-merge.ts';
import { demoServerEnv, writeDemoHome, writeFakeGh } from './demo-env.ts';
import { makeT } from '../src/shared/i18n/t.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const [cmd, rootArg] = process.argv.slice(2);
if (!cmd || !rootArg) throw new Error('usage: node scripts/demo.ts build|url|shot|stop <folder> …');
const root = resolve(rootArg);
// The language of the world, chosen at `build` and kept in the folder for `shot`.
const langFile = join(root, 'demo-lang');
const langArg = arg('--lang') ?? 'es';
if (cmd === 'build' && langArg !== 'es' && langArg !== 'en') throw new Error(`--lang is es or en, not ${langArg}`);
const lang: 'es' | 'en' = cmd === 'build'
  ? (langArg === 'en' ? 'en' : 'es')
  : await readFile(langFile, 'utf8').then((x) => (x.trim() === 'en' ? 'en' : 'es'), () => 'es');
/** A text of the world in the language of the build. */
const tr = <T>(es: T, en: T): T => (lang === 'en' ? en : es);
/** Each project's folder by its key (the Spanish name): its name in the page. */
const FOLDER: Record<string, string> = lang === 'en' ? {
  tienda: 'shop', 'app-reservas': 'booking-app', 'api-pagos': 'payments-api', blog: 'blog', personal: 'personal', informes: 'reports',
  'landing-otono': 'autumn-landing', scripts: 'scripts', experimentos: 'experiments', 'charla-meetup': 'meetup-talk',
} : {};
const folder = (key: string) => FOLDER[key] ?? key;
const home = join(root, 'home');
const claude = join(root, 'claude');
const work = join(root, 'work');
const env = (_port: number) => ({
  ...process.env, BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: claude, BATTUTA_ENGINE: 'fake', BATTUTA_FAKE_SCRIPT: join(root, 'fake-script.json'),
  BATTUTA_CLONE_DIR: work,
  // The server's own environment (made-up home, provider keys) is demoServerEnv's, below.
});

// ---------- talking to the running demo ----------

async function portOf(): Promise<number> {
  const s = JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')) as { port: number };
  return s.port;
}

async function signIn(port: number): Promise<string> {
  const token = (await readFile(join(home, 'token'), 'utf8')).trim();
  const r = await fetch(`http://127.0.0.1:${port}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': token, 'content-type': 'application/json' }, body: '{}' });
  const { code } = await r.json() as { code: string };
  const l = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
  return (await l.json() as { session: string }).session;
}

function client(port: number, session: string) {
  const call = async <T = unknown>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  };
  return { get: <T>(p: string) => call<T>('GET', p), post: <T>(p: string, b: unknown = {}) => call<T>('POST', p, b) };
}

async function openUrl(port: number, to?: string, file?: string): Promise<string> {
  const out = execFileSync(process.execPath, [join(repoRoot, 'src', 'main.ts'), 'open', '--print', ...(to ? ['--to', to] : []), ...(file ? ['--file', file] : [])], { env: env(port), encoding: 'utf8' });
  return out.trim().split('\n').pop()!;
}

if (cmd === 'url') {
  console.log(await openUrl(await portOf(), process.argv[4]));
  process.exit(0);
}
if (cmd === 'shot') {
  const [route, out] = process.argv.slice(4);
  if (!route || !out) throw new Error('usage: node scripts/demo.ts shot <folder> <route> <out.png> [--mobile]');
  // --file <path>: that file opens in the Ficheros tab of the route (as `battuta open --file`).
  let to = route;
  let file = arg('--file');
  let extra = process.argv.slice(6).filter((a, i, all) => a !== '--file' && all[i - 1] !== '--file');
  // «merge»: the «Juntar» example, from the file as it was each time, and left so after.
  const retryFile = join(work, folder('api-pagos'), '.claude', 'worktrees', 'refactor-webhooks', RETRY_PATH);
  if (route === 'merge') {
    const port = await portOf();
    await writeFile(retryFile, RETRY.base);
    const sessions = await client(port, await signIn(port)).get<{ id: string; name: string; state: string }[]>('/api/sessions');
    const s = sessions.find((x) => x.name === 'refactor-webhooks' && x.state !== 'closed');
    if (!s) throw new Error('no refactor-webhooks session: build the demo without --calm');
    to = `session/${s.id}/files`;
    file = RETRY_PATH;
    // Its steps first: a --click or --eval given here goes on from the merge view.
    extra = [...mergeShotSteps(RETRY_MESSAGE[lang]), ...extra];
  }
  const url = await openUrl(await portOf(), to, file);
  try {
    execFileSync(process.execPath, [join(repoRoot, 'scripts', 'screenshot.ts'), url, out, ...(extra.includes('--wait') ? [] : ['--wait', '2500']), ...extra], { stdio: 'inherit' });
  } finally {
    // As committed, so the other screenshots show no «1 fichero sin commit».
    if (route === 'merge') await writeFile(retryFile, RETRY.base);
  }
  process.exit(0);
}
if (cmd === 'stop') {
  try { execFileSync(process.execPath, [join(repoRoot, 'src', 'main.ts'), 'stop'], { env: env(await portOf()), stdio: 'inherit' }); } catch { /* not running */ }
  try {
    const pids = JSON.parse(await readFile(join(root, 'standins.json'), 'utf8')) as number[];
    for (const p of pids) try { process.kill(p); } catch { /* gone */ }
  } catch { /* none */ }
  process.exit(0);
}
if (cmd !== 'build') throw new Error(`unknown command ${cmd}`);

// ---------- the world on disk ----------

const port = Number(arg('--port') ?? 18791);
const now = Date.now();
const iso = (at: number) => new Date(at).toISOString();
// The git that builds the repos runs as the demo too (buildEnv, below), never with your environment or config.
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=demo@example.com', '-c', 'user.name=Demo', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', env: buildEnv });
const commitAt = (cwd: string, msg: string, at: number) => execFileSync('git', ['-c', 'user.email=demo@example.com', '-c', 'user.name=Demo', '-c', 'commit.gpgsign=false', 'commit', '-q', '-am', msg, '--allow-empty'], { cwd, env: { ...buildEnv, GIT_AUTHOR_DATE: iso(at), GIT_COMMITTER_DATE: iso(at) } });
async function put(dir: string, files: Record<string, string>) {
  for (const [p, text] of Object.entries(files)) { await mkdir(dirname(join(dir, p)), { recursive: true }); await writeFile(join(dir, p), text); }
}
const slug = (p: string) => p.replace(/[^A-Za-z0-9]/g, '-');

const FILES: Record<string, Record<string, string>> = {
  tienda: {
    'package.json': `{\n  "name": "${folder('tienda')}",\n  "private": true,\n  "scripts": {\n    "dev": "next dev",\n    "test": "vitest",\n    "migrate": "prisma migrate dev"\n  }\n}\n`,
    'README.md': tr('# tienda\n\nTienda en línea inventada para la demo de Battuta.\n', '# shop\n\nA made-up online shop for the Battuta demo.\n'),
    'prisma/schema.prisma': 'model Order {\n  id        String   @id @default(cuid())\n  status    String\n  total     Decimal\n  createdAt DateTime @default(now())\n}\n',
    'src/cart/coupon.ts': 'export function applyCoupon(total: number, coupon: Coupon) {\n  const off = total * coupon.percent / 100;\n  return Math.max(0, total - off);\n}\n',
    'src/home/AutumnBanner.tsx': `export function AutumnBanner() {\n  return <Banner until="2026-11-30">${tr('15 % en abrigos', '15% off coats')}</Banner>;\n}\n`,
    'src/checkout/Address.tsx': 'export function Address({ value, onChange }: Props) {\n  return <AddressFields value={value} onChange={onChange} />;\n}\n',
    'src/checkout/Steps.tsx': 'export function Steps({ step }: Props) {\n  return <Redirect to="/checkout" />;\n}\n',
    'src/search/filters.ts': 'export const textFilter = (q: string) => (p: Product) => p.name.includes(q);\n',
  },
  'app-reservas': {
    'package.json': `{\n  "name": "${folder('app-reservas')}",\n  "private": true,\n  "scripts": {\n    "e2e": "playwright test"\n  }\n}\n`,
    'e2e/calendar.spec.ts': `test("drags a booking to another day", async ({ page }) => {\n  await page.goto("/calendar");\n  await dragBooking(page, "${tr('lun', 'Mon')} 10:00", "${tr('mar', 'Tue')} 10:00");\n});\n`,
    'src/calendar/WeekView.tsx': 'export function WeekView({ bookings }: Props) {\n  return <Grid items={bookings} />;\n}\n',
    'src/notifications/push.ts': 'export async function notifyBookingChange(booking: Booking) {\n  // TODO: decide how to send to phones\n}\n',
  },
  'api-pagos': {
    'package.json': `{\n  "name": "${folder('api-pagos')}",\n  "private": true\n}\n`,
    'src/orders/model.ts': 'export interface Order {\n  id: string;\n  total: number;\n  createdAt: Date;\n}\n',
    'src/webhooks/queue.ts': 'export const webhooks = [];\n',
    // Files of other languages, coloured by legacy-modes in Ficheros.
    'Dockerfile': 'FROM node:24-alpine\nWORKDIR /app\nCOPY package.json ./\nRUN npm ci --omit=dev\nCOPY dist ./dist\nENV PORT=8080\nEXPOSE 8080\nCMD ["node", "dist/server.js"]\n',
    '.github/workflows/ci.yml': 'name: ci\non:\n  push:\n    branches: [main]\n  pull_request:\n\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 24\n      - run: npm ci\n      - run: npm test # webhooks and orders\n',
    'tools/healthcheck/main.go': 'package main\n\nimport (\n\t"fmt"\n\t"net/http"\n\t"os"\n\t"time"\n)\n\n// Exits with 1 when the API does not answer within two seconds.\nfunc main() {\n\tclient := http.Client{Timeout: 2 * time.Second}\n\tres, err := client.Get("http://127.0.0.1:8080/health")\n\tif err != nil || res.StatusCode != http.StatusOK {\n\t\tfmt.Fprintln(os.Stderr, "unhealthy")\n\t\tos.Exit(1)\n\t}\n\tfmt.Println("ok")\n}\n',
    // What a build and a run leave, which its .gitignore ignores: grey in the tree.
    'dist/server.js': 'require("./orders");\n',
    'api-debug.log': '[12:01] webhook retry 3/5\n',
  },
  blog: {
    'package.json': '{\n  "name": "blog",\n  "private": true\n}\n',
    [tr('posts/2026-10-octubre.md', 'posts/2026-10-october.md')]: tr('# Octubre\n\nLas novedades del mes.\n', '# October\n\nWhat is new this month.\n'),
    [tr('scripts/limpiar-imagenes.ts', 'scripts/clean-images.ts')]: 'const unused = images.filter((img) => !posts.some((p) => p.uses(img)));\nfor (const img of unused) await remove(img);\n',
  },
  personal: {
    [tr('docs/notas.md', 'docs/notes.md')]: tr('# Notas\n\nIdeas sueltas.\n', '# Notes\n\nLoose ideas.\n'),
    [tr('scripts/copia-seguridad.sh', 'scripts/backup.sh')]: tr('#!/bin/sh\nrsync -a "$HOME/Documentos/" /Volumes/Copia/Documentos/\n', '#!/bin/sh\nrsync -a "$HOME/Documents/" /Volumes/Backup/Documents/\n'),
  },
};
const QUIET: [string, number][] = [['landing-otono', 21], ['scripts', 32], ['experimentos', 62], ['charla-meetup', 95]];

// A demo already running in this folder is stopped first.
try {
  execFileSync(process.execPath, [join(repoRoot, 'src', 'main.ts'), 'stop'], { env: env(port), stdio: 'ignore' });
  const pids = JSON.parse(await readFile(join(root, 'standins.json'), 'utf8')) as number[];
  for (const p of pids) try { process.kill(p); } catch { /* gone */ }
} catch { /* nothing there */ }
for (let i = 0; i < 60; i++) {
  const busy = await fetch(`http://127.0.0.1:${port}/api/whoami?nonce=0123456789abcdef`).then(() => true, () => false);
  if (!busy) break;
  await new Promise((r) => setTimeout(r, 250));
}
await mkdir(root, { recursive: true });
await rm(work, { recursive: true, force: true });
await rm(claude, { recursive: true, force: true });
await rm(home, { recursive: true, force: true });
// The made-up home folder first (scripts/demo-env.ts): the repos are built as the demo.
const fresh = process.argv.includes('--fresh');
const userHome = join(root, 'user');
await rm(userHome, { recursive: true, force: true });
await writeDemoHome(userHome, { fresh });
const buildEnv = demoServerEnv(process.env, { userHome, fakeBin: null, fresh });
const dir: Record<string, string> = {};
for (const [name, files] of Object.entries(FILES)) {
  const d = join(work, folder(name));
  dir[name] = d;
  await mkdir(d, { recursive: true });
  git(d, 'init', '-q', '-b', 'main');
  await put(d, files);
  await writeFile(join(d, '.gitignore'), `node_modules\n.claude/worktrees\n${name === 'api-pagos' ? 'dist/\n*.log\n' : ''}`);
  git(d, 'add', '-A');
  commitAt(d, 'First version', now - 30 * DAY);
}
for (const [name] of QUIET) { const d = join(work, folder(name)); dir[name] = d; await mkdir(d, { recursive: true }); git(d, 'init', '-q', '-b', 'main'); await writeFile(join(d, 'README.md'), `# ${folder(name)}\n`); git(d, 'add', '-A'); commitAt(d, 'First version', now - 100 * DAY); }

// informes: a folder without git, where a script turns the reports into PDFs.
dir.informes = join(work, folder('informes'));
// The paths of informes the sessions and the history use, in the language of the world.
const SEPT_MD = tr('informes/ventas-septiembre.md', 'reports/september-sales.md');
const SEPT_PDF = tr('out/ventas-septiembre.pdf', 'out/september-sales.pdf');
const OCT_MD = tr('informes/ventas-octubre.md', 'reports/october-sales.md');
const OCT_PDF = tr('out/ventas-octubre.pdf', 'out/october-sales.pdf');
const OCT_PNG = tr('out/ventas-octubre-grafica.png', 'out/october-sales-chart.png');
const Q3_PDF = tr('out/trimestre-3.pdf', 'out/q3-report.pdf');
const Q3_PNG = tr('out/trimestre-3-grafica.png', 'out/q3-chart.png');
const DOCS = tr('documentos', 'documents');
const SEPT_TEXT = tr('# Ventas de septiembre\n\nVentas: 41 200 €. Pedidos: 1 180.\n', '# September sales\n\nSales: €41,200. Orders: 1,180.\n');
await put(dir.informes, {
  [SEPT_MD]: SEPT_TEXT,
  'scripts/report_to_pdf.py': 'import sys\n# Turns a markdown report into a PDF and a chart next to it, under out/.\n',
});
await mkdir(join(dir.informes, 'out'), { recursive: true });
await writeFile(join(dir.informes, SEPT_PDF), tr(makePdf('Ventas de septiembre', ['Ventas: 41 200 €', 'Pedidos: 1 180'], [52, 61, 58, 70]), makePdf('September sales', ['Sales: €41,200', 'Orders: 1,180'], [52, 61, 58, 70])));
// Office documents, a book and an RTF, read by Battuta's own readers, built in code.
const documents = demoDocuments(makeChartPng([48, 56, 52, 64]), lang);
await mkdir(join(dir.informes, DOCS), { recursive: true });
for (const [p, data] of Object.entries(documents)) await writeFile(join(dir.informes, p), data);
// Historial: earlier versions of two documents of informes, kept over the last days by
// sessions and by «tú», written straight to Battuta's area (the same code the server uses).
{
  let at = now;
  const hist = new History({ home: join(home, 'history'), forbidden: [], env: buildEnv, now: () => at });
  const keep = async (rel: string, data: string | Buffer, when: number, by: Who, why: 'turn' | 'save') => {
    await writeFile(join(dir.informes!, rel), data);
    at = when;
    await hist.snapshot(dir.informes!, [rel], by, why);
  };
  const ventas = SEPT_MD;
  await keep(ventas, tr('# Ventas de septiembre\n\nBorrador: faltan las devoluciones.\n\nVentas: 39 800 €. Pedidos: 1 120.\n', '# September sales\n\nDraft: returns still missing.\n\nSales: €39,800. Orders: 1,120.\n'), now - 6 * DAY - 3 * HOUR, { kind: 'session', id: randomUUID(), name: tr('informe-septiembre', 'september-report') }, 'turn');
  await keep(ventas, tr('# Ventas de septiembre\n\nVentas: 41 200 €. Pedidos: 1 150.\n', '# September sales\n\nSales: €41,200. Orders: 1,150.\n'), now - 3 * DAY + 2 * HOUR, { kind: 'user' }, 'save');
  await keep(ventas, SEPT_TEXT, now - DAY - 4 * HOUR, { kind: 'session', id: randomUUID(), name: tr('revisar-cifras', 'check-figures') }, 'turn');
  const acta = tr('documentos/acta-reunion.docx', 'documents/meeting-minutes.docx');
  await keep(acta, tr(
    makeDocx([{ h: 1, text: 'Acta de la reunión de octubre (borrador)' }, { p: ['Asisten Ana y Luis.'] }, { h: 2, text: 'Acuerdos' }, { number: 'Adelantar la campaña de abrigos.' }]),
    makeDocx([{ h: 1, text: 'October meeting minutes (draft)' }, { p: ['Present: Ana and Luis.'] }, { h: 2, text: 'Decisions' }, { number: 'Bring the coat campaign forward.' }]),
  ), now - 2 * DAY - 5 * HOUR, { kind: 'user' }, 'save');
  await keep(acta, documents[acta]!, now - 5 * HOUR, { kind: 'session', id: randomUUID(), name: tr('acta-octubre', 'october-minutes') }, 'turn');
}
for (const f of [SEPT_MD, ...Object.keys(documents), 'scripts/report_to_pdf.py', SEPT_PDF])await utimes(join(dir.informes, f), new Date(now - 30 * DAY), new Date(now - 30 * DAY));

// main of tienda: a few commits, then what fix-carrito and buscador-productos are changing.
// A chart in the repo, changed below, for «Cambios» in pictures.
const CHART = tr('docs/img/conversion-semanal.png', 'docs/img/weekly-conversion.png');
await mkdir(join(dir.tienda!, 'docs', 'img'), { recursive: true });
await writeFile(join(dir.tienda!, CHART), makeChartPng([38, 45, 52, 47]));
git(dir.tienda!, 'add', CHART);
commitAt(dir.tienda!, 'Release 2.4.0', now - 4 * DAY);
commitAt(dir.tienda!, 'Bump payment SDK', now - DAY);
commitAt(dir.tienda!, 'Fix coupon rounding', now - 3 * HOUR);

/** A worktree as Claude Code makes them: .claude/worktrees/<name>, branch worktree-<name>. */
async function worktree(project: string, name: string, commits: [string, Record<string, string>, number][], dirty: Record<string, string> = {}): Promise<string> {
  const repo = dir[project]!;
  const path = join(repo, '.claude', 'worktrees', name);
  if (process.argv.includes('--calm')) return path;
  git(repo, 'worktree', 'add', '-q', '-b', `worktree-${name}`, path);
  for (const [msg, files, at] of commits) { await put(path, files); git(path, 'add', '-A'); commitAt(path, msg, at); }
  await put(path, dirty);
  return path;
}
const wtCheckout = await worktree('tienda', tr('checkout-nuevo', 'new-checkout'), [
  ['Extract address form', { 'src/checkout/AddressForm.tsx': 'export function AddressForm() {\n  return null;\n}\n' }, now - 2 * HOUR],
  ['One-page checkout skeleton', { 'src/checkout/Steps.tsx': '// Old three-step checkout: redirects to the one-page flow\nexport function Steps() {\n  return <Redirect to="/checkout" />;\n}\n' }, now - HOUR],
  ['Add order draft column', tr<Record<string, string>>(
    { 'docs/checkout-una-pagina.md': '# Checkout en una página\n\nEl checkout pasa de tres pasos a una sola página. La dirección y el envío van juntos; el pago, debajo; el resumen, fijo a la derecha.\n\n## Qué cambia\n\n- El pedido se guarda en borrador al cambiar de campo.\n- Los errores salen al lado del campo, no al final.\n- El cupón se aplica sin recargar.\n\n## Pendiente\n\nProbar con tarjetas que piden verificación y medir la conversión una semana.\n' },
    { 'docs/one-page-checkout.md': '# One-page checkout\n\nCheckout goes from three steps to a single page. Address and shipping sit together; payment below; the summary stays on the right.\n\n## What changes\n\n- The order is saved as a draft whenever a field changes.\n- Errors show next to the field, not at the end.\n- The coupon applies without reloading.\n\n## To do\n\nTest with cards that ask for verification and measure conversion for a week.\n' },
  ), now - 20 * MIN],
], {
  'prisma/schema.prisma': 'model Order {\n  id        String      @id @default(cuid())\n  status    OrderStatus @default(DRAFT)\n  total     Decimal\n  draft     Json?\n  draftAt   DateTime?\n  createdAt DateTime    @default(now())\n  @@index([status, draftAt])\n}\n',
  'src/checkout/OnePage.tsx': 'export function OnePage() {\n  const order = useOrderDraft();\n  return (\n    <form onChange={order.save}>\n      <AddressAndShipping />\n      <Payment />\n      <Summary sticky />\n    </form>\n  );\n}\n',
});
// --calm: nothing waits for the user (the mockup's «Nada te espera»); two sessions still work.
const calm = process.argv.includes('--calm');
const wtCupones = calm ? join(dir.tienda!, '.claude', 'worktrees', tr('cupones', 'coupons')) : await worktree('tienda', tr('cupones', 'coupons'), [], {
  'src/cart/coupon.ts': 'export function applyCoupon(total: number, coupon: Coupon) {\n  const off = Math.round(total * coupon.percent) / 100;\n  return Math.max(0, total - off);\n}\n',
  'src/cart/coupon.test.ts': 'test("rounds the discount to cents", () => {\n  expect(applyCoupon(19.99, { percent: 15 })).toBe(16.99);\n});\n',
});
if (!calm) {
  const wtMapa = await worktree('app-reservas', tr('mapa', 'map'), [
    ['Map view skeleton', { 'src/map/MapView.tsx': 'export function MapView() {\n  return null;\n}\n' }, now - 10 * DAY],
    ['Pins for each venue', { 'src/map/pins.ts': 'export const pins = [];\n' }, now - 9.5 * DAY],
    ['Map view in the menu', { 'src/map/menu.ts': 'export const menu = ["map"];\n' }, now - 9 * DAY],
  ]);
  // A stash from its branch: the parked card says so, as information only.
  await put(wtMapa, { 'src/map/pins.ts': 'export const pins = [{ lat: 40.4, lng: -3.7 }];\n' });
  git(wtMapa, 'stash', 'push', '-q', '-m', tr('pins de prueba', 'test pins'));
  // Made by hand before Battuta kept its list, with no Battuta session: «dudoso», with
  // its trash button and in Te toca (not counted), never swept.
  await worktree('tienda', tr('prueba-envios', 'shipping-test'), [], { 'src/shipping/rates.ts': 'export const rates = { peninsula: 4.95 };\n' });
}
const wtImporter = await worktree('api-pagos', tr('importador-csv', 'csv-importer'), []);
const wtWebhooks = await worktree('api-pagos', 'refactor-webhooks', [
  ['Webhook queue', { 'src/webhooks/queue.ts': 'export const webhookQueue = new Queue("webhooks");\n' }, now - 3 * HOUR],
  ['Retry with backoff', { 'src/webhooks/queue.ts': 'export const webhookQueue = new Queue("webhooks", {\n  retry: { attempts: 5, backoff: "exponential" }\n});\n', [RETRY_PATH]: RETRY.base }, now - 2 * HOUR],
  ['Move handlers to the queue', { 'src/webhooks/handlers.ts': 'export const handlers = {};\n' }, now - 90 * MIN],
  ['Tests for the retries', { 'src/webhooks/queue.test.ts': 'test("retries five times", () => {});\n' }, now - 40 * MIN],
]);
// Work in progress in main (fix-carrito and buscador-productos) and in app-reservas (the IDE session).
await writeFile(join(dir.tienda!, CHART), makeChartPng([38, 45, 52, 71]));
await put(dir.tienda!, { 'src/cart/coupon.ts': 'export function applyCoupon(total: number, coupon: Coupon) {\n  const off = Math.round(total * coupon.percent) / 100;\n  return Math.max(0, total - off);\n}\n', 'src/search/filters.ts': 'export const textFilter = (q: string) => (p: Product) => p.name.includes(q);\nexport const priceFilter = (min: number, max: number) => (p: Product) =>\n  p.price >= min && p.price <= max;\n' });
await put(dir['app-reservas']!, { 'src/calendar/WeekView.tsx': 'export function WeekView({ bookings }: Props) {\n  return <Grid compact draggable items={bookings} />;\n}\n' });
await put(dir.personal!, tr<Record<string, string>>(
  { 'docs/resumen-2026-11-01.md': '# Resumen del correo · 1 nov\n\n12 correos desde ayer a las 19:00. Dos piden algo.\n\n## Importante\n\n- El banco pide confirmar un cambio de domicilio antes del viernes.\n- La comunidad convoca la junta el martes 10 a las 19:00.\n\n## El resto\n\nOcho boletines y dos avisos de envío. Nada que hacer.\n' },
  { 'docs/digest-2026-11-01.md': '# Email digest · Nov 1\n\n12 emails since 7 pm yesterday. Two ask for something.\n\n## Important\n\n- The bank asks to confirm a change of address before Friday.\n- The building\'s residents meet on Tuesday the 10th at 7 pm.\n\n## The rest\n\nEight newsletters and two shipping notices. Nothing to do.\n' },
));

// ---------- Claude Code's transcripts ----------

type Turn = ['user' | 'claude' | 'tool', string, unknown?, string?];
/** Writes a conversation as Claude Code does; a final tool call without a result is «waiting». */
/** The last line of each conversation written, so `append` goes on from it as Claude Code does. */
const tails = new Map<string, string>();
async function transcript(o: { id?: string; cwd: string; turns: Turn[]; at: number; entrypoint?: string; title?: string; mtime?: number; model?: string; append?: boolean }): Promise<string> {
  const id = o.id ?? randomUUID();
  const projectDir = join(claude, 'projects', slug(o.cwd));
  await mkdir(projectDir, { recursive: true });
  let parent: string | null = o.append ? tails.get(id) ?? null : null;
  const lines: unknown[] = [];
  const step = Math.max(1000, Math.floor((Date.now() - o.at) / Math.max(o.turns.length, 1) / 4));
  o.turns.forEach(([who, text, input, result], i) => {
    const uuid = randomUUID();
    const t = iso(o.at + i * Math.min(step, 40_000));
    const base = { uuid, parentUuid: parent, isSidechain: false, cwd: o.cwd, sessionId: id, timestamp: t, entrypoint: o.entrypoint ?? 'claude-vscode' };
    if (who === 'user') lines.push({ ...base, type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: text } });
    else if (who === 'claude') lines.push({ ...base, type: 'assistant', message: { id: `msg_${uuid}`, role: 'assistant', model: o.model ?? 'claude-opus-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 9000, output_tokens: 1200, cache_read_input_tokens: 4000, cache_creation_input_tokens: 500 } } });
    else {
      const tid = `toolu_${uuid.slice(0, 12)}`;
      lines.push({ ...base, type: 'assistant', message: { id: `msg_${uuid}`, role: 'assistant', model: o.model ?? 'claude-opus-5-5', content: [{ type: 'tool_use', id: tid, name: text, input }] } });
      if (result !== undefined) {
        const u2 = randomUUID();
        lines.push({ ...base, uuid: u2, parentUuid: uuid, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: result }] } });
        parent = u2;
        return;
      }
    }
    parent = uuid;
  });
  if (o.title) lines.push({ type: 'ai-title', aiTitle: o.title, sessionId: id });
  if (parent) tails.set(id, parent);
  const file = join(projectDir, `${id}.jsonl`);
  await (o.append ? appendFile : writeFile)(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const m = new Date(o.mtime ?? o.at + o.turns.length * 30_000);
  await utimes(file, m, m);
  return id;
}

// Outside conversations (the IDE, the terminal) across the projects, older and recent.
// The app-reservas one ran with its project's model (`.claude/settings.json`).
const OUTSIDE: [string, string, string, number, string, string?][] = tr<[string, string, string, number, string, string?][]>([
  ['tienda', 'Revisa por qué falla el test del checkout', 'El test esperaba el IVA sin redondear; lo he corregido.', 2, 'cli'],
  ['tienda', 'Sube las fotos de producto al CDN', 'Hecho; las URLs nuevas están en products.json.', 5, 'claude-vscode'],
  ['app-reservas', 'Migra las reservas a la tabla nueva', 'Migración escrita y probada en local.', 1.5, 'claude-vscode', 'claude-haiku-5-5'],
  ['api-pagos', 'Sube la versión del SDK de pagos', 'Subida y con los tests en verde.', 6, 'cli'],
  ['blog', 'Corrige los enlaces rotos del post de septiembre', 'Tres enlaces arreglados.', 4, 'claude-vscode'],
], [
  ['tienda', 'Find out why the checkout test fails', 'The test expected the tax unrounded; fixed.', 2, 'cli'],
  ['tienda', 'Upload the product photos to the CDN', 'Done; the new URLs are in products.json.', 5, 'claude-vscode'],
  ['app-reservas', 'Move the bookings to the new table', 'Migration written and tested locally.', 1.5, 'claude-vscode', 'claude-haiku-5-5'],
  ['api-pagos', 'Bump the payments SDK', 'Bumped, with the tests green.', 6, 'cli'],
  ['blog', 'Fix the broken links in the September post', 'Three links fixed.', 4, 'claude-vscode'],
]);
const outsideIds: string[] = [];
for (const [p, ask, answer, ago, ep, model] of OUTSIDE) outsideIds.push(await transcript({ cwd: dir[p]!, at: now - ago * DAY, entrypoint: ep, title: ask.slice(0, 40), turns: [['user', ask], ['claude', answer]], ...(model ? { model } : {}) }));
for (const [name, ago] of QUIET) await transcript({ cwd: dir[name]!, at: now - ago * DAY, entrypoint: 'cli', turns: [['user', tr('Pon el README al día', 'Bring the README up to date')], ['claude', tr('Hecho.', 'Done.')]] });
// «Automáticas» of personal: runs of a script that calls Claude every few hours (entrypoint sdk-cli).
for (let i = 0; i < 128; i++) {
  const at = now - (i < 32 ? i * 0.9 : 31 + (i - 32) * 0.4) * DAY;
  await transcript({ cwd: dir.personal!, at, entrypoint: 'sdk-cli', turns: [['user', tr('Clasifica los correos nuevos por remitente', 'Sort the new emails by sender')], ['claude', tr(`${3 + (i % 9)} correos clasificados.`, `${3 + (i % 9)} emails sorted.`)]] });
}

// The outside session alive in the IDE, waiting for a permission there (spec 5).
const ideId = await transcript({
  cwd: dir['app-reservas']!, at: now - 25 * MIN, mtime: now - 4 * MIN, entrypoint: 'claude-vscode', title: tr('rediseño-calendario', 'calendar-redesign'),
  turns: [
    ['user', tr('Rediseña la vista semanal del calendario: más compacta y con arrastrar.', 'Redesign the calendar week view: more compact, with drag and drop.')],
    ['tool', 'Read', { file_path: join(dir['app-reservas']!, 'src/calendar/WeekView.tsx') }, tr('3 líneas', '3 lines')],
    ['tool', 'Edit', { file_path: join(dir['app-reservas']!, 'src/calendar/WeekView.tsx'), old_string: '<Grid items={bookings} />', new_string: '<Grid compact draggable items={bookings} />' }, 'ok'],
    ['claude', tr('He cambiado la cuadrícula y el arrastre. Ahora quiero pasar las pruebas de punta a punta.', 'I changed the grid and the dragging. Now I want to run the end-to-end tests.')],
    ['tool', 'Bash', { command: 'npm run e2e', description: tr('Quiere ejecutar las pruebas de punta a punta.', 'Wants to run the end-to-end tests.') }],
  ],
});

// Battuta's own sessions that are not live: the orphan, the closed and archived ones, the stopped one.
const records: unknown[] = [];
const queues: Record<string, unknown[]> = {};
function record(o: { id: string; project: string; cwd?: string; worktree?: string; name: string; status: 'open' | 'closed' | 'archived'; at: number; closedAt?: number; cost?: number; origin?: string; parentId?: string; lastTurnAt?: number }) {
  records.push({
    id: o.id, projectPath: dir[o.project], cwd: o.cwd ?? dir[o.project], ...(o.worktree ? { worktree: o.worktree } : {}), name: o.name, nameSource: 'user', permissionMode: 'default',
    status: o.status, origin: o.origin ?? 'battuta', ...(o.parentId ? { parentId: o.parentId } : {}), totalCostUsd: o.cost ?? 1.2, createdAt: o.at, updatedAt: o.closedAt ?? o.at + HOUR,
    ...(o.closedAt ? { closedAt: o.closedAt } : {}), ...(o.status === 'archived' ? { archivedAt: o.closedAt ?? o.at, statusBeforeArchive: 'closed' } : {}),
    ...(o.lastTurnAt ? { lastTurnAt: o.lastTurnAt } : {}),
  });
}
const orphanId = await transcript({ cwd: dir.tienda!, at: now - 50 * MIN, mtime: now - MIN, entrypoint: 'sdk-ts', turns: [
  ['user', tr('Añade los filtros por precio al buscador.', 'Add price filters to the product search.')],
  ['tool', 'Edit', { file_path: join(dir.tienda!, 'src/search/filters.ts'), old_string: '', new_string: 'export const priceFilter = (min: number, max: number) => (p: Product) =>\n  p.price >= min && p.price <= max;' }, 'ok'],
  ['claude', tr('Añado los filtros y lanzo las pruebas.', 'Adding the filters and running the tests.')],
  ['tool', 'Bash', { command: 'npm test -- search' }],
] });
record({ id: orphanId, project: 'tienda', name: tr('buscador-productos', 'product-search'), status: 'open', at: now - 50 * MIN, cost: 0.62 });

const thursday = now - 4 * DAY;
const BANNER_WT = tr('banner-otono', 'autumn-banner');
const bannerWt = join(dir.tienda!, '.claude', 'worktrees', BANNER_WT);
const bannerId = await transcript({ cwd: bannerWt, at: thursday - HOUR, entrypoint: 'sdk-ts', turns: [
  ['user', tr('Pon el banner de otoño en la portada, con el 15 % en abrigos.', 'Put the autumn banner on the home page, with 15% off coats.')],
  ['tool', 'Write', { file_path: join(bannerWt, 'src/home/AutumnBanner.tsx'), content: `export function AutumnBanner() {\n  return <Banner until="2026-11-30">${tr('15 % en abrigos', '15% off coats')}</Banner>;\n}\n` }, 'ok'],
  ['claude', tr('Hecho y juntado con main. El banner sale hasta el 30 de noviembre.', 'Done and merged into main. The banner runs until November 30.')],
] });
record({ id: bannerId, project: 'tienda', cwd: bannerWt, worktree: BANNER_WT, name: tr('banner-otoño', 'autumn-banner'), status: 'closed', at: thursday - HOUR, closedAt: thursday, cost: 0.84 });
const cuponesId = await transcript({ cwd: wtCupones, at: now - 5 * DAY, entrypoint: 'sdk-ts', turns: [
  ['user', tr('Primera versión de los cupones por categoría.', 'First version of coupons by category.')],
  ['tool', 'Edit', { file_path: join(wtCupones, 'src/cart/coupon.ts'), old_string: 'const off = total * coupon.percent / 100;', new_string: 'const off = Math.round(total * coupon.percent) / 100;' }, 'ok'],
  ['claude', tr('Lo dejo a medias: faltan las pruebas del redondeo. Quedan dos ficheros sin commit.', 'Leaving it half done: the rounding tests are missing. Two files are not committed.')],
] });
record({ id: cuponesId, project: 'tienda', cwd: wtCupones, worktree: tr('cupones', 'coupons'), name: tr('cupones-v1', 'coupons-v1'), status: 'closed', at: now - 5 * DAY, closedAt: now - 5 * DAY + 2 * HOUR, cost: 1.9 });
// The map's session closed nine days ago: its worktree is Battuta's, parked over a week.
if (!calm) {
  const wtMapaPath = join(dir['app-reservas']!, '.claude', 'worktrees', tr('mapa', 'map'));
  const mapaId = await transcript({ cwd: wtMapaPath, at: now - 10 * DAY, entrypoint: 'sdk-ts', turns: [
    ['user', tr('Añade una vista de mapa con los locales.', 'Add a map view with the venues.')],
    ['claude', tr('Hecha la vista y los pines; la dejo en su rama para revisarla.', 'View and pins done; I left it on its branch for review.')],
  ] });
  record({ id: mapaId, project: 'app-reservas', cwd: wtMapaPath, worktree: tr('mapa', 'map'), name: tr('vista-mapa', 'map-view'), status: 'closed', at: now - 10 * DAY, closedAt: now - 9 * DAY, cost: 1.1 });
}
const ARCH: Record<string, [string, number][]> = tr<Record<string, [string, number][]>>({
  tienda: [['precios-por-pais', 13], ['migrar-imagenes-cdn', 15], ['checkout-v1', 31], ['ajustes-envio', 39]],
  'app-reservas': [['login-con-enlace', 18], ['zona-horaria', 30]],
  'api-pagos': [['reintentos-cobro', 11], ['facturas-pdf', 24], ['tarifas-2026', 32]],
  blog: [['tema-oscuro', 21]],
  personal: [['ordenar-fotos', 14], ['presupuesto-casa', 28]],
}, {
  tienda: [['prices-by-country', 13], ['images-to-cdn', 15], ['checkout-v1', 31], ['shipping-settings', 39]],
  'app-reservas': [['magic-link-login', 18], ['time-zone', 30]],
  'api-pagos': [['charge-retries', 11], ['invoice-pdf', 24], ['rates-2026', 32]],
  blog: [['dark-theme', 21]],
  personal: [['sort-photos', 14], ['home-budget', 28]],
});
const archIds: Record<string, string[]> = {};
for (const [p, list] of Object.entries(ARCH)) for (const [name, ago] of list) {
  const at = now - ago * DAY;
  const id = await transcript({ cwd: dir[p]!, at, entrypoint: 'sdk-ts', turns: [['user', tr(`Trabajo de ${name}`, `Work on ${name}`)], ['claude', tr('Trabajo terminado y juntado con main.', 'Work done and merged into main.')]] });
  record({ id, project: p, name, status: 'archived', at, closedAt: at + 2 * HOUR, cost: 0.5 + (ago % 5) / 2 });
  (archIds[p] ??= []).push(id);
}
// Stopped mid-turn with «Parar el turno»: its message stays held until the user decides (spec 6).
const rssId = await transcript({ cwd: dir.blog!, at: now - 70 * MIN, mtime: now - 12 * MIN, entrypoint: 'sdk-ts', turns: [
  ['user', tr('Añade un RSS por cada etiqueta del blog.', 'Add an RSS feed for each blog tag.')],
  ['tool', 'Read', { file_path: join(dir.blog!, tr('posts/2026-10-octubre.md', 'posts/2026-10-october.md')) }, tr('3 líneas', '3 lines')],
  ['claude', tr('Empiezo por la lista de etiquetas de cada post.', 'Starting with the list of tags of each post.')],
] });
record({ id: rssId, project: 'blog', name: tr('rss-por-etiqueta', 'rss-per-tag'), status: 'open', at: now - 70 * MIN, cost: 0.33 });
queues[rssId] = [{ id: randomUUID(), text: tr('Y que el RSS general siga igual que ahora.', 'And keep the main RSS feed as it is.'), held: true, heldBy: 'stop', createdAt: now - 12 * MIN }];
// --many-queued: a pile of answers from sessions that answer to it waits in its queue, as in a coordinator.
if (process.argv.includes('--many-queued')) for (let i = 1; i <= 18; i++) {
  queues[rssId]!.push({ id: randomUUID(), text: tr(`Respuesta de la sesión ${i}: hecho lo que pediste; el PR está abierto y las pruebas pasan. Queda revisar el detalle de la etiqueta ${i}.`, `Answer from session ${i}: I did what you asked; the PR is open and the tests pass. The details of tag ${i} are left to review.`), held: true, heldBy: 'stop', createdAt: now - (12 - i / 2) * MIN });
}
// --many-answers: ten finished errands that will answer to coordina-precios (six idle, four
// closed), so its context panel shows the alive ones first and «10 terminadas».
const manyAnswers = process.argv.includes('--many-answers');
const finishedErrands: string[] = [];
if (manyAnswers) for (const [i, name] of tr(['margen-abrigos', 'margen-botas', 'margen-bolsos', 'margen-camisas', 'margen-faldas', 'margen-gorros', 'margen-guantes', 'margen-jerseis', 'margen-pantalones', 'margen-zapatillas'], ['margin-coats', 'margin-boots', 'margin-bags', 'margin-shirts', 'margin-skirts', 'margin-hats', 'margin-gloves', 'margin-sweaters', 'margin-trousers', 'margin-sneakers']).entries()) {
  const at = now - (90 - i * 5) * MIN;
  const id = await transcript({ cwd: dir.tienda!, at, entrypoint: 'sdk-ts', turns: [['user', tr(`Revisa el margen de ${name.slice(7)}.`, `Check the margin on ${name.slice(7)}.`)], ['claude', tr('Hecho: el margen está por encima del 20 %.', 'Done: the margin is above 20%.')]] });
  // Open for now: a closed session takes no coordinator, so the last four close once they answer to it.
  record({ id, project: 'tienda', name, status: 'open', at, cost: 0.2, lastTurnAt: at + 10 * MIN });
  finishedErrands.push(id);
}

// ---------- Actividad: a dense session, the one the lanes must survive ----------
// Like a real session measured once: one `pr-link` line per appearance, internal forks with
// no Agent call, skills drowned by hooks, messages and errors. Synthetic: no project content.
const activityId = randomUUID();
const actCwd = dir['api-pagos']!;
const actProject = join(claude, 'projects', slug(actCwd));
const actSubDir = join(actProject, activityId, 'subagents');
await mkdir(actSubDir, { recursive: true });
const actStart = now - 150 * MIN;
const actStamp = (min: number) => iso(actStart + min * MIN);
const actLines: unknown[] = [];
let actParent: string | null = null;
const act = (o: Record<string, unknown>, min: number) => {
  const uuid = randomUUID();
  actLines.push({ uuid, parentUuid: actParent, cwd: actCwd, sessionId: activityId, timestamp: actStamp(min), ...o });
  actParent = uuid;
  return uuid;
};
type ActStep = { min: number; make: () => void };
const actSteps: ActStep[] = [];
for (const [i, min] of [0, 4, 9, 14, 19, 25, 31, 37, 43, 49, 55, 61, 67, 73, 79, 85, 91, 97, 103, 109].entries()) {
  actSteps.push({ min, make: () => act({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: tr(`Tramo ${i + 1}: revisa el cambio y deja el resultado.`, `Part ${i + 1}: review the change and leave the result.`) } }, min) });
}
const actPromptId = randomUUID();
const actSkills = ['code-review', 'code-review', 'using-git-worktrees', 'code-review', 'code-review', 'code-review', 'code-review', 'code-review', 'code-review', 'code-review', 'code-review', 'code-review', 'code-review'];
for (const [i, name] of actSkills.entries()) {
  const min = 2 + i * 11;
  actSteps.push({ min, make: () => {
    const toolUseId = `toolu_act_skill_${i}`;
    act({ type: 'assistant', message: { id: `msg_act_skill_${i}`, role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: 'Skill', input: { skill: name, args: tr('el cambio', 'the change') } }], usage: { input_tokens: 8_200 + i * 90, output_tokens: 420, cache_read_input_tokens: 3_100, cache_creation_input_tokens: 210 } } }, min);
    // The forks carry this promptId: the page links them to the skill by time, not by a false «Agent».
    act({ type: 'user', ...(i === 0 ? { promptId: actPromptId } : {}), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: tr('hecho', 'done') }] } }, min + 0.2);
  } });
}
for (let i = 0; i < 23; i++) {
  const min = 1.5 + i * 6.3;
  actSteps.push({ min, make: () => {
    const toolUseId = `toolu_act_error_${i}`;
    const content = i % 3 === 0 ? tr('<tool_use_error>Blocked: sin permiso</tool_use_error>', '<tool_use_error>Blocked: no permission</tool_use_error>') : i % 3 === 1 ? 'Exit code 1' : tr('Fallo: 1 prueba en rojo.', 'Failed: 1 test red.');
    // A grep with `Exit code 1` is benign; an npm test that fails is a real failure.
    const command = i % 3 === 0 ? 'rm -rf build' : i % 3 === 1 ? 'grep -R TODO src' : 'npm test -- --runInBand';
    act({ type: 'assistant', message: { id: `msg_act_error_${i}`, role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command } }] } }, min);
    act({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: true }] } }, min + 0.3);
  } });
}
for (let i = 0; i < 116; i++) {
  const min = 0.5 + i * 1.28;
  actSteps.push({ min, make: () => act({ type: 'attachment', attachment: {
    type: 'hook_success', hookEvent: i % 10 === 0 ? 'PreToolUse' : 'PostToolUse', hookName: i % 5 === 0 ? 'permissions' : 'guard',
    command: 'hooks/guard.sh', durationMs: 3 + (i * 17) % 900, exitCode: 0, stdout: '', stderr: '', toolUseID: `toolu_act_hook_${i % 5}`,
  } }, min) });
}
// Battuta's own Stop callback and a plugin hook: hidden by default, shown with the switch.
for (let i = 0; i < 8; i++) {
  const min = 80 + i * 8;
  actSteps.push({ min, make: () => act({ type: 'system', subtype: 'stop_hook_summary', hookInfos: [
    { command: 'callback', durationMs: 5 }, { command: 'node ${CLAUDE_PLUGIN_ROOT}/dist/stop.js', durationMs: 85 },
  ], preventedContinuation: false, toolUseID: randomUUID() }, min) });
}
// A cancelled PreToolUse (not «slow»), a slow one, and a project hook that keeps its diamond.
for (let i = 0; i < 3; i++) {
  const min = 12 + i * 20;
  actSteps.push({ min, make: () => act({ type: 'attachment', attachment: { type: 'hook_cancelled', hookEvent: 'PreToolUse', hookName: 'guard', command: 'hooks/guard.sh', timedOut: false, toolUseID: randomUUID() } }, min) });
}
actSteps.push({ min: 40, make: () => act({ type: 'attachment', attachment: { type: 'hook_success', hookEvent: 'PreToolUse', hookName: 'guard', command: 'hooks/guard.sh', durationMs: 1500, exitCode: 0 } }, 40) });
for (const step of actSteps.sort((a, b) => a.min - b.min)) step.make();
// One line per appearance, as Claude Code writes it: the page must show one milestone per PR.
for (let i = 0; i < 36; i++) actLines.push({ type: 'pr-link', sessionId: activityId, timestamp: actStamp(i * 4), prNumber: 451, prUrl: 'https://example.test/pull/451' });
for (let i = 0; i < 50; i++) actLines.push({ type: 'pr-link', sessionId: activityId, timestamp: actStamp(20 + i * 2.6), prNumber: 457, prUrl: 'https://example.test/pull/457' });
const actFile = join(actProject, `${activityId}.jsonl`);
await writeFile(actFile, actLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
await utimes(actFile, new Date(now - 2 * MIN), new Date(now - 2 * MIN));
// Twelve internal forks: four painted a skill, eight only ran tools (no lane, counted in the panel).
for (let i = 1; i <= 12; i++) {
  const agentId = `a${String(i).padStart(2, '0')}`;
  const base = { isSidechain: true, agentId, cwd: actCwd, sessionId: activityId };
  const atMin = 2 + i * 11;
  const lines: unknown[] = [{ ...base, uuid: randomUUID(), parentUuid: null, promptId: actPromptId, type: 'user', timestamp: actStamp(atMin), message: { role: 'user', content: tr(`Revisa el tramo ${i}.`, `Review part ${i}.`) } }];
  for (let k = 0; k < 6; k++) lines.push({ ...base, uuid: randomUUID(), parentUuid: null, type: 'assistant', timestamp: actStamp(atMin + k * 0.4), message: { id: `msg_${agentId}_${k}`, role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${agentId}_${k}`, name: 'Bash', input: { command: 'git diff --stat' } }] } });
  if (i <= 4) lines.push({ ...base, uuid: randomUUID(), parentUuid: null, type: 'assistant', timestamp: actStamp(atMin + 2.6), message: { id: `msg_${agentId}_skill`, role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${agentId}_skill`, name: 'Skill', input: { skill: 'code-review' } }] } });
  await writeFile(join(actSubDir, `agent-${agentId}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await writeFile(join(actSubDir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: 'general-purpose', isBuiltIn: true, spawnDepth: 1, requestShape: 'foreground', requestNonInteractive: true, pickedEffortModel: 'claude-opus-5-5' }));
}
record({ id: activityId, project: 'api-pagos', name: tr('actividad-densa', 'dense-activity'), status: 'closed', at: actStart, closedAt: now - 2 * MIN, cost: 4.2 });

// ---------- Battuta's own files ----------

await mkdir(home, { recursive: true });
const theme = process.argv.includes('--dark') ? 'dark' : process.argv.includes('--light') ? 'light' : 'system';
// Módulos: --profile office starts from Oficina; --first-start shows the first-start question.
const profile = process.argv.includes('--profile') ? process.argv[process.argv.indexOf('--profile') + 1] : null;
const modules = process.argv.includes('--first-start') ? { profile: 'development', overrides: {}, pending: true } : profile ? { profile, overrides: {} } : undefined;
await writeFile(langFile, lang);
await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, port, language: lang, theme, ...(modules ? { modules } : {}) }));
await writeFile(join(home, 'ui.json'), JSON.stringify({ version: 1, sidebar: { collapsed: process.argv.includes('--collapsed'), width: 250 } }));
// --damaged-index: a start an hour ago found sessions.json cut short and set it aside.
const damagedCopy = join(home, `sessions.json.broken-${now - HOUR}`);
if (process.argv.includes('--damaged-index')) await writeFile(damagedCopy, '{"version":1,"sessions":[{"id":"');
await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: records, queues, ...(process.argv.includes('--damaged-index') ? { damaged: { copy: damagedCopy, at: now - HOUR } } : {}) }));
// --lost-trash: something in the trash with no entry, left by a stop between moving it and writing its entry.
if (process.argv.includes('--lost-trash')) await put(join(home, 'trash', 'files', `${now - 2 * DAY}-a1b2c3`), { [tr('presupuesto-2026.xlsx', 'budget-2026.xlsx')]: 'PK\u0003\u0004' });
const limit = process.argv.includes('--limit');
await writeFile(join(home, 'limits.json'), JSON.stringify({ version: 1, limits: [{ type: 'five_hour', status: limit ? 'rejected' : 'allowed', resetsAt: now + (limit ? 100 : 160) * MIN, utilization: limit ? 1 : 0.38, at: now }, { type: 'seven_day', status: 'allowed', resetsAt: now + 3 * DAY, utilization: 0.44, at: now }] }));
await writeFile(join(home, 'permissions.json'), JSON.stringify({ version: 1, rules: [
  { id: randomUUID(), projectPath: dir.tienda, rule: 'Bash(npm test)', createdAt: now - DAY },
  { id: randomUUID(), projectPath: dir['api-pagos'], rule: 'WebFetch(domain:docs.stripe.com)', createdAt: now - 4 * DAY },
] }));
// Usage over the last week, by project and by session (spec 6).
const usage: string[] = [];
const spread: [string, string, number][] = [[orphanId, 'tienda', 0.4], [cuponesId, 'tienda', 0.3], [bannerId, 'tienda', 0.2], [rssId, 'blog', 0.1]];
const perDay = [2.1, 3.0, 4.2, 2.6, 3.9, 2.4, 3.4];
// The counts of the columns, with a cache-heavy per-turn mix (1 200 / 2 400 / 13 800 / 600) and
// the reasoning inside the output, so a dominant cache read and the violet slice are both visible.
const split = (tokens: number) => {
  const inputTokens = Math.round((tokens * 1.2) / 18);
  const outputTokens = Math.round((tokens * 2.4) / 18);
  const cacheReadTokens = Math.round((tokens * 13.8) / 18);
  return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens: tokens - inputTokens - outputTokens - cacheReadTokens, reasoningTokens: Math.round(outputTokens * 0.4) };
};
perDay.forEach((m, i) => {
  const day = now - (6 - i) * DAY;
  for (const [sid, p, share] of spread) {
    const tokens = Math.round(m * share * 1e6);
    usage.push(JSON.stringify({ at: day - 2 * HOUR, sessionId: sid, projectPath: dir[p], model: 'claude-opus-5-5', costUsd: +(m * share * 3.1).toFixed(2), tokens, usage: split(tokens) }));
  }
  const archTokens = Math.round(m * 0.25e6);
  usage.push(JSON.stringify({ at: day - 3 * HOUR, sessionId: archIds['api-pagos']![i % 3]!, projectPath: dir['api-pagos'], model: 'claude-opus-5-5', costUsd: +(m * 0.9).toFixed(2), tokens: archTokens, usage: split(archTokens) }));
  const resTokens = Math.round(m * 0.2e6);
  usage.push(JSON.stringify({ at: day - 4 * HOUR, sessionId: archIds['app-reservas']![i % 2]!, projectPath: dir['app-reservas'], model: 'claude-sonnet-5-5', costUsd: +(m * 0.6).toFixed(2), tokens: resTokens, usage: split(resTokens) }));
});
await writeFile(join(home, 'usage.jsonl'), usage.join('\n') + '\n');
// Local routines: an AI one with its runs and a script one (spec 6). Nothing is due at start.
// The AI one runs in Auto, in a new worktree each time; one run shows its worktree.
const noRoutines = process.argv.includes('--no-routines');
// --long-chat: more answers than the chat shows at first, so «Ver mensajes anteriores» is there.
const longChat = process.argv.includes('--long-chat') ? Array.from({ length: 160 }, (_, i) => ({ text: tr(`Nota ${i + 1} para el post.`, `Note ${i + 1} for the post.`) })) : [];
const at7 = new Date(now); at7.setHours(7, 0, 0, 0);
const resumenId = randomUUID();
const askedRunId = randomUUID();
const copiaId = randomUUID();
// What each run said and left: a daily report with the date in its name, an export that
// failed half way, a backup that only says what it did. Their folders are ignored by git.
const pedidosId = randomUUID();
const facturasId = randomUUID();
// Recetas: a routine that launches the recipe «Revisar un contrato» each Monday; its form
// gained «Tipo de contrato» since, so this morning's run did not start and waits in Te toca.
const contratosId = randomUUID();
// Calendario: an hourly check that has run more than Battuta keeps (the last 50), so the
// calendar says how far back its history goes; two of its runs failed. It prints and ends well.
const webId = randomUUID();
const lastHour = new Date(now); lastHour.setMinutes(0, 0, 0);
const webRuns = Array.from({ length: 50 }, (_, i) => {
  const at = lastHour.getTime() - (49 - i) * HOUR;
  const bad = i === 18 || i === 19;
  return { id: randomUUID(), routineId: webId, at, status: bad ? 'failed' : 'ok', recovered: false, exitCode: bad ? 1 : 0, durationMs: 2_000, seen: true, said: bad ? tr('503 en la portada', '503 on the home page') : tr('200 OK en 180 ms', '200 OK in 180 ms') };
});
const ymd = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const at6 = new Date(now); at6.setHours(6, 0, 0, 0);
const day6 = now - at6.getTime() > HOUR ? at6.getTime() : at6.getTime() - DAY;
const [today, yesterday] = [ymd(day6), ymd(day6 - DAY)];
// What the shop's scripts leave, in the language of the world.
const ORDERS = (day: string) => tr(`informes/pedidos-${day}.md`, `reports/orders-${day}.md`);
const INVOICES = (day: string) => tr(`exportaciones/facturas-${day}.csv`, `exports/invoices-${day}.csv`);
const INVOICES_PART = tr('exportaciones/facturas-parcial.csv', 'exports/invoices-partial.csv');
const CSV_HEAD = tr('numero,fecha,total', 'number,date,total');
await appendFile(join(dir.tienda!, '.git', 'info', 'exclude'), tr('informes/\nexportaciones/\n', 'reports/\nexports/\n'));
await put(dir.tienda!, {
  [ORDERS(today)]: tr(`# Pedidos del ${today}\n\n37 pedidos nuevos (1 840 €), 2 devoluciones.\n\n| Hora | Pedidos |\n|---|---|\n| 0-6 h | 9 |\n| 18-24 h | 28 |\n`, `# Orders on ${today}\n\n37 new orders (€1,840), 2 returns.\n\n| Time | Orders |\n|---|---|\n| 0-6 h | 9 |\n| 18-24 h | 28 |\n`),
  [ORDERS(yesterday)]: tr(`# Pedidos del ${yesterday}\n\n31 pedidos nuevos (1 520 €), 1 devolución.\n`, `# Orders on ${yesterday}\n\n31 new orders (€1,520), 1 return.\n`),
  [INVOICES_PART]: `${CSV_HEAD}\nF-2026-0412,2026-11-03,84.20\nF-2026-0413,2026-11-03,19.90\n`,
  [INVOICES(yesterday)]: `${CSV_HEAD}\nF-2026-0398,2026-11-02,42.00\n`,
});
for (const [f, at] of [[ORDERS(today), day6 + 11_000], [ORDERS(yesterday), day6 - DAY + 10_000], [INVOICES_PART, day6 + 30 * MIN + 3_000], [INVOICES(yesterday), day6 - DAY + 30 * MIN + 5_000]] as const) await utimes(join(dir.tienda!, f), new Date(at), new Date(at));
// The recipe «Revisar un contrato» of the Library: its name, its fields and the folder it reads.
const REVIEW = { name: tr('revisar-contrato', 'review-contract'), client: tr('cliente', 'client'), type: tr('tipo', 'type'), folder: tr('contratos', 'contracts') };
const routines = {
  version: 1,
  routines: [
    { id: resumenId, name: tr('resumen-correo', 'email-digest'), projectPath: dir.personal, kind: 'ai', prompt: tr('Lee el correo de las últimas 12 h, separa lo importante y deja el resumen en docs/', 'Read the last 12 hours of email, pick out what matters and leave the digest in docs/'), schedule: '0 7 * * *', missed: 'once', notify: 'always', paused: false, model: 'claude/opus', effort: 'medium', permissionMode: 'auto', where: 'worktree', createdAt: now - 40 * DAY, lastCheck: now },
    { id: copiaId, name: tr('copia-seguridad', 'backup'), projectPath: dir.personal, kind: 'script', command: [process.execPath, '-e', tr('console.log("1204 ficheros copiados")', 'console.log("1204 files copied")')], schedule: '30 18 * * *', missed: 'skip', notify: 'problems', paused: false, createdAt: now - 60 * DAY, lastCheck: now },
    { id: pedidosId, name: tr('pedidos-del-dia', 'daily-orders'), projectPath: dir.tienda, kind: 'script', command: ['python3', tr('scripts/pedidos_del_dia.py', 'scripts/daily_orders.py')], schedule: '0 6 * * *', missed: 'once', notify: 'files', paused: false, createdAt: now - 20 * DAY, lastCheck: now },
    { id: facturasId, name: tr('exportar-facturas', 'export-invoices'), projectPath: dir.tienda, kind: 'script', command: ['python3', tr('scripts/exportar_facturas.py', 'scripts/export_invoices.py')], schedule: '30 6 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: now - 20 * DAY, lastCheck: now },
    { id: webId, name: tr('comprobar-web', 'check-site'), projectPath: dir.tienda, kind: 'script', command: [process.execPath, '-e', tr('console.log("200 OK en 180 ms")', 'console.log("200 OK in 180 ms")')], schedule: '0 * * * *', missed: 'skip', notify: 'problems', paused: false, createdAt: now - 10 * DAY, lastCheck: now },
    { id: contratosId, name: tr('contratos-del-lunes', 'monday-contracts'), projectPath: dir.informes, kind: 'ai', schedule: '0 9 * * 1', missed: 'once', notify: 'problems', paused: false, permissionMode: 'auto', recipe: { name: REVIEW.name, values: { [REVIEW.client]: 'Hostal Brisa' }, attachments: [REVIEW.folder], indications: tr('Fíjate sobre todo en la duración y la penalización.', 'Look above all at the term and the penalty.') }, createdAt: now - 14 * DAY, lastCheck: now },
  ],
  runs: [
    { id: askedRunId, routineId: resumenId, at: at7.getTime() - DAY, status: 'asked', recovered: false, durationMs: 14 * MIN, seen: true, worktree: join(dir.personal!, '.claude', 'worktrees', tr('resumen-correo-5e1f0a2b', 'email-digest-5e1f0a2b')) },
    // Yesterday's still waits for an answer: today's 7:00 was skipped, one row for the streak.
    ...(now > at7.getTime() ? [{ id: randomUUID(), routineId: resumenId, at: at7.getTime(), status: 'skipped', recovered: false, seen: true, skipped: 1, lastSkipAt: at7.getTime(), skippedFor: askedRunId }] : []),
    { id: randomUUID(), routineId: resumenId, at: at7.getTime() - 2 * DAY, status: 'ok', recovered: false, durationMs: MIN, seen: true, worktree: join(dir.personal!, '.claude', 'worktrees', tr('resumen-correo-c03d77e1', 'email-digest-c03d77e1')) },
    { id: randomUUID(), routineId: resumenId, at: at7.getTime() - 3 * DAY, status: 'failed', recovered: false, error: tr('Sin conexión', 'No connection'), seen: true },
    { id: randomUUID(), routineId: copiaId, at: now - DAY, status: 'ok', recovered: false, exitCode: 0, durationMs: 4 * MIN, seen: true, said: tr('1204 ficheros copiados', '1204 files copied') },
    { id: randomUUID(), routineId: copiaId, at: now - 2 * DAY, status: 'ok', recovered: false, exitCode: 0, durationMs: 4 * MIN, seen: true, said: tr('1198 ficheros copiados', '1198 files copied') },
    { id: randomUUID(), routineId: pedidosId, at: day6, status: 'ok', recovered: false, exitCode: 0, durationMs: 12_000, seen: false, said: tr(`37 pedidos nuevos (1 840 €), 2 devoluciones\nEscrito ${ORDERS(today)}`, `37 new orders (€1,840), 2 returns\nWrote ${ORDERS(today)}`), files: [{ path: ORDERS(today), at: day6 + 11_000 }] },
    // Set aside yesterday: in Te toca's «Para luego» until «Ya está».
    { id: randomUUID(), routineId: pedidosId, at: day6 - DAY, status: 'ok', recovered: false, exitCode: 0, durationMs: 11_000, seen: false, later: true, said: tr(`31 pedidos nuevos (1 520 €), 1 devolución\nEscrito ${ORDERS(yesterday)}`, `31 new orders (€1,520), 1 return\nWrote ${ORDERS(yesterday)}`), files: [{ path: ORDERS(yesterday), at: day6 - DAY + 10_000 }] },
    { id: randomUUID(), routineId: facturasId, at: day6 + 30 * MIN, status: 'failed', recovered: false, exitCode: 1, durationMs: 4_000, seen: false, said: tr('Exportadas 120 de 310 facturas\nSin conexión con el servidor de facturas', 'Exported 120 of 310 invoices\nNo connection to the invoice server'), files: [{ path: INVOICES_PART, at: day6 + 30 * MIN + 3_000 }] },
    { id: randomUUID(), routineId: contratosId, at: day6 + 10 * MIN, status: 'failed', recovered: false, error: 'recipe-missing', missing: [tr('Tipo de contrato', 'Contract type')], seen: false },
    { id: randomUUID(), routineId: contratosId, at: day6 - 7 * DAY, status: 'ok', recovered: false, durationMs: 3 * MIN, seen: true },
    // The Mac was asleep at 6:00 two days ago: it ran on waking, «recuperada» (spec 6).
    { id: randomUUID(), routineId: pedidosId, at: day6 - 2 * DAY + 2 * HOUR + 12 * MIN, status: 'ok', recovered: true, exitCode: 0, durationMs: 12_000, seen: true, said: tr('29 pedidos nuevos (1 310 €)', '29 new orders (€1,310)') },
    { id: randomUUID(), routineId: resumenId, at: at7.getTime() - 4 * DAY, status: 'ok', recovered: false, durationMs: MIN, seen: true },
    { id: randomUUID(), routineId: resumenId, at: at7.getTime() - 5 * DAY, status: 'ok', recovered: false, durationMs: MIN, seen: true },
    ...webRuns,
    { id: randomUUID(), routineId: facturasId, at: day6 - DAY + 30 * MIN, status: 'ok', recovered: false, exitCode: 0, durationMs: 6_000, seen: true, said: tr(`Exportadas 284 facturas\nEscrito ${INVOICES(yesterday)}`, `Exported 284 invoices\nWrote ${INVOICES(yesterday)}`), files: [{ path: INVOICES(yesterday), at: day6 - DAY + 30 * MIN + 5_000 }] },
  ],
  scheduled: [], proposals: [], broken: [],
};
await writeFile(join(home, 'routines.json'), JSON.stringify(noRoutines ? { ...routines, routines: [], runs: [] } : routines));
// Cloud routines as claude.ai listed them last time (spec 6 Nube), and the runs of informe-ventas
// as list_runs gave them (the cloud run's screen: #/routines/n-trig_demo_sales/runs/run_demo_sales_1).
// limpiar-imagenes has none read, so its screen offers «Cargar ejecuciones».
const next9 = new Date(now + DAY); next9.setHours(9, 0, 0, 0);
const at9 = (daysAgo: number) => { const d = new Date(now - daysAgo * DAY); d.setHours(9, 0, 0, 0); return d.getTime(); };
const salesRuns = [
  {
    id: 'run_demo_sales_1', title: tr('Informe de ventas de ayer', "Yesterday's sales report"), status: 'completed', at: at9(1) + 4 * MIN, url: 'https://claude.ai/code/session_demo_sales_1', durationMs: 4 * MIN + 12_000,
    summary: tr('Ventas de ayer: 1.284 pedidos, 4 % más que el martes pasado.\nLo más vendido: la mochila azul (96) y las botas de agua (71).\nHe dejado el informe en informes/ventas-ayer.md y lo he propuesto en una rama.', "Yesterday's sales: 1,284 orders, 4% more than last Tuesday.\nBest sellers: the blue backpack (96) and the rain boots (71).\nI left the report in reports/sales-yesterday.md and proposed it on a branch."),
    branch: tr('claude/informe-ventas', 'claude/sales-report'), link: `https://github.com/example/${folder('tienda')}/pull/12`,
  },
  { id: 'run_demo_sales_2', title: tr('Informe de ventas', 'Sales report'), status: 'failed', at: at9(2) + MIN, url: 'https://claude.ai/code/session_demo_sales_2', durationMs: 50_000, summary: tr('No pude leer la exportación de pedidos: la carpeta compartida no respondía. No escribí nada.', 'I could not read the orders export: the shared folder did not answer. I wrote nothing.'), branch: null, link: null },
  { id: 'run_demo_sales_3', title: tr('Informe de ventas', 'Sales report'), status: 'completed', at: at9(3) + 3 * MIN, url: null, durationMs: 3 * MIN, summary: null, branch: null, link: null },
];
await writeFile(join(home, 'cloud-routines.json'), JSON.stringify({ version: 1, at: now - 10 * MIN, routines: noRoutines ? [] : [
  { id: 'trig_demo_sales', name: tr('informe-ventas', 'sales-report'), schedule: '0 9 * * 1-5', runOnceAt: null, enabled: true, next: next9.getTime(), ended: null },
  { id: 'trig_demo_images', name: tr('limpiar-imagenes', 'clean-images'), schedule: '0 22 * * 0', runOnceAt: null, enabled: false, next: null, ended: null },
], runs: noRoutines ? {} : { trig_demo_sales: { at: now - 25 * MIN, runs: salesRuns } } }));

// ---------- what the live sessions do (the fake engine plays it) ----------

const P = (project: string, rel: string) => join(dir[project]!, rel);
const W = (wt: string, rel: string) => join(wt, rel);
const tool = (id: string, name: string, input: Record<string, unknown>, result?: string) => [
  { event: { type: 'assistant', messageId: `m_${id}`, parentToolUseId: null, blocks: [{ kind: 'tool_use', id, name, input }] } },
  ...(result !== undefined ? [{ event: { type: 'tool-result', toolUseId: id, text: result, isError: false } }] : []),
];
const task = (id: string, description: string, phase = 'started') => ({ event: { type: 'task', phase, taskId: id, description } });
const MSG = {
  checkout: tr('Pasa el checkout de tres pasos a una sola página. Guarda el pedido en borrador al cambiar de campo.', 'Turn the three-step checkout into a single page. Save the order as a draft whenever a field changes.'),
  e2e: tr('Escribe las pruebas de punta a punta del checkout en una página.', 'Write the end-to-end tests for the one-page checkout.'),
  fix: tr('El cupón redondea mal cuando el envío es gratis. Arréglalo.', 'The coupon rounds wrong when shipping is free. Fix it.'),
  push: tr('Añade avisos en el móvil cuando cambie una reserva.', 'Send a phone notification when a booking changes.'),
  csv: tr('Hay que importar los pedidos antiguos desde CSV; son unos 2 millones de filas.', 'We need to import the old orders from CSV; about 2 million rows.'),
  webhooks: tr('Pasa los webhooks a la cola de trabajos y reintenta con espera creciente.', 'Move the webhooks to the job queue and retry with growing waits.'),
  post: tr('Escribe el post de noviembre con las novedades del mes.', "Write the November post with this month's news."),
  cart: tr('Cuando un carrito lleve 24 h abandonado, manda un email con un cupón del 10 %.', 'When a cart has been abandoned for 24 hours, send an email with a 10% coupon.'),
  proposal: tr('Cada lunes a las 9, resume las ventas de la semana y déjalo en docs/ventas.md.', "Every Monday at 9, sum up the week's sales and leave it in docs/sales.md."),
  skill: tr('Quiero una skill para escribir las actas de reunión siempre igual: asistentes, acuerdos y tareas con responsable.', 'I want a skill to write meeting minutes the same way every time: attendees, decisions and tasks with an owner.'),
  // Recetas: «Convertir en receta» after a session that went well.
  recipe: tr('Esto de conciliar las facturas del mes con el extracto del banco ha salido bien: hazlo receta para que lo lance Marta cada mes.', "Matching this month's invoices against the bank statement worked well: make it a recipe so Marta can run it every month."),
  // propose_session (spec 6).
  // send_to_session and the cap (spec 6): a coordinator that goes on alone up to the cap.
  capCoord: tr('Migra los pagos a la API nueva; tú coordinas y una sesión hace los tests.', 'Migrate the payments to the new API; you coordinate and another session writes the tests.'),
  capChild: tr('Escribe los tests de la migración de pagos.', 'Write the tests for the payments migration.'),
  capGo: tr('Reparte el trabajo de los tests con la sesión que te responde y sigue sin mí.', 'Split the test work with the session that answers to you and carry on without me.'),
  coordinate: tr('Coordina el cambio de reservas a varias zonas horarias: reparte el trabajo en sesiones que te respondan.', 'Coordinate moving bookings to multiple time zones: split the work into sessions that answer to you.'),
  idleCoord: tr('Coordina la revisión de precios de la tienda; una sesión mira los márgenes.', "Coordinate the shop's price review; one session looks at the margins."),
  liveChild: tr('Revisa los márgenes de la tienda y avísame de los que bajen del 20 %.', "Check the shop's margins and tell me about any below 20%."),
  background: tr('Deja las pruebas en vigilancia mientras sigo con el formulario.', 'Keep the tests in watch mode while I carry on with the form.'),
  mail: routines.routines[0]!.prompt!,
  report: tr('Pasa el informe de ventas de octubre a PDF, con su gráfica, como el de septiembre.', 'Turn the October sales report into a PDF with its chart, like the September one.'),
  tariffs: tr('Revisa que las tarifas de 2026 cuadran con el contrato.', 'Check that the 2026 rates match the contract.'),
  hours: tr('Ajusta los horarios de apertura del fin de semana.', 'Update the weekend opening hours.'),
  links: tr('Revisa los enlaces del blog cada mañana y avísame de los rotos.', 'Check the blog links every morning and tell me about broken ones.'),
  quarter: tr('Haz la gráfica de ventas del trimestre y el PDF para dirección, y enséñamelos.', "Make the quarter's sales chart and the PDF for management, and show them to me."),
  summary: tr('Resume en tres líneas qué cambió en la API de pagos este mes.', 'Sum up in three lines what changed in the payments API this month.'),
};
const REPLY = {
  links: tr('Hecho: dos enlaces rotos en el post de septiembre. Lo miro cada mañana a las 8.', 'Done: two broken links in the September post. I will check every morning at 8.'),
  tariffs: tr('Cuadran: las tres tarifas coinciden con el anexo del contrato.', "They match: the three rates agree with the contract's annex."),
  hours: tr('Hecho: los sábados abren a las 10 y los domingos cierran a las 14.', 'Done: Saturdays open at 10 and Sundays close at 2 pm.'),
};
const REPORT_PDF = tr(
  makePdf('Ventas de octubre', ['Ventas: 48 900 € (+19 % sobre septiembre)', 'Pedidos: 1 342 · ticket medio: 36,40 €', '', 'Lo mejor del mes: abrigos y botas, con el banner de otoño.', 'Lo flojo: devoluciones de talla en calzado (6 %).'], [52, 61, 58, 70, 78, 84]),
  makePdf('October sales', ['Sales: €48,900 (+19% on September)', 'Orders: 1,342 · average order: €36.40', '', 'Best of the month: coats and boots, with the autumn banner.', 'Weak spot: size returns on shoes (6%).'], [52, 61, 58, 70, 78, 84]),
);
const REPORT_PNG = makeChartPng([48, 56, 52, 64, 72, 81]);
const QUARTER_PDF = tr(
  makePdf('Ventas del tercer trimestre', ['Ventas: 138 400 € (+12 % sobre el segundo)', 'Pedidos: 3 910', '', 'Septiembre, el mejor mes: vuelta al cole y rebajas de fin de verano.'], [41, 44, 47]),
  makePdf('Third-quarter sales', ['Sales: €138,400 (+12% on the second)', 'Orders: 3,910', '', 'September, the best month: back to school and end-of-summer sales.'], [41, 44, 47]),
);
const QUARTER_PNG = makeChartPng([41, 44, 47, 52, 49, 58]);
const CAP_CHILD = tr('tests-migracion', 'migration-tests');
const CAP_PARTS = tr(['los cobros', 'las devoluciones', 'los reintentos', 'las facturas', 'los webhooks', 'los límites'], ['charges', 'refunds', 'retries', 'invoices', 'webhooks', 'limits']);
const CAP_TEXT = (x: string) => tr(`Escribe los tests de ${x} contra la API nueva.`, `Write the tests for ${x} against the new API.`);
const CAP_DONE = (x: string) => tr(`Tests de ${x} escritos y en verde.`, `Tests for ${x} written and green.`);
const CAP_READY = tr('Listo para escribir los tests de la migración en cuanto me pases las partes.', 'Ready to write the migration tests as soon as you hand me the parts.');
const DIGEST = tr(`docs/resumen-${ymd(now)}.md`, `docs/digest-${ymd(now)}.md`);
const script = {
// api-pagos chooses its own model in its settings: a session there without a choice runs with it.
folderModels: { [dir['api-pagos']!]: 'claude-haiku-5-5' },
turns: {
  [MSG.tariffs]: [{ text: REPLY.tariffs }],
  // The cap's coordinator, its child and the six instructions: their own answers, in the world's language.
  [MSG.capCoord]: [{ text: tr('Preparo la migración a la API nueva; los tests van en otra sesión que me responde.', 'Getting the migration to the new API ready; the tests go in another session that answers to me.') }],
  [MSG.capChild]: [{ text: CAP_READY }],
  ...Object.fromEntries(CAP_PARTS.map((x) => [CAP_TEXT(x), [{ text: CAP_DONE(x) }]])),
  // Each answer of tests-migracion reaches migrar-pagos as Battuta words it (engine.childAnswered): its reply.
  // Its first answer comes before the rename, under the name a new session takes from its prompt.
  ...Object.fromEntries(([[MSG.capChild, CAP_READY], ...[CAP_READY, ...CAP_PARTS.map(CAP_DONE)].map((answer) => [CAP_CHILD, answer])] as [string, string][]).map(([name, answer]) => [
    makeT(lang)('engine.childAnswered', { name, text: answer }),
    [{ text: tr('Recibido. Sigo con la siguiente parte.', 'Got it. Moving on to the next part.') }],
  ])),
  // A provider that prices each answer (OpenRouter): tokens and money under each one.
  [MSG.summary]: [
    ...tool('s1', 'Bash', { command: 'git log --since=1.month --oneline -- src/api' }, '9 commits'),
    { text: tr('Miro los nueve commits del mes en src/api.', "Looking at the month's nine commits in src/api."), usage: { tokens: 7_310, costUsd: 0.0021 } },
    { text: tr('1. Los reembolsos parciales ya tienen su ruta.\n2. Los webhooks van por cola y reintentan.\n3. La clave de idempotencia es obligatoria en los cobros.', '1. Partial refunds now have their own route.\n2. Webhooks go through a queue and retry.\n3. The idempotency key is required on charges.'), usage: { tokens: 9_640, costUsd: 0.0042 } },
  ],
  [MSG.hours]: [{ text: REPLY.hours }],
  // «Llevar a la terminal»: an idle session with its own scheduled task, to take out.
  [MSG.links]: [
    ...tool('l1', 'Bash', { command: 'npx linkinator posts/' }, '2 broken links'),
    { event: { type: 'crons', crons: [{ id: 'links', schedule: '0 8 * * *', recurring: true, prompt: tr('revisar-enlaces', 'check-links') }] } },
    { text: REPLY.links },
  ],
  [MSG.checkout]: [
    ...tool('c1', 'Glob', { pattern: 'src/checkout/**/*', path: wtCheckout }, `${W(wtCheckout, 'src/checkout/Steps.tsx')}\n${W(wtCheckout, 'src/checkout/Address.tsx')}\n${W(wtCheckout, 'src/checkout/AddressForm.tsx')}`),
    ...tool('c2', 'Read', { file_path: W(wtCheckout, 'src/checkout/Steps.tsx') }, tr('212 líneas', '212 lines')),
    ...tool('c3', 'Read', { file_path: W(wtCheckout, 'src/checkout/Address.tsx') }, tr('140 líneas', '140 lines')),
    ...tool('c4', 'Grep', { pattern: 'applyCoupon', path: wtCheckout }, `Found 2 files\n${W(wtCheckout, 'src/cart/coupon.ts')}\n${W(wtCheckout, 'src/checkout/Steps.tsx')}`),
    ...tool('c5', 'Read', { file_path: W(wtCheckout, 'prisma/schema.prisma') }, tr('96 líneas', '96 lines')),
    task('t1', tr('Explore · rutas de pago', 'Explore · payment routes')),
    { text: tr('He leído el checkout actual. Lo paso a una sola página: el pedido se guarda en borrador con una columna nueva, y el formulario de pasos redirige al nuevo.', 'I read the current checkout. I am moving it to a single page: the order is saved as a draft in a new column, and the step form redirects to the new one.') },
    ...tool('c6', 'Edit', { file_path: W(wtCheckout, 'prisma/schema.prisma'), old_string: '  status    String', new_string: '  status    OrderStatus @default(DRAFT)\n  draft     Json?\n  draftAt   DateTime?\n  @@index([status, draftAt])' }, 'ok'),
    ...tool('c7', 'Write', { file_path: W(wtCheckout, 'src/checkout/OnePage.tsx'), content: 'export function OnePage() {\n  const order = useOrderDraft();\n  return (\n    <form onChange={order.save}>\n      <AddressAndShipping />\n      <Payment />\n      <Summary sticky />\n    </form>\n  );\n}\n' }, 'ok'),
    task('t2', 'npm test -- --watch'),
    { permission: { toolName: 'Bash', input: { command: 'npm run migrate -- --name order-draft', description: tr('Quiere aplicar la migración del pedido en borrador.', 'Wants to apply the order draft migration.') } } },
    ...tool('c8', 'Bash', { command: 'npm run migrate -- --name order-draft' }, 'Applied migration 20261101_order_draft'),
    { text: tr('Migración aplicada. Sigo con la página.', 'Migration applied. Carrying on with the page.') },
    { hold: true },
  ],
  [MSG.e2e]: [
    ...tool('e1', 'Write', { file_path: W(wtCheckout, 'e2e/checkout.spec.ts'), content: 'test("pays in one page", async ({ page }) => {\n  await page.goto("/checkout");\n});\n' }, 'ok'),
    { text: tr('Seis pruebas nuevas en e2e/checkout.spec.ts; pasan en local. Se lo he contado a checkout-nuevo.', 'Six new tests in e2e/checkout.spec.ts; they pass locally. I told new-checkout.') },
  ],
  // An idle coordinator with a live child, and an idle one with a background task.
  [MSG.idleCoord]: [
    { text: tr('Reparto la revisión: una sesión mira los márgenes y yo junto lo que encuentre.', 'Splitting the review: one session looks at the margins and I put together what it finds.') },
  ],
  [MSG.liveChild]: [
    ...tool('r1', 'Read', { file_path: P('tienda', 'src/catalog/prices.ts') }, tr('84 líneas', '84 lines')),
    { hold: true },
  ],
  [MSG.background]: [
    ...tool('v1', 'Bash', { command: 'npm test' }, 'Tests: 48 passed'),
    task('v2', 'npm test -- --watch'),
    { text: tr('Pruebas en verde. Las dejo en vigilancia y sigo con el formulario.', 'Tests green. I leave them in watch mode and carry on with the form.') },
  ],
  [MSG.fix]: [
    ...tool('f1', 'Grep', { pattern: 'applyCoupon', path: dir.tienda }, `Found 1 file\n${P('tienda', 'src/cart/coupon.ts')}`),
    // A path with its line opens in Ficheros at that line.
    { text: tr('Veo el fallo en `src/cart/coupon.ts:2`: el descuento se redondea antes de restar. Lo corrijo y añado una prueba.', 'The bug is in `src/cart/coupon.ts:2`: the discount is rounded before subtracting. Fixing it and adding a test.') },
    task('t1', tr('Explore · usos del cupón', 'Explore · coupon uses')),
    ...(noRoutines ? [] : [{ event: { type: 'crons', crons: [{ id: 'deps', schedule: '0 */2 * * *', recurring: true, prompt: tr('vigilar-dependencias', 'watch-dependencies') }] } }]),
    ...tool('f2', 'Edit', { file_path: P('tienda', 'src/cart/coupon.ts'), old_string: 'const off = total * coupon.percent / 100;', new_string: 'const off = Math.round(total * coupon.percent) / 100;' }),
    { hold: true },
  ],
  [MSG.push]: [
    ...tool('p1', 'Read', { file_path: P('app-reservas', 'src/notifications/push.ts') }, tr('3 líneas', '3 lines')),
    { text: tr('Tengo el modelo de reserva y sus eventos. Antes de seguir necesito saber cómo mandar los avisos.', 'I have the booking model and its events. Before going on I need to know how to send the notifications.') },
    { question: { questions: [tr(
      { question: '¿Cómo mandamos los avisos a los móviles?', header: 'Avisos', multiSelect: false, options: [
        { label: 'Directamente', description: 'Con las claves de Apple y Google, sin intermediarios' },
        { label: 'Con un servicio intermedio', description: 'Más fácil de mantener; tiene coste mensual' },
        { label: 'Solo por email de momento', description: 'Lo más rápido; sin avisos en el móvil' },
      ] },
      { question: 'How do we send notifications to phones?', header: 'Notifications', multiSelect: false, options: [
        { label: 'Directly', description: "With Apple's and Google's keys, no middleman" },
        { label: 'Through a push service', description: 'Easier to maintain; has a monthly cost' },
        { label: 'Email only for now', description: 'The quickest; no phone notifications' },
      ] },
    )] } },
    { text: tr('De acuerdo, sigo por ahí.', 'All right, going that way.') },
  ],
  [MSG.csv]: [
    ...tool('i1', 'Read', { file_path: W(wtImporter, 'src/orders/model.ts') }, tr('5 líneas', '5 lines')),
    { text: tr('He mirado el formato y el esquema de pedidos. Te propongo este plan antes de tocar nada.', 'I looked at the format and the orders schema. Here is a plan before I touch anything.') },
    { plan: tr('## Plan para importar los pedidos antiguos desde CSV\n\n1. Leer el CSV por partes, sin cargarlo entero\n2. Validar cada fila y apartar las que fallan\n3. Guardar en lotes de 500 y dejar un informe al final', '## Plan to import the old orders from CSV\n\n1. Read the CSV in chunks, never all at once\n2. Validate each row and set aside the ones that fail\n3. Save in batches of 500 and leave a report at the end') },
    { text: tr('Empiezo por el lector.', 'Starting with the reader.') },
  ],
  [MSG.webhooks]: [
    ...tool('w1', 'Edit', { file_path: W(wtWebhooks, 'src/webhooks/queue.ts'), old_string: 'export const webhooks = [];', new_string: 'export const webhookQueue = new Queue("webhooks", {\n  retry: { attempts: 5, backoff: "exponential" }\n});' }, 'ok'),
    ...tool('w2', 'Bash', { command: 'npm test' }, 'Tests: 48 passed'),
    // Each answer's own figures: Claude says its tokens; the price is the turn's.
    { text: tr('Terminó: 4 commits en su worktree, pruebas en verde. Falta probarlo en staging con tráfico real.', 'Finished: 4 commits in its worktree, tests green. It still needs a try on staging with real traffic.'), usage: { tokens: 18_420 } },
  ],
  [MSG.post]: [
    ...longChat,
    ...tool('b1', 'Bash', { command: 'git log --since=1.month --oneline' }, '12 commits'),
    // A flat-rate provider prices nothing per answer: Battuta drops the figure and shows tokens only.
    { text: tr('Recojo los cambios del mes y empiezo el borrador en posts/2026-11-noviembre.md.', "Gathering the month's changes and starting the draft in posts/2026-11-november.md."), usage: { tokens: 6_150, costUsd: 0.003 } },
    task('t1', 'npm run build'),
    task('t2', 'npm test -- --watch'),
    ...tool('b2', 'Write', { file_path: P('blog', tr('posts/2026-11-noviembre.md', 'posts/2026-11-november.md')), content: tr('# Noviembre\n\nEste mes llega el modo oscuro y el buscador nuevo.\n', '# November\n\nThis month brings dark mode and the new search.\n') }),
    { hold: true },
  ],
  [MSG.cart]: [{ delayMs: 86_400_000 }],
  // «Juntar»: asked by `shot … merge` while a draft of the file is open in Ficheros.
  [RETRY_MESSAGE[lang]]: [
    ...tool('j1', 'Edit', { file_path: W(wtWebhooks, RETRY_PATH), old_string: '// 4xx errors are never retried.', new_string: "// 4xx errors are the caller's: never retried." }, 'ok'),
    { files: { [RETRY_PATH]: Buffer.from(RETRY.theirs).toString('base64') } },
    { text: tr('Comentarios más claros en retry.ts y una función `jitter` para que los reintentos no lleguen todos a la vez.', 'Clearer comments in retry.ts and a `jitter` function so the retries do not all arrive at once.') },
  ],
  [MSG.proposal]: [
    { text: tr('Te propongo esta rutina. Corre en este equipo, con IA, y deja el resumen en docs/ventas.md.', 'Here is a routine. It runs on this computer, with AI, and leaves the summary in docs/sales.md.') },
    { propose: { name: tr('ventas-semanales', 'weekly-sales'), kind: 'ai', schedule: '0 9 * * 1', prompt: tr('Resume las ventas de la semana y déjalo en docs/ventas.md.', "Sum up the week's sales and leave it in docs/sales.md."), notify: 'always', effort: 'medium', where: 'worktree', why: tr('escribe en docs/: en un worktree no choca con quien trabaje en main, y con esfuerzo medio basta para un resumen', 'it writes in docs/: in a worktree it does not clash with work on main, and medium effort is enough for a summary') } },
    { text: tr('Cuando la aceptes, queda en Rutinas.', 'Once you accept it, you will find it under Routines.') },
  ],
  // Biblioteca: a session proposes a skill with propose_skill; the card waits for «Guardar».
  [MSG.skill]: [
    ...tr([
      { text: 'Te propongo esta skill para tus skills de Battuta. Llegará a todas tus sesiones como /battuta:actas-reunion.' },
      { proposeSkill: { name: 'actas-reunion', description: 'Escribe el acta de una reunión: asistentes, acuerdos y tareas con responsable y fecha. Úsala cuando pidan un acta o un resumen de reunión.', instructions: '# Acta de reunión\n\n1. Pide (o lee) las notas de la reunión.\n2. Escribe, en este orden:\n   - **Asistentes**\n   - **Acuerdos**, uno por línea\n   - **Tareas**: qué, quién y para cuándo\n3. Sin opiniones: solo lo que se dijo.\n4. Guárdala en `actas/AAAA-MM-DD.md` y enséñamela.' } },
      { text: 'Y, como pediste, un cambio en tu informe semanal: con la cifra arriba.' },
      { proposeSkill: { name: 'informe-semanal', description: 'Escribe el informe semanal del equipo en cinco líneas. Úsala cuando pidan el informe de la semana.', instructions: '# Informe semanal\n\nLa cifra de la semana, arriba.\nDespués, cuatro líneas: lo hecho, lo que falta, riesgos y ayuda que se pide.', why: 'la cifra primero, que es lo que se mira' } },
    ], [
      { text: 'Here is a skill for your Battuta skills. It will reach all your sessions as /battuta:meeting-minutes.' },
      { proposeSkill: { name: 'meeting-minutes', description: 'Writes the minutes of a meeting: attendees, decisions and tasks with an owner and a date. Use it when asked for minutes or a meeting summary.', instructions: '# Meeting minutes\n\n1. Ask for (or read) the meeting notes.\n2. Write, in this order:\n   - **Attendees**\n   - **Decisions**, one per line\n   - **Tasks**: what, who and by when\n3. No opinions: only what was said.\n4. Save it in `minutes/YYYY-MM-DD.md` and show it to me.' } },
      { text: 'And, as you asked, a change to your weekly report: the number on top.' },
      { proposeSkill: { name: 'weekly-report', description: "Writes the team's weekly report in five lines. Use it when asked for the week's report.", instructions: "# Weekly report\n\nThe week's number, on top.\nThen four lines: what got done, what is left, risks and help needed.", why: 'the number first, since that is what people look at' } },
    ]),
  ],
  // Recetas: a session proposes a recipe with propose_recipe, then a routine that launches one.
  [MSG.recipe]: [
    { text: tr('Hecho. La dejo como receta: cualquiera la lanza desde Recetas eligiendo el mes y el banco, y subiendo el extracto.', 'Done. I left it as a recipe: anyone launches it from Recipes by choosing the month and the bank and uploading the statement.') },
    { proposeRecipe: tr({
      name: 'conciliar-facturas', title: 'Conciliar las facturas del mes',
      description: 'Cruza las facturas del mes con el extracto del banco y lista lo que no cuadra. Se lanza desde Recetas.',
      instructions: '# Conciliar las facturas del mes\n\n1. Lee el extracto adjunto y las facturas de facturas/<mes>/.\n2. Empareja cada cobro con su factura por importe y fecha (±3 días).\n3. Lista lo que no cuadra: cobros sin factura y facturas sin cobro.\n4. Deja el resultado en conciliacion/<mes>.md y enséñamelo.',
      fields: [{ id: 'mes', title: 'Mes', options: ['Septiembre', 'Octubre', 'Noviembre'] }, { id: 'banco', title: 'Banco', description: 'El del extracto' }],
      needsFiles: true, why: 'lo que cambia cada vez es el mes, el banco y el extracto; el resto, igual',
    }, {
      name: 'reconcile-invoices', title: "Reconcile the month's invoices",
      description: "Matches the month's invoices against the bank statement and lists what does not add up. Launched from Recipes.",
      instructions: "# Reconcile the month's invoices\n\n1. Read the attached statement and the invoices in invoices/<month>/.\n2. Match each payment to its invoice by amount and date (±3 days).\n3. List what does not match: payments without an invoice and invoices without a payment.\n4. Leave the result in reconciliation/<month>.md and show it to me.",
      fields: [{ id: 'month', title: 'Month', options: ['September', 'October', 'November'] }, { id: 'bank', title: 'Bank', description: 'The one on the statement' }],
      needsFiles: true, why: 'what changes each time is the month, the bank and the statement; the rest stays the same',
    }) },
    { text: tr('Y, si quieres, que «Revisar un contrato» corra cada lunes con los contratos nuevos:', 'And, if you like, «Review a contract» can run every Monday with the new contracts:') },
    { propose: { name: tr('contratos-nuevos', 'new-contracts'), kind: 'ai', schedule: '0 9 * * 1', recipe: { name: REVIEW.name, values: { [REVIEW.client]: 'Hostal Brisa' }, attachments: [REVIEW.folder] } } },
  ],
  // propose_session (spec 6): a coordinator session proposes another one; the card waits for «Lanzar».
  [MSG.coordinate]: [
    { text: tr('Lo parto en dos. Yo sigo con el modelo de datos; las pruebas pueden ir en paralelo en otra sesión que me responda.', 'I am splitting it in two. I carry on with the data model; the tests can go in parallel in another session that answers to me.') },
    { proposeSession: { prompt: tr('Escribe las pruebas de las reservas con zona horaria: una reserva a las 23:30 en Madrid vista desde Nueva York, el cambio de hora de octubre y una reserva de varios días. Cuando pasen, dime cuáles has añadido.', 'Write the tests for bookings with time zones: a booking at 11:30 pm in Madrid seen from New York, the October clock change and a booking over several days. When they pass, tell me which ones you added.'), name: tr('pruebas-zonas-horarias', 'timezone-tests'), where: 'worktree', why: tr('pueden ir en paralelo: no tocan el modelo de datos', 'they can go in parallel: they do not touch the data model') } },
    { text: tr('Está esperando tu sí en la tarjeta. Cuando la lances, sus respuestas me llegarán aquí.', 'It is waiting for your approval on the card. Once you launch it, its replies will reach me here.') },
  ],
  // send_to_session and the cap (spec 6): six instructions in a row; with the answers they reach the cap.
  [MSG.capGo]: [
    { text: tr(`Le paso los tests por partes a ${CAP_CHILD}.`, `Handing the tests to ${CAP_CHILD} in parts.`) },
    ...CAP_PARTS.map((x) => ({ sendToSession: { to: CAP_CHILD, text: CAP_TEXT(x) } })),
    { text: tr('Le he pasado las seis partes. Sus respuestas me irán llegando.', 'I handed over all six parts. Its replies will arrive here.') },
  ],
  [MSG.report]: [
    ...tool('o1', 'Read', { file_path: P('informes', SEPT_MD) }, tr('3 líneas', '3 lines')),
    ...tool('o2', 'Write', { file_path: P('informes', OCT_MD), content: tr('# Ventas de octubre\n\nVentas: 48 900 € (+19 %). Pedidos: 1 342.\n', '# October sales\n\nSales: €48,900 (+19%). Orders: 1,342.\n') }, 'ok'),
    { event: { type: 'assistant', messageId: 'm_o3', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'o3', name: 'Bash', input: { command: `python3 scripts/report_to_pdf.py ${OCT_MD}`, description: tr('Genera el PDF y la gráfica', 'Makes the PDF and the chart') } }] } },
    { delayMs: 1500 },
    { files: { [P('informes', OCT_PDF)]: REPORT_PDF.toString('base64'), [P('informes', OCT_PNG)]: REPORT_PNG.toString('base64') } },
    { delayMs: 1500 },
    { event: { type: 'tool-result', toolUseId: 'o3', text: tr('Informe listo: 2 ficheros en out/', 'Report ready: 2 files in out/'), isError: false } },
    { text: tr('He generado el PDF de octubre y su gráfica en out/, con el mismo formato que el de septiembre.', 'I made the October PDF and its chart in out/, in the same format as September.') },
  ],
  // «Convertir en rutina» (spec 6): it reviews what was done, asks which routine, proposes the chosen one.
  [makeT(lang)('routine.convertPrompt')]: [
    { text: tr(`He repasado lo hecho: el informe de octubre en PDF, con su gráfica, a partir de ${OCT_MD}.`, `I went over what we did: the October report as a PDF, with its chart, from ${OCT_MD}.`) },
    { question: { questions: [tr(
      { question: '¿Qué rutina quieres de lo que hemos hecho?', header: 'Rutina', multiSelect: false, options: [
        { label: 'Informe mensual en PDF', description: 'El día 1 a las 8:00, el PDF y la gráfica del mes anterior (script, sin IA)' },
        { label: 'Resumen semanal de ventas', description: 'Cada lunes a las 9:00, unas líneas con lo más vendido (con IA)' },
        { label: 'Mandar el PDF por correo', description: 'Tras generarlo, a la lista de dirección (script; manda algo, no se prueba solo)' },
      ] },
      { question: 'Which routine do you want from what we did?', header: 'Routine', multiSelect: false, options: [
        { label: 'Monthly PDF report', description: "On the 1st at 8:00, last month's PDF and chart (script, no AI)" },
        { label: 'Weekly sales summary', description: 'Every Monday at 9:00, a few lines on the best sellers (with AI)' },
        { label: 'Email the PDF', description: 'After making it, to the management list (script; it sends email, so it is not test-run automatically)' },
      ] },
    )] } },
    ...tool('v1', 'Bash', { command: tr('python3 scripts/report_to_pdf.py --mes anterior', 'python3 scripts/report_to_pdf.py --month previous'), description: tr('Prueba el script una vez', 'Tries the script once') }, tr(`Informe listo: ${OCT_PDF} y ${OCT_PNG}`, `Report ready: ${OCT_PDF} and ${OCT_PNG}`)),
    { text: tr('Lo he probado una vez y genera los dos ficheros. Te la propongo:', 'I tried it once and it makes both files. Here it is:') },
    { propose: { name: tr('informe-mensual-pdf', 'monthly-pdf-report'), kind: 'script', schedule: '0 8 1 * *', command: tr(['python3', 'scripts/report_to_pdf.py', '--mes', 'anterior'], ['python3', 'scripts/report_to_pdf.py', '--month', 'previous']), tested: tr('genera out/ventas-<mes>.pdf y su gráfica (2 ficheros)', 'makes out/<month>-sales.pdf and its chart (2 files)') } },
    { text: tr('Está esperando tu sí en la tarjeta.', 'It is waiting for your approval on the card.') },
  ],
  // «Enseñar un fichero»: the session shows what it made, a picture and a PDF, as cards.
  [MSG.quarter]: [
    { files: { [P('informes', Q3_PNG)]: QUARTER_PNG.toString('base64'), [P('informes', Q3_PDF)]: QUARTER_PDF.toString('base64') } },
    ...tool('q1', 'Bash', { command: tr('python3 scripts/report_to_pdf.py --trimestre 3', 'python3 scripts/report_to_pdf.py --quarter 3'), description: tr('Genera la gráfica y el PDF', 'Makes the chart and the PDF') }, tr(`Informe listo: ${Q3_PDF} y ${Q3_PNG}`, `Report ready: ${Q3_PDF} and ${Q3_PNG}`)),
    { text: tr('Listo. Te dejo la gráfica y el PDF aquí:', 'Done. Here are the chart and the PDF:') },
    { show: { path: P('informes', Q3_PNG), caption: tr('Ventas por mes del tercer trimestre: septiembre, el mejor', 'Third-quarter sales by month: September was the best') } },
    { show: { path: Q3_PDF, caption: tr('Informe del trimestre para dirección, 1 página', 'Quarterly report for management, 1 page') } },
    { text: tr('Si quieres otro formato para dirección, dímelo.', 'If management needs another format, tell me.') },
  ],
  // Written in the run's own worktree (a relative path is the session's folder): it shows «dejó …».
  [MSG.mail]: [
    ...tool('r1', 'Write', { file_path: DIGEST, content: tr('# Resumen del correo\n\n12 correos desde ayer a las 19:00. Dos piden algo.\n', '# Email digest\n\n12 emails since 7 pm yesterday. Two ask for something.\n') }, 'ok'),
    { files: { [DIGEST]: Buffer.from(tr('# Resumen del correo\n\n12 correos desde ayer a las 19:00. Dos piden algo:\n\n- La gestoría pide las facturas de octubre.\n- El proveedor de envíos cambia de tarifa el 1 de diciembre.\n', '# Email digest\n\n12 emails since 7 pm yesterday. Two ask for something:\n\n- The accountant asks for the October invoices.\n- The shipping company changes its rates on December 1.\n')).toString('base64') } },
    { text: tr(`He dejado el resumen en ${DIGEST}: 12 correos, 2 importantes.`, `I left the digest in ${DIGEST}: 12 emails, 2 important.`) },
  ],
} };
await writeFile(join(root, 'fake-script.json'), JSON.stringify(script, null, 1));

// Biblioteca: «Tuya» with a few skills (a recipe, one turned off, one with the name of
// one in Claude Code), an agent; a project's .claude/skills; and the person's ~/.claude/skills.
const skillMd = (name: string, description: string, body: string, extra = '') => `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n${extra}---\n\n${body}\n`;
const own = join(home, 'library', 'user-local');
const writeSkill = async (base: string, name: string, text: string) => { await mkdir(join(base, name), { recursive: true }); await writeFile(join(base, name, 'SKILL.md'), text); };
if (lang === 'en') {
  await writeSkill(join(own, 'skills'), REVIEW.name, skillMd(REVIEW.name, 'Reviews a contract: parties, dates, amounts and clauses worth a look. Use it when asked to review a contract.', '# Review a contract\n\n1. Read the whole attached contract.\n2. Note the parties, purpose, term, amounts and penalties.\n3. Point out anything odd or missing, with its clause, keeping in mind the client and the contract type given after the command.\n4. End with three questions for the other party.', 'metadata:\n  battuta-kind: "recipe"\n  battuta-title: "Review a contract"\n  battuta-attachments: "required"\n'));
  // Its form: JSON Schema beside SKILL.md, all fields required.
  await writeFile(join(own, 'skills', REVIEW.name, 'inputs.schema.json'), JSON.stringify({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { client: { type: 'string', title: 'Client', description: 'Who the review is for' }, type: { type: 'string', title: 'Contract type', enum: ['Lease', 'Services', 'Sale'] } }, required: ['client', 'type'], additionalProperties: false }, null, 2) + '\n');
  // A recipe that asks for nothing: «Lanzar» in one click.
  await writeSkill(join(own, 'skills'), 'daily-summary', skillMd('daily-summary', 'Sums up what was done today in the project: changes, open items and what to look at tomorrow.', '# Daily summary\n\nThree short sections: done, open, tomorrow.', 'metadata:\n  battuta-kind: "recipe"\n  battuta-title: "Daily summary"\n'));
  await writeSkill(join(own, 'skills'), 'weekly-report', skillMd('weekly-report', "Writes the team's weekly report in five lines. Use it when asked for the week's report.", "# Weekly report\n\nFive lines: what got done, what is left, risks, help needed and the week's number."));
  await writeSkill(join(own, 'skills'), 'brand-voice', skillMd('brand-voice', 'How the brand writes: warm, short, no jargon. Use it when writing for customers.', '# Brand voice\n\n- Talk to people directly.\n- Short sentences.\n- No jargon.'));
  await writeSkill(join(own, 'skills'), 'pdf', skillMd('pdf', 'Reads and sums up PDF files. Use it when there is a PDF to understand.', '# PDF\n\nExtract the text with pdftotext and sum it up section by section.'));
  await mkdir(join(own, 'agents'), { recursive: true });
  await mkdir(join(own, 'hooks'), { recursive: true });
  await writeFile(join(own, 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews a change before calling it done.\n---\n\nReview the change and say what is wrong.\n');
  await writeFile(join(own, 'battuta.json'), JSON.stringify({ version: 1, disabled: ['skills/brand-voice'] }, null, 2) + '\n');
  await writeSkill(join(dir.tienda!, '.claude', 'skills'), 'deploy', skillMd('deploy', 'Deploys the shop to production with its checklist.', '# Deploy\n\n1. Tests green.\n2. `npm run deploy`.', 'disable-model-invocation: true\n'));
  await put(dir.informes!, { 'contracts/hostal-brisa.md': '# Lease agreement\n\nHostal Brisa, 3 years, €1,200 a month.\n', 'contracts/imprenta-sol.md': '# Services agreement\n\nImprenta Sol, 12 months.\n' });
  await writeSkill(join(dir.tienda!, '.claude', 'skills'), 'weekly-report', skillMd('weekly-report', "The shop's weekly report.", 'Sales, orders and returns.'));
  await writeSkill(join(claude, 'skills'), 'pdf', skillMd('pdf', 'My usual PDF skill.', 'Use pdftotext.'));
  await writeSkill(join(claude, 'skills'), 'clear-commits', skillMd('clear-commits', 'Writes clear, short commit messages.', 'A verb, what and why.'));
} else {
  await writeSkill(join(own, 'skills'), 'revisar-contrato', skillMd('revisar-contrato', 'Revisa un contrato: partes, fechas, importes y cláusulas que conviene mirar. Úsala cuando pidan revisar un contrato.', '# Revisar un contrato\n\n1. Lee el contrato adjunto entero.\n2. Apunta partes, objeto, duración, importes y penalizaciones.\n3. Señala lo raro o lo que falta, con la cláusula, pensando en el cliente y el tipo de contrato que vienen tras la orden.\n4. Acaba con tres preguntas para la otra parte.', 'metadata:\n  battuta-kind: "recipe"\n  battuta-title: "Revisar un contrato"\n  battuta-attachments: "required"\n'));
  // Its form: JSON Schema beside SKILL.md, all fields required.
  await writeFile(join(own, 'skills', 'revisar-contrato', 'inputs.schema.json'), JSON.stringify({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { cliente: { type: 'string', title: 'Cliente', description: 'Para quién se revisa' }, tipo: { type: 'string', title: 'Tipo de contrato', enum: ['Arrendamiento', 'Servicios', 'Compraventa'] } }, required: ['cliente', 'tipo'], additionalProperties: false }, null, 2) + '\n');
  // A recipe that asks for nothing: «Lanzar» in one click.
  await writeSkill(join(own, 'skills'), 'resumen-del-dia', skillMd('resumen-del-dia', 'Resume lo que se hizo hoy en el proyecto: cambios, pendientes y lo que conviene mirar mañana.', '# Resumen del día\n\nTres apartados cortos: hecho, pendiente, mañana.', 'metadata:\n  battuta-kind: "recipe"\n  battuta-title: "Resumen del día"\n'));
  await writeSkill(join(own, 'skills'), 'informe-semanal', skillMd('informe-semanal', 'Escribe el informe semanal del equipo en cinco líneas. Úsala cuando pidan el informe de la semana.', '# Informe semanal\n\nCinco líneas: lo hecho, lo que falta, riesgos, ayuda que se pide y la cifra de la semana.'));
  await writeSkill(join(own, 'skills'), 'tono-de-marca', skillMd('tono-de-marca', 'Cómo escribe la marca: cercano, corto, sin tecnicismos. Úsala al escribir textos para clientes.', '# Tono de marca\n\n- Tutea.\n- Frases cortas.\n- Nada de jerga.'));
  await writeSkill(join(own, 'skills'), 'pdf', skillMd('pdf', 'Lee y resume ficheros PDF. Úsala cuando haya un PDF que entender.', '# PDF\n\nExtrae el texto con pdftotext y resume por apartados.'));
  await mkdir(join(own, 'agents'), { recursive: true });
  await mkdir(join(own, 'hooks'), { recursive: true });
  await writeFile(join(own, 'agents', 'revisor.md'), '---\nname: revisor\ndescription: Revisa un cambio antes de darlo por bueno.\n---\n\nRevisa el cambio y di lo que falla.\n');
  await writeFile(join(own, 'battuta.json'), JSON.stringify({ version: 1, disabled: ['skills/tono-de-marca'] }, null, 2) + '\n');
  await writeSkill(join(dir.tienda!, '.claude', 'skills'), 'desplegar', skillMd('desplegar', 'Despliega la tienda en producción con su lista de comprobaciones.', '# Desplegar\n\n1. Pruebas en verde.\n2. `npm run deploy`.', 'disable-model-invocation: true\n'));
  await put(dir.informes!, { 'contratos/hostal-brisa.md': '# Contrato de arrendamiento\n\nHostal Brisa, 3 años, 1 200 € al mes.\n', 'contratos/imprenta-sol.md': '# Contrato de servicios\n\nImprenta Sol, 12 meses.\n' });
  await writeSkill(join(dir.tienda!, '.claude', 'skills'), 'informe-semanal', skillMd('informe-semanal', 'El informe semanal de la tienda.', 'Ventas, pedidos y devoluciones.'));
  await writeSkill(join(claude, 'skills'), 'pdf', skillMd('pdf', 'Mi skill de PDF de siempre.', 'Usa pdftotext.'));
  await writeSkill(join(claude, 'skills'), 'commit-claro', skillMd('commit-claro', 'Escribe mensajes de commit claros y cortos.', 'Un verbo, qué y por qué.'));
}

// Stand-in processes for the registry: the IDE session and the orphan look alive (spec 5).
const standin = () => { const c = spawn('sleep', ['86400'], { detached: true, stdio: 'ignore' }); c.unref(); return c.pid!; };
await mkdir(join(claude, 'sessions'), { recursive: true });
const idePid = standin();
const orphanPid = standin();
await writeFile(join(claude, 'sessions', `${idePid}.json`), JSON.stringify({ pid: idePid, sessionId: ideId, cwd: dir['app-reservas'], status: calm ? 'idle' : 'waiting', entrypoint: 'claude-vscode', kind: 'interactive', name: tr('rediseño-calendario', 'calendar-redesign'), startedAt: Date.now() }));
await writeFile(join(claude, 'sessions', `${orphanPid}.json`), JSON.stringify({ pid: orphanPid, sessionId: orphanId, cwd: dir.tienda, status: 'busy', entrypoint: 'sdk-ts', kind: 'sdk', name: null, startedAt: Date.now() }));
await writeFile(join(root, 'standins.json'), JSON.stringify([idePid, orphanPid]));

// ---------- start Battuta and play the live part through its API ----------

const log = join(root, 'battuta.log');
const out = openSync(log, 'a');
// The made-up home folder (made above) and none of your identity; without --fresh, the stand-in gh.
const fakeBin = join(root, 'fake-bin');
await rm(fakeBin, { recursive: true, force: true });
const baseEnv = demoServerEnv(env(port), { userHome, fakeBin: fresh ? null : await writeFakeGh(fakeBin, lang), fresh });
/** The same PATH, with each folder that holds a git swapped for links to the rest of it (--no-git). */
async function pathWithoutGit(path: string): Promise<string> {
  const mirrors = join(root, 'path-without-git');
  await rm(mirrors, { recursive: true, force: true });
  const dirs = path.split(delimiter).filter(Boolean);
  const out: string[] = [];
  for (const [i, d] of dirs.entries()) {
    if (!existsSync(join(d, 'git'))) { out.push(d); continue; }
    let names: string[];
    // A folder that cannot be read stays as it is, rather than stopping the build.
    try { names = await readdir(d); } catch { out.push(d); continue; }
    const m = join(mirrors, String(i));
    await mkdir(m, { recursive: true });
    for (const name of names) if (name !== 'git') await symlink(join(d, name), join(m, name));
    out.push(m);
  }
  return out.join(delimiter);
}
const serverEnv = process.argv.includes('--no-git') ? { ...baseEnv, PATH: await pathWithoutGit(baseEnv.PATH ?? '') } : baseEnv;
const server = spawn(process.execPath, [join(repoRoot, 'src', 'main.ts'), 'start', '--background'], { env: serverEnv, detached: true, stdio: ['ignore', out, out] });
server.unref();
let session = '';
for (let i = 0; i < 100 && !session; i++) {
  await new Promise((r) => setTimeout(r, 200));
  try { session = await signIn(port); } catch { /* not yet */ }
}
if (!session) throw new Error(`Battuta did not start: see ${log}`);
const api = client(port, session);
const settle = () => new Promise((r) => setTimeout(r, 400));
type Summary = { id: string; name: string; origin: string; state: string };
async function launch(cwd: string, text: string, name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const { id } = await api.post<{ id: string }>('/api/sessions', { cwd, text, permissionMode: 'default', model: 'claude/opus', ...extra });
  await settle();
  await api.post(`/api/sessions/${id}/rename`, { name });
  return id;
}
// Two providers, favourites, and «saltarse los permisos» allowed.
await api.post('/api/providers', { preset: 'ollama-cloud' });
await api.post('/api/providers', { preset: 'openrouter' });
await api.post('/api/defaults', { favorites: ['claude/opus', 'ollama-cloud/gpt-oss:120b'], allowBypass: true, effort: 'high' });
const ids: Record<string, string> = {};
if (calm) {
  ids.fix = await launch(dir.tienda!, MSG.fix, tr('fix-carrito', 'fix-cart'));
  ids.post = await launch(dir.blog!, MSG.post, tr('post-noviembre', 'november-post'), { model: 'ollama-cloud/gpt-oss:120b', effort: 'medium' });
  console.log(`Battuta (fake engine, calm) on http://127.0.0.1:${port}`);
  process.exit(0);
}
// Another tool's worktree, made after Battuta started (so known for sure), in its own
// pool outside the project: «de otra herramienta» on the project page, never in Te toca nor swept.
const pool = join(root, 'other-tool', 'worktree-pool');
await rm(pool, { recursive: true, force: true });
git(dir['app-reservas']!, 'worktree', 'add', '-q', '-b', 'spike-calendar', join(pool, 'spike-calendar'));
await put(join(pool, 'spike-calendar'), { 'src/calendar/spike.ts': 'export const spike = true;\n' });
ids.checkout = await launch(wtCheckout, MSG.checkout, tr('checkout-nuevo', 'new-checkout'));
ids.e2e = await launch(wtCheckout, MSG.e2e, tr('pruebas-e2e', 'e2e-tests'), { parentId: ids.checkout });
await settle();
await api.post(`/api/sessions/${ids.e2e}/seen`);
// An idle coordinator with a live child, and an idle one with a background task.
ids.idleCoord = await launch(dir.tienda!, MSG.idleCoord, tr('coordina-precios', 'price-review'));
await settle();
await api.post(`/api/sessions/${ids.idleCoord}/seen`);
ids.liveChild = await launch(dir.tienda!, MSG.liveChild, tr('revisa-margenes', 'check-margins'), { parentId: ids.idleCoord });
await settle();
if (manyAnswers) {
  // Two more alive (one asks, one with a background task) and the ten finished: 13 answer to it.
  await launch(dir.tienda!, MSG.push, tr('avisos-de-precio', 'price-alerts'), { parentId: ids.idleCoord });
  await launch(dir.tienda!, MSG.background, tr('vigila-precios', 'watch-prices'), { parentId: ids.idleCoord });
  for (const id of finishedErrands) await api.post(`/api/sessions/${id}/parent`, { parentId: ids.idleCoord });
  for (const id of finishedErrands.slice(0, 6)) await api.post(`/api/sessions/${id}/seen`);
  for (const id of finishedErrands.slice(6)) await api.post(`/api/sessions/${id}/close`);
  await settle();
}
ids.fix = await launch(dir.tienda!, MSG.fix, tr('fix-carrito', 'fix-cart'));
ids.background = await launch(dir.tienda!, MSG.background, tr('pruebas-en-vigilancia', 'tests-on-watch'));
await settle();
await api.post(`/api/sessions/${ids.background}/seen`);
ids.push = await launch(dir['app-reservas']!, MSG.push, tr('notificaciones-push', 'push-notifications'));
ids.csv = await launch(wtImporter, MSG.csv, tr('importador-csv', 'csv-importer'));
ids.webhooks = await launch(wtWebhooks, MSG.webhooks, 'refactor-webhooks');
ids.post = await launch(dir.blog!, MSG.post, tr('post-noviembre', 'november-post'), { model: 'ollama-cloud/gpt-oss:120b', effort: 'medium' });
ids.proposal = await launch(dir.personal!, MSG.proposal, tr('ventas-semanales', 'weekly-sales'));
ids.skill = await launch(dir.informes!, MSG.skill, tr('skill-actas', 'minutes-skill'));
ids.recipe = await launch(dir.informes!, MSG.recipe, tr('conciliar-facturas', 'reconcile-invoices'));
ids.coordinate = await launch(dir['app-reservas']!, MSG.coordinate, tr('reservas-multizona', 'multi-timezone-bookings'));
// The cap (spec 6): a coordinator in api-pagos and the session that answers to it, then it goes on alone.
ids.capCoord = await launch(dir['api-pagos']!, MSG.capCoord, tr('migrar-pagos', 'migrate-payments'));
ids.capChild = await launch(dir['api-pagos']!, MSG.capChild, CAP_CHILD, { parentId: ids.capCoord });
await settle();
await api.post(`/api/sessions/${ids.capCoord}/messages`, { text: MSG.capGo, mode: 'after' });
await settle();
await api.post(`/api/sessions/${ids.proposal}/seen`);
// Its run of yesterday still waits for an answer: «Lanzar otra» at the same time.
await api.post(`/api/routines/${resumenId}/run`, { force: true });
await settle();
ids.cart = await launch(dir.tienda!, MSG.cart, tr('avisar-carrito-abandonado', 'abandoned-cart-email'));
ids.report = await launch(dir.informes!, MSG.report, tr('informe-octubre', 'october-report'));
// «Convertir en rutina» on the report, once its turn ended: it waits at the question (spec 6).
for (let i = 0; i < 50 && (await api.get<{ summary: { state: string } }>(`/api/sessions/${ids.report}`)).summary.state !== 'idle'; i++) await settle();
await api.post('/api/routines/from-session', { sessionId: ids.report });
ids.quarter = await launch(dir.informes!, MSG.quarter, tr('grafica-trimestre', 'quarter-chart'));
for (let i = 0; i < 50 && (await api.get<{ summary: { state: string } }>(`/api/sessions/${ids.quarter}`)).summary.state !== 'idle'; i++) await settle();
await api.post(`/api/sessions/${ids.quarter}/seen`);
const tomorrow9 = new Date(now + DAY); tomorrow9.setHours(9, 0, 0, 0);
await api.post('/api/scheduled', { sessionId: ids.checkout, text: tr('Revisa si el CI pasó', 'Check whether CI passed'), at: tomorrow9.getTime() });
await settle();
const mailRun = (await api.get<Summary[]>('/api/sessions')).find((s) => s.origin === 'routine');
if (mailRun) ids.mail = mailRun.id;
ids.orphan = orphanId;
ids.stopped = rssId;
ids.closed = bannerId;
ids.parkedClosed = cuponesId;
ids.ide = ideId;
ids.ideStopped = outsideIds[2]!;
// No model chosen in Battuta: the folder's own one.
ids.tariffs = await launch(dir['api-pagos']!, MSG.tariffs, tr('revisar-tarifas', 'check-rates'), { model: undefined });
// «Abierta también fuera de Battuta» (spec 5): the IDE resumes a Battuta session and
// writes in it; Battuta reads the transcript while that lasts. Its process and the IDE's, as stand-ins.
ids.hours = await launch(dir['app-reservas']!, MSG.hours, tr('horarios-finde', 'weekend-hours'));
await settle();
const hoursTurns: Turn[] = [['user', MSG.hours], ['claude', REPLY.hours]];
await transcript({ id: ids.hours, cwd: dir['app-reservas']!, at: Date.now() - 2 * MIN, entrypoint: 'sdk-ts', turns: hoursTurns, mtime: Date.now() });
const hoursPids = [standin(), standin()];
for (const [i, pid] of hoursPids.entries()) await writeFile(join(claude, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: ids.hours, cwd: dir['app-reservas'], status: 'idle', entrypoint: i ? 'claude-vscode' : 'sdk-ts', kind: i ? 'interactive' : 'sdk', name: null, startedAt: Date.now() }));
await writeFile(join(root, 'standins.json'), JSON.stringify([idePid, orphanPid, ...hoursPids]));
// Battuta polls the registry every 2 s: once it has seen the IDE, the IDE writes.
await new Promise((r) => setTimeout(r, 4500));
await transcript({ id: ids.hours, cwd: dir['app-reservas']!, at: Date.now(), entrypoint: 'claude-vscode', mtime: Date.now(), append: true, turns: [['user', tr('Y los festivos, como el domingo.', 'And public holidays like Sunday.')], ['claude', tr('Hecho: los festivos siguen el horario del domingo.', "Done: public holidays follow Sunday's hours.")]] });
await new Promise((r) => setTimeout(r, 3000));
// «Llevar a la terminal»: idle, with a scheduled task and a scheduled message; its
// transcript as Claude Code writes it for an SDK session, so the outside view has it after.
ids.links = await launch(dir.blog!, MSG.links, tr('revisar-enlaces', 'check-links'));
for (let i = 0; i < 50 && (await api.get<{ summary: { state: string } }>(`/api/sessions/${ids.links}`)).summary.state !== 'idle'; i++) await settle();
await transcript({ id: ids.links, cwd: dir.blog!, at: Date.now() - 3 * MIN, entrypoint: 'sdk-ts', mtime: Date.now() - 2 * MIN, turns: [['user', MSG.links], ['tool', 'Bash', { command: 'npx linkinator posts/' }, '2 broken links'], ['claude', REPLY.links]] });
await api.post('/api/scheduled', { sessionId: ids.links, text: tr('Pasa los enlaces rotos a una lista en docs/', 'Put the broken links in a list in docs/'), at: tomorrow9.getTime() + HOUR });
ids.summary = await launch(dir['api-pagos']!, MSG.summary, tr('resumen-api', 'api-summary'), { model: 'openrouter/openai/gpt-oss-120b' });
for (const id of [ids.tariffs, ids.hours, ids.links, ids.summary]) await api.post(`/api/sessions/${id}/seen`);

// informes as a project too (its sessions write no transcript here): its Control de versiones has
// no git yet and offers «Iniciar git».
await api.post('/api/projects', { path: dir.informes });
const projects = await api.get<{ id: string; name: string }[]>('/api/projects');
// Ajustes › Papelera: the previous README of tienda, kept by «Reemplazar…» (its place is
// taken: «Restaurar como copia»), and a deleted note whose place is free («Restaurar»).
const panelOf = (name: string) => { const p = projects.find((x) => x.name === name); if (!p) throw new Error(`no project ${name}`); return `/api/panel/project/${p.id}`; };
const readme = await api.get<{ etag: string }>(`${panelOf(folder('tienda'))}/fs/file?path=README.md`);
const replaced = await fetch(`http://127.0.0.1:${port}${panelOf(folder('tienda'))}/fs/replace?path=README.md&etag=${encodeURIComponent(readme.etag)}`, {
  method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/octet-stream' },
  body: Buffer.from(tr('# tienda\n\nTienda en línea inventada para la demo de Battuta, con el checkout en una página.\n', '# shop\n\nA made-up online shop for the Battuta demo, with a one-page checkout.\n')),
});
if (!replaced.ok) throw new Error(`replace: ${replaced.status}`);
await api.post(`${panelOf('personal')}/fs/remove`, { path: tr('docs/notas.md', 'docs/notes.md') });

console.log(`Battuta (fake engine) on http://127.0.0.1:${port}, log in ${log}`);
console.log('sessions:', JSON.stringify(ids, null, 1));
console.log('projects:', JSON.stringify(Object.fromEntries(projects.map((p) => [p.name, p.id])), null, 1));
console.log(`screenshot: node scripts/demo.ts shot ${rootArg} your-turn out.png`);
