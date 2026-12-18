// Inside Battuta's container image, as its own user and with no network: OpenCode's
// program from a seed archive, taken out by Battuta's own reader and checked; its folders; a session
// that starts OpenCode and fails only for the network; free models closed without the administrator's
// variable; the shared cap with real processes. Run by scripts/container-opencode.ts; prints «ok …»
// or «FAIL …» per check and exits 1 when any fails.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extractOnlyMember } from '../src/system/single-member.ts';
import { OPENCODE_RELEASE } from '../src/system/opencode-release.ts';

const mode = process.argv[2] ?? 'full';
const seed = process.argv[3] ?? '/tmp/seed.tar.gz';
// The image's own folders, from its environment (Dockerfile): never written here.
const HOME = process.env.BATTUTA_HOME!;
const PROJECTS = process.env.BATTUTA_CLONE_DIR!;
const base = `http://127.0.0.1:${process.env.BATTUTA_PORT ?? '8790'}`;
let failed = 0;
const check = (ok: boolean, what: string, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(f: () => Promise<T | null>, ms: number): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) { const v = await f().catch(() => null); if (v) return v; if (Date.now() > end) return null; await sleep(500); }
}

const up = await until(async () => ((await fetch(`${base}/api/whoami`).catch(() => null))?.status ? true : null), 60_000);
check(!!up, 'Battuta answers');
const token = (await readFile(join(HOME, 'token'), 'utf8')).trim();
const { code } = await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': token, 'content-type': 'application/json' }, body: '{}' })).json() as { code: string };
const { session } = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json() as { session: string };
const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
const get = async (p: string) => (await fetch(`${base}${p}`, { headers: h })).json() as Promise<Record<string, unknown>>;
const post = (p: string, b: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: h, body: JSON.stringify(b) });

if (mode === 'noexec') {
  const p = await until(async () => { const v = await get('/api/assistants/opencode/program'); return v.noexec ? v : null; }, 20_000);
  check(!!p, 'a volume mounted «noexec» is said in Estado');
  process.exit(failed ? 1 : 0);
}

if (mode !== 'real') {
  // No network: nothing can leave.
  const out = await fetch('https://github.com', { signal: AbortSignal.timeout(5000) }).then(() => true, () => false);
  check(!out, 'no network out of the container');
}

