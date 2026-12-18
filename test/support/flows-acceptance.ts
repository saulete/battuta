import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDraft } from '../../src/core/flows/index.ts';
import type { FlowProposalView } from '../../src/shared/api.ts';
import type { FlowRegisterRunDetail, FlowRegisterRuns } from '../../src/shared/api/flow-register.ts';
import { until } from '../until.ts';
import { ENCLOSURE_REQUIRED, removeReadOnly } from './python.ts';
import type { StoreAddress } from './flows-state.ts';

/**
 * The pieces of the invoices' acceptance test (plan of Flujos, §5): a project with the flow of P5,
 * a Battuta in a process of its own (flows-acceptance-child.ts) that the test kills and starts again
 * over the same data, and its API as the page uses it.
 */

export const FIXTURE = fileURLToPath(new URL('../fixtures/flows/facturas/', import.meta.url));
const CHILD = fileURLToPath(new URL('./flows-acceptance-child.ts', import.meta.url));
export const MODEL = 'openrouter/fake/flash';
/** The longest a run of 60 may take before the test says so: it waits for the run, not for a time. */
export const RUN_MS = 8 * 60_000;

export interface World { dir: string; home: string; root: string; store: StoreAddress | null }

/**
 * A project with the flow in `.battuta-project/flujos/facturas/`, the PDFs in `facturas/` and today's
 * pedidos.csv, and a proposal of the flow waiting, as propose_routine leaves it.
 */
export async function world(t: { after: (fn: () => Promise<void>) => void }, pdfs: { name: string; bytes: Buffer }[], store: StoreAddress | null): Promise<World> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'battuta-acceptance-')));
  t.after(() => removeReadOnly(dir));
  const root = join(dir, 'oficina');
  await cp(FIXTURE, join(root, '.battuta-project', 'flujos', 'facturas'), { recursive: true });
  await mkdir(join(root, 'facturas'), { recursive: true });
  for (const p of pdfs) await writeFile(join(root, 'facturas', p.name), p.bytes);
  await cp(join(FIXTURE, 'ejemplos', 'datos', 'pedidos.csv'), join(root, 'pedidos.csv'));
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  const read = await readDraft(root, 'facturas', MODEL, []);
  assert.ok(read.ok, read.ok ? '' : JSON.stringify(read));
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1, routines: [], runs: [],
    proposals: [{ id: 'p-facturas', sessionId: 's-proposer', projectPath: root, createdAt: 1, flowPrint: read.draft.print, draft: { name: 'Auditoría de facturas', kind: 'flow', flujo: 'facturas', schedule: '0 8 * * *', model: MODEL } }],
  }));
  return { dir, home, root, store };
}

/** The 60 `gen-*` invoices of the generator. */
export async function sixty(): Promise<{ name: string; bytes: Buffer }[]> {
  const folder = join(FIXTURE, 'ejemplos', 'casos');
  const names = (await readdir(folder)).filter((n) => n.endsWith('.pdf')).sort();
  return Promise.all(names.map(async (name) => ({ name, bytes: await readFile(join(folder, name)) })));
}

export interface Battuta {
  child: ChildProcess;
  post: (path: string, body?: unknown) => Promise<Response>;
  get: <T>(path: string) => Promise<T>;
  kill: () => Promise<void>;
  stop: () => Promise<void>;
}

/** Starts the Battuta of `w` and signs in as the page does. */
export async function start(w: World, t: { after: (fn: () => Promise<void>) => void }): Promise<Battuta> {
  const child = spawn(process.execPath, [CHILD, JSON.stringify({ dir: w.dir, home: w.home, store: w.store })], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout!.on('data', (b: Buffer) => { out += b.toString(); });
  child.stderr!.on('data', (b: Buffer) => { err += b.toString(); });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; } });
  const ready = await until(() => /READY (\{.*\})\n/.exec(out)?.[1] ?? (child.exitCode !== null ? 'gone' : null), 'Battuta starts');
  if (ready === 'gone') assert.fail(`Battuta did not start: ${err.slice(-2000)}`);
  const { port, token } = JSON.parse(ready) as { port: number; token: string };
  const base = `http://127.0.0.1:${port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    child,
    post: (path, body = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) }),
    get: async <T>(path: string) => {
      const r = await fetch(`${base}${path}`, { headers: h });
      assert.equal(r.status, 200, `${path}: ${r.status} ${await r.clone().text()}`);
      return (await r.json()) as T;
    },
    // A crash or a pulled plug: nothing flushed or closed.
    kill: async () => { child.kill('SIGKILL'); await exited; },
    stop: async () => { child.kill('SIGTERM'); await exited; },
  };
}

/**
 * «Crear» on the card as the page sends it. Where this computer encloses the steps only in part (a
 * Mac) or not at all, the box goes with it; not enclosing at all fails where the enclosure is
 * required (BATTUTA_TEST_ENCLOSURE_REQUIRED=1), never a quiet run without it.
 */
export async function create(b: Battuta, diagnostic: (m: string) => void): Promise<{ id: string; card: FlowProposalView }> {
  const provider = await b.post('/api/providers', { preset: 'openrouter', key: 'sk-fake-acceptance' });
  assert.equal(provider.status, 201, await provider.clone().text());
  const card = await b.get<FlowProposalView>('/api/routines/proposals/p-facturas/flow');
  const coverage = card.enclosure.coverage;
  if (coverage === 'none') {
    if (ENCLOSURE_REQUIRED) assert.fail(`the steps of code are not enclosed here, and the enclosure is required (BATTUTA_TEST_ENCLOSURE_REQUIRED=1): ${JSON.stringify(card.enclosure)}`);
    diagnostic('this computer does not enclose the steps of code: the run goes on with the box, as Windows does');
  } else {
    diagnostic(`the steps of code run enclosed here (${coverage})`);
  }
  const made = await b.post('/api/routines/proposals/p-facturas/accept', {
    flowPrint: card.print, ...(card.examples ? { examplesPrint: card.examples.print } : {}), ...(card.enclosure.needsConfirmation ? { confirm: true } : {}),
  });
  assert.equal(made.status, 200, await made.clone().text());
  return { id: ((await made.json()) as { id: string }).id, card };
}

export const runs = (b: Battuta, id: string) => b.get<FlowRegisterRuns>(`/api/flows/routines/${id}/runs`);
export const runOf = (b: Battuta, id: string, run: string) => b.get<FlowRegisterRunDetail>(`/api/flows/routines/${id}/runs/${run}`);

/** Waits for the routine's newest run in the store to be closed, and gives it whole. */
export async function ended(b: Battuta, id: string, count: number): Promise<FlowRegisterRunDetail> {
  const run = await until(async () => {
    const page = await runs(b, id);
    return page.total === count && page.runs[0]!.status !== 'running' ? page.runs[0]! : null;
  }, `run ${count} ends`, RUN_MS, 200);
  return runOf(b, id, run.id);
}

/** Every file of the project with its sha256, by its path inside it. */
export async function filesOf(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name);
    out.set(relative(root, path).split('\\').join('/'), createHash('sha256').update(await readFile(path)).digest('hex'));
  }
  return out;
}

/** What changed in the project between two listings: added, changed and gone, by path. */
export function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [p, h] of after) if (before.get(p) !== h) out.push(p);
  for (const p of before.keys()) if (!after.has(p)) out.push(`gone: ${p}`);
  return out.sort();
}

/** A one-page PDF with selectable text, written as the generator of the 60 writes them (generar.py, `pdf`). */
export function pdf(lines: string[], title: string): Buffer {
  const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const content = ['BT', '/F1 11 Tf', '56 770 Td', '16 TL'];
  lines.forEach((line, i) => { content.push(`(${escape(line)}) Tj`); if (i < lines.length - 1) content.push('T*'); });
  content.push('ET');
  // WinAnsi (cp1252): latin1 but for the euro sign, which it keeps at 0x80.
  const stream = Buffer.from([...content.join('\n')].map((c) => (c === '€' ? 0x80 : c.charCodeAt(0) & 0xff)));
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>'),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
    Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`), stream, Buffer.from('\nendstream')]),
    Buffer.from(`<< /Title (${escape(title)}) >>`, 'latin1'),
  ];
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  let size = parts[0]!.length;
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(size);
    const chunk = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), obj, Buffer.from('\nendobj\n')]);
    parts.push(chunk);
    size += chunk.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n', ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${size}\n%%EOF\n`].join('');
  return Buffer.concat([...parts, Buffer.from(xref)]);
}