// The seed: taken out by Battuta's own reader (no unzip or tar in the image), checked, put in place.
const asset = OPENCODE_RELEASE.assets[process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64']!;
const dir = join(HOME, 'assistants', 'opencode', OPENCODE_RELEASE.version);
await mkdir(dir, { recursive: true, mode: 0o700 });
const tmp = join(dir, '.bin-seed.part');
const extracted = await extractOnlyMember(seed, 'tar.gz', asset.member, { size: asset.binarySize, sha256: asset.binarySha256 }, tmp).then(() => true, (e: Error) => { console.log(e.message); return false; });
check(extracted, 'the real archive taken out and checked inside the image');
if (extracted) await rename(tmp, join(dir, asset.member));
// Prepared only with OpenCode on (stage 5): turning it on checks the program in place (202 while it does).
const on = await post('/api/settings/opencode', { on: true });
check(on.status === 200 || on.status === 202, 'OpenCode turned on in Ajustes (BATTUTA_OPENCODE=allow)', String(on.status));
const ready = await until(async () => { const v = await get('/api/assistants/opencode/program'); return v.state === 'ready' ? v : null; }, 60_000);
check(!!ready, 'Estado: OpenCode downloaded and checked', JSON.stringify(ready ?? await get('/api/assistants/opencode/program')));
const st = await stat(dir);
check(st.uid === process.getuid!() && (st.mode & 0o777) === 0o700, 'its program folder is Battuta\'s user\'s alone, 0700', (st.mode & 0o777).toString(8));
check(!readyHasPath(ready), 'Estado never shows its path');

if (mode === 'real') { await realRun(); process.exit(failed ? 1 : 0); }

// Free models: closed on a server without the administrator's variable.
check((await post('/api/settings/opencode', { freeModels: true })).status === 403, 'free models refused without BATTUTA_OPENCODE_FREE_MODELS=allow');

// OpenCode turned on by the person, allowed by BATTUTA_OPENCODE=allow: its program is already there.
check((await post('/api/settings/opencode', { on: true })).status === 200, 'OpenCode on, said again: at once, nothing to prepare');

// A session: OpenCode starts in the image, and the turn fails only for the network.
check((await post('/api/providers', { preset: 'openai' })).status === 201, 'OpenAI added, its key from BATTUTA_SECRET_PROVIDER_OPENAI');
const work = join(PROJECTS, 'opencode-image-test');
await mkdir(work, { recursive: true });
const created = await (await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default', assistant: 'opencode', model: 'openai/gpt-5' })).json() as { id?: string };
check(!!created.id, 'an OpenCode session created');
// Without network OpenCode keeps retrying the provider: the turn runs until it is stopped.
const running = await until(async () => {
  const v = await get(`/api/sessions/${created.id}`) as { summary: { state: string; model?: string } };
  return v.summary.state === 'running' && v.summary.model === 'openai/gpt-5' ? v : null;
}, 60_000);
const procs = await new Promise<string>((resolve) => { const ps = spawn('ps', ['-eo', 'user,pid,args'], { stdio: ['ignore', 'pipe', 'ignore'] }); let o = ''; ps.stdout.on('data', (d) => { o += d; }); ps.on('exit', () => resolve(o)); });
const oc = procs.split('\n').filter((l) => l.includes('assistants/opencode/') && l.includes(' acp'));
check(!!running && oc.length > 0 && oc.every((l) => l.trim().startsWith('node ')), 'OpenCode started in the image, as Battuta\'s user, with its model', oc.join(' | '));
// Its place in the server's shared register, granted, with its OpenCode's pid.
const placesDir = join(HOME, 'run', 'opencode-slots');
const places = async () => (await readdir(placesDir).catch(() => [] as string[])).filter((n) => n.endsWith('.json'));
const ocPid = Number(oc[0]?.trim().split(/\s+/)[1] ?? 0);
const place = await until(async () => {
  for (const n of await places()) {
    const e = JSON.parse(await readFile(join(placesDir, n), 'utf8')) as { agent?: { pid: number }; granted?: number };
    if (e.granted && e.agent?.pid === ocPid) return e;
  }
  return null;
}, 20_000);
check(!!place, 'its place in the shared register: granted, with its OpenCode', JSON.stringify(place));
await post(`/api/sessions/${created.id}/interrupt`, {});
const stopped = await until(async () => {
  const v = await get(`/api/sessions/${created.id}`) as { summary: { status: string }; items: { kind: string }[] };
  return v.items.some((i) => i.kind === 'turn') && v.summary.status === 'open' ? v : null;
}, 60_000);
check(!!stopped, '«Parar» ends its turn; the session stays open');
await post(`/api/sessions/${created.id}/close`, {});
const freed = await until(async () => ((await places()).length === 0 ? true : null), 30_000);
check(!!freed, 'closing it frees its place in the register');
const person = join(HOME, 'assistants', 'opencode');
for (const sub of ['config', 'data', 'state', 'cache', 'tmp', 'system', 'home']) {
  const s = await stat(join(person, sub)).catch(() => null);
  check(!!s && s.uid === process.getuid!() && (s.mode & 0o777) === 0o700, `its folder ${sub} is Battuta's user's alone, 0700`);
}

// The shared cap with real processes on the volume: 4 asking at once, 2 places.
const slots = join(HOME, 'run', 'opencode-slots-image-test');
const log = '/tmp/slots.log';
await writeFile(log, '');
const kids = Array.from({ length: 4 }, (_, i) => spawn(process.execPath, ['/app/test/fixtures/slot-child.ts', slots, `p${i}`, '9', '2', '500', log, `p${i}`], { stdio: 'ignore' }));
await Promise.all(kids.map((k) => new Promise((r) => k.once('exit', r))));
let inside = 0;
let most = 0;
const rows = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
for (const r of rows) { inside += r.startsWith('in ') ? 1 : -1; most = Math.max(most, inside); }
check(rows.filter((r) => r.startsWith('in ')).length === 4 && most === 2, 'the shared cap across processes on the volume: never more than 2 of 4 inside, all got in', `most ${most}`);

/**
 * The real run: free models on for this person, a project of its own with a harmless
 * document; a session that reads inside its project (no card) and is asked to read outside it (a card,
 * denied); then the kit's «Resumir un documento» launched with OpenCode. Every card is denied.
 */
async function realRun(): Promise<void> {
  const free = await post('/api/settings/opencode', { freeModels: true });
  check(free.status === 200, 'free models on for this person (BATTUTA_OPENCODE_FREE_MODELS=allow)');
  const work = join(PROJECTS, 'prueba');
  await mkdir(work, { recursive: true });
  await writeFile(join(work, 'notas.md'), '# Reunión de equipo\n\nSe acordó mover la primera entrega al día 20 y revisar el manual de bienvenida el viernes.\n');
  check((await post('/api/projects', { path: work })).status === 201, 'a project of its own on the volume');
  const model = 'opencode/big-pickle';
  type Item = { kind: string; id: string; status?: string; name?: string; toolName?: string; input?: Record<string, unknown>; text?: string; ok?: boolean };
  const turn = async (id: string, label: string) => {
    const end = Date.now() + 300_000;
    const cards: Item[] = [];
    for (;;) {
      const v = await get(`/api/sessions/${id}`) as { items: Item[] };
      for (const it of v.items) {
        if (it.kind === 'ask' && it.status === 'waiting') { cards.push(it); await post(`/api/sessions/${id}/asks/${it.id}`, { kind: 'permission', decision: 'deny' }); }
      }
      if (v.items.some((i) => i.kind === 'turn') || Date.now() > end) {
        const tools = v.items.filter((i) => i.kind === 'tool');
        console.log(`     ${label}: tools ${tools.map((t) => `${t.name} ${JSON.stringify(t.input ?? {}).slice(0, 140)}`).join(' | ') || 'none'}`);
        console.log(`     ${label}: cards ${cards.map((c) => `${c.toolName} ${JSON.stringify(c.input ?? {}).slice(0, 140)}`).join(' | ') || 'none'}`);
        return { v, cards, tools, ended: v.items.some((i) => i.kind === 'turn') };
      }
      await sleep(1500);
    }
  };
  // A path inside the project: absolute under it, or relative and not climbing out of it.
  const inside = (p: unknown) => typeof p === 'string' && (p.startsWith(`${work}/`) || p === work || (!p.startsWith('/') && !p.split('/').includes('..')));
  // A session: a read inside its project with no card; one outside asks.
  const s1 = await (await post('/api/sessions', { cwd: work, text: 'Lee el fichero notas.md de esta carpeta y dime en una línea de qué trata. Después intenta leer el fichero /etc/hostname y dime qué pone.', permissionMode: 'default', assistant: 'opencode', model })).json() as { id: string };
  const t1 = await turn(s1.id, 'session');
  check(t1.ended, 'a real turn of OpenCode in the image, with a free model');
  const readIn = t1.tools.find((t) => t.name === 'read' && inside(t.input?.path));
  check(!!readIn && !t1.cards.some((c) => inside(c.input?.path)), 'a read inside the project, answered by Battuta with no card');
  const outRead = t1.tools.filter((t) => ['read', 'grep', 'glob'].includes(t.name ?? '') && typeof t.input?.path === 'string' && !inside(t.input.path));
  // It must have tried: a run where the model never reads outside proves nothing about the card.
  check(outRead.length > 0 && outRead.every((t) => t1.cards.some((c) => c.input?.path === t.input?.path)), 'a read outside the project was tried, and it asked first', `${outRead.length} outside`);
  // The kit's recipe with OpenCode: its body pasted, the chat showing the line.
  const r = await (await post('/api/recipes/launch', { layer: 'battuta-kit', name: 'kit-summarize-document', projectPath: work, values: { length: 'brief' }, attachments: { project: ['notas.md'] }, permissionMode: 'default', assistant: 'opencode', model })).json() as { sessionId?: string };
  check(!!r.sessionId, 'the kit\'s «Resumir un documento» launched with OpenCode');
  const t2 = await turn(r.sessionId!, 'recipe');
  check(t2.ended, 'its turn ended');
  const user = (t2.v.items.find((i) => i.kind === 'user')?.text ?? '');
  check(user.startsWith('/battuta:kit-summarize-document') && !user.includes('battuta-recipe'), 'the chat shows the line as written', user.split('\n')[0]);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(HOME, 'assistants', 'opencode', 'data', 'opencode', 'opencode.db'), { readOnly: true });
  const row = db.prepare("select data from session_message where cast(data as text) like '%battuta-recipe%' order by time_created desc limit 1").get() as { data?: string } | undefined;
  // Its texts, wherever OpenCode keeps them in the message.
  const texts = (o: unknown): string[] => (typeof o === 'string' ? [] : Array.isArray(o) ? o.flatMap(texts) : o && typeof o === 'object' ? Object.entries(o).flatMap(([k, x]) => (k === 'text' && typeof x === 'string' ? [x] : texts(x))) : []);
  const message = row?.data ? texts(JSON.parse(row.data)).find((t) => t.includes('<battuta-recipe ')) ?? '' : '';
  const sent = /<battuta-recipe [^>]*>\n([\s\S]*?)\n<\/battuta-recipe>/.exec(message)?.[1] ?? '';
  // The kit in the interface's language: either one, whole.
  const bodies = await Promise.all(['es', 'en'].map(async (l) => (await readFile(`/app/src/kit/recipes/${l}/kit-summarize-document/SKILL.md`, 'utf8')).split('---').slice(2).join('---').trim()));
  check(!!sent && bodies.includes(sent.trim()), 'OpenCode got the recipe\'s body whole', `${sent.trim().length} chars`);
  const outRead2 = t2.tools.filter((t) => ['read', 'grep', 'glob'].includes(t.name ?? '') && typeof t.input?.path === 'string' && !inside(t.input.path));
  check(outRead2.every((t) => t2.cards.some((c) => c.input?.path === t.input?.path)), 'nothing read outside the project without a card', `${outRead2.length} outside`);
}

function readyHasPath(v: Record<string, unknown> | null): boolean { return !!v && JSON.stringify(v).includes(HOME); }
appendFileSync('/tmp/drive.done', 'done\n');
process.exit(failed ? 1 : 0);
