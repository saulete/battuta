import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, link, mkdir, readdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { eraseHistoryOf } from '../src/system/history-erase.ts';
import { History, MAX_FILE, DEFAULT_DAYS, describeVersion, excludedByName, secretName } from '../src/system/history.ts';
import { FileHistory, namesWithoutExtension } from '../src/core/history.ts';
import { claudeToolCall } from '../src/engine/claude-tools.ts';
import { shPath, tempDir } from './helpers.ts';

const DAY = 24 * 60 * 60_000;

/** git for setting up the tests, never with the user's config (an empty global file, no system file). */
async function gitEnv(dir: string): Promise<NodeJS.ProcessEnv> {
  const empty = join(dir, 'empty-gitconfig');
  await writeFile(empty, '');
  // A home of its own: git's default global ignore file (~/.config/git/ignore) is never the tester's.
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  return { ...process.env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1', HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
}
const gitAt = (env: NodeJS.ProcessEnv, cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, env, stdio: 'pipe' }).toString();

async function put(root: string, files: Record<string, string | Buffer>) {
  for (const [p, data] of Object.entries(files)) { await mkdir(dirname(join(root, p)), { recursive: true }); await writeFile(join(root, p), data); }
}

/** A project and a history for it, in a fresh folder. */
async function setup(o: { forbidden?: (root: string) => string[]; env?: Record<string, string | undefined>; maxFile?: number } = {}) {
  const t = await tempDir();
  const root = join(t.dir, 'project');
  await mkdir(root, { recursive: true });
  const real = await realpath(root);
  const home = join(t.dir, 'battuta', 'history');
  let now = Date.UTC(2026, 10, 6, 10);
  const genv = await gitEnv(t.dir);
  const h = new History({ home, forbidden: o.forbidden?.(real) ?? [], env: o.env ?? genv, now: () => now, ...(o.maxFile ? { maxFile: o.maxFile } : {}) });
  const gitDir = () => join(home, History.keyOf(real), 'git');
  /** Every object of the hidden repository, with its content. */
  const objects = () => {
    if (!existsSync(gitDir())) return '';
    return execFileSync('git', ['--git-dir', gitDir(), 'cat-file', '--batch-all-objects', '--batch'], { env: genv, stdio: 'pipe' }).toString();
  };
  const objectCount = () => (existsSync(gitDir()) ? execFileSync('git', ['--git-dir', gitDir(), 'cat-file', '--batch-all-objects', '--batch-check'], { env: genv, stdio: 'pipe' }).toString().split('\n').filter(Boolean).length : 0);
  return { t, root: real, home, h, gitDir, objects, objectCount, genv, advance: (ms: number) => { now += ms; }, cleanup: t.cleanup };
}

test('the limits are the decided ones: 50 MB per file, 90 days by default', () => {
  assert.equal(MAX_FILE, 50 * 1024 * 1024);
  assert.equal(DEFAULT_DAYS, 90);
});

test('never in the history: forbidden places, .git, node_modules, hidden files, names that look like keys (no second copy of a credential)', async () => {
  const s = await setup({ forbidden: (root) => [join(root, 'vault')] });
  try {
    const SECRET = 'TOP-SECRET-VALUE-';
    const secretFiles = [
      '.env', '.env.local', 'config/.env.production', 'id_rsa', 'keys/id_ed25519', 'id_ecdsa', 'server.pem', 'tls.key', 'cert.p12', 'cert.pfx',
      'deploy/.npmrc', '.netrc', 'credentials.json', 'gcp/my-service-account-1.json', 'web/.htpasswd', '.pgpass', 'passwords.kdbx',
      'infra/terraform.tfstate', 'infra/terraform.tfstate.backup', 'config/secrets.yml', 'release.keystore', 'putty.ppk',
      '.git/config', 'node_modules/pkg/index.js', 'sub/.hidden/a.txt', '.DS_Store', 'vault/notes.txt', '.ssh/id_rsa', 'venv/lib/x.py',
    ];
    await put(s.root, Object.fromEntries(secretFiles.map((p, i) => [p, `${SECRET}${i}\n`])));
    // What may go: a public key, a Keynote presentation (a .key that is a ZIP), normal documents.
    await put(s.root, { 'id_rsa.pub': 'ssh-ed25519 AAAA public\n', 'deck.key': Buffer.from('PK\x03\x04keynote'), 'informe.md': '# Informe\n', '.env.example': 'A=\n' });
    const r = await s.h.snapshot(s.root, [...secretFiles, 'id_rsa.pub', 'deck.key', 'informe.md', '.env.example'], { kind: 'user' }, 'save');
    assert.deepEqual(r.saved.map((v) => v.path).sort(), ['deck.key', 'id_rsa.pub', 'informe.md']);
    const why = Object.fromEntries(r.skipped.map((x) => [x.path, x.why]));
    for (const p of ['id_rsa', 'server.pem', 'tls.key', 'credentials.json', 'gcp/my-service-account-1.json', 'passwords.kdbx', 'infra/terraform.tfstate', 'config/secrets.yml']) assert.equal(why[p], 'secret', p);
    for (const p of ['.env', 'deploy/.npmrc', '.netrc', 'sub/.hidden/a.txt', '.ssh/id_rsa', '.env.example']) assert.equal(why[p], 'hidden', p);
    assert.equal(why['.git/config'], 'tool-folder');
    assert.equal(why['node_modules/pkg/index.js'], 'tool-folder');
    assert.equal(why['venv/lib/x.py'], 'tool-folder');
    assert.equal(why['vault/notes.txt'], 'forbidden');
    // Nothing of any of them reached the hidden repository.
    assert.ok(!s.objects().includes(SECRET), 'no secret content in the history');
    // Outside the folder, never.
    const out = await s.h.snapshot(s.root, ['/etc/hosts', '../x.txt'], { kind: 'user' }, 'save');
    assert.deepEqual(out.saved, []);
    assert.ok(out.skipped.every((x) => x.why === 'outside'));
  } finally { await s.cleanup(); }
});

test('the names: the list of «Iniciar git» and a few more; a .key that is not a ZIP is a key', () => {
  assert.equal(secretName('a/b/id_ed25519'), 'secret');
  assert.equal(secretName('id_ed25519.pub'), null);
  assert.equal(secretName('presentacion.key'), 'maybe-key');
  assert.equal(secretName('acta.docx'), null);
  assert.equal(excludedByName('informes/acta.docx'), null);
  assert.equal(excludedByName('a/../b'), 'outside');
  assert.equal(excludedByName('Thumbs.db'), 'noise');
});

test('what the folder\'s .gitignore ignores stays out, asked to git (nested files and negations too); without one, everything else goes in', async () => {
  const s = await setup();
  try {
    await put(s.root, { '.gitignore': 'build/\n*.log\n!keep.log\n', 'sub/.gitignore': 'private.txt\n', 'build/out.txt': 'x', 'app.log': 'x', 'keep.log': 'k', 'sub/private.txt': 'p', 'sub/ok.txt': 'o', 'a.txt': 'a' });
    const r = await s.h.snapshot(s.root, ['build/out.txt', 'app.log', 'keep.log', 'sub/private.txt', 'sub/ok.txt', 'a.txt'], { kind: 'user' }, 'save');
    assert.deepEqual(r.saved.map((v) => v.path).sort(), ['a.txt', 'keep.log', 'sub/ok.txt']);
    assert.deepEqual(r.skipped.filter((x) => x.why === 'ignored').map((x) => x.path).sort(), ['app.log', 'build/out.txt', 'sub/private.txt']);
  } finally { await s.cleanup(); }
  const n = await setup();
  try {
    await put(n.root, { 'build/out.txt': 'x', 'app.log': 'x' });
    const r = await n.h.snapshot(n.root, ['build/out.txt', 'app.log'], { kind: 'user' }, 'save');
    assert.equal(r.saved.length, 2);
  } finally { await n.cleanup(); }
});

test('also what only .git/info/exclude or the person\'s global excludes file ignores stays out', async () => {
  const s = await setup();
  try {
    const global = join(s.t.dir, 'my-global-ignore');
    await writeFile(global, 'solo-global.txt\n');
    await writeFile(String(s.genv.GIT_CONFIG_GLOBAL), `[core]\n\texcludesFile = ${shPath(global)}\n`);
    await put(s.root, { '.git/HEAD': 'ref: refs/heads/main\n', '.git/info/exclude': '# mine\nsolo-exclude.txt\n/raiz.txt\n', 'solo-exclude.txt': 'x', 'solo-global.txt': 'x', 'raiz.txt': 'x', 'sub/raiz.txt': 'x', 'a.txt': 'a' });
    const r = await s.h.snapshot(s.root, ['solo-exclude.txt', 'solo-global.txt', 'raiz.txt', 'sub/raiz.txt', 'a.txt'], { kind: 'user' }, 'save');
    assert.deepEqual(r.saved.map((v) => v.path).sort(), ['a.txt', 'sub/raiz.txt']);
    assert.deepEqual(r.skipped.filter((x) => x.why === 'ignored').map((x) => x.path).sort(), ['raiz.txt', 'solo-exclude.txt', 'solo-global.txt']);
  } finally { await s.cleanup(); }
  // Unset, git's default place counts: $XDG_CONFIG_HOME/git/ignore.
  const d = await setup();
  try {
    await put(String(d.genv.XDG_CONFIG_HOME), { 'git/ignore': 'por-defecto.txt\n' });
    await put(d.root, { 'por-defecto.txt': 'x', 'b.txt': 'b' });
    const r = await d.h.snapshot(d.root, ['por-defecto.txt', 'b.txt'], { kind: 'user' }, 'save');
    assert.deepEqual(r.saved.map((v) => v.path), ['b.txt']);
    assert.deepEqual(r.skipped.map((x) => [x.path, x.why]), [['por-defecto.txt', 'ignored']]);
  } finally { await d.cleanup(); }
});

test('links are never followed: a file or a folder that leads out of the project, or inside it, is skipped', async () => {
  const s = await setup();
  try {
    const outside = join(s.t.dir, 'outside');
    await put(outside, { 'fuera.txt': 'OUTSIDE-CONTENT' });
    await put(s.root, { 'real.txt': 'inside' });
    await symlink(join(outside, 'fuera.txt'), join(s.root, 'link.txt'));
    await symlink(outside, join(s.root, 'linkdir'));
    await symlink(join(s.root, 'real.txt'), join(s.root, 'inner-link.txt'));
    const r = await s.h.snapshot(s.root, ['link.txt', 'linkdir/fuera.txt', 'inner-link.txt', 'real.txt'], { kind: 'user' }, 'save');
    assert.deepEqual(r.saved.map((v) => v.path), ['real.txt'], JSON.stringify(r.skipped));
    assert.deepEqual(r.skipped.map((x) => x.why), ['link', 'link', 'link']);
    assert.ok(!s.objects().includes('OUTSIDE-CONTENT'));
  } finally { await s.cleanup(); }
});

test('a hard link is never copied: the same bytes may be a key outside the project', async () => {
  const s = await setup();
  try {
    const outside = join(s.t.dir, 'outside');
    await put(outside, { 'key.txt': 'HARD-LINKED-SECRET' });
    await link(join(outside, 'key.txt'), join(s.root, 'notas.txt'));
    const r = await s.h.snapshot(s.root, ['notas.txt'], { kind: 'user' }, 'save');
    assert.deepEqual(r.saved, []);
    assert.deepEqual(r.skipped, [{ path: 'notas.txt', why: 'link' }]);
    assert.ok(!s.objects().includes('HARD-LINKED-SECRET'));
  } finally { await s.cleanup(); }
});

test('more names that hold keys stay out (PKCS 8, PGP, VPN, kubeconfig, credentials); lock files go in', () => {
  for (const p of ['AuthKey_ABC.p8', 'clave.asc', 'backup.gpg', 'oficina.ovpn', 'kubeconfig', 'kubeconfig.prod', 'aws.credentials', 'credentials']) assert.equal(excludedByName(p), 'secret', p);
  for (const p of ['yarn.lock', 'Cargo.lock', 'poetry.lock', 'Gemfile.lock']) assert.equal(excludedByName(p), null, p);
  // Passwords and keys as notes or sheets, and the cloud's key exports; also spelt decomposed.
  for (const p of ['secrets.txt', 'notas/passwords.md', 'credentials.csv', 'Contraseñas.md', 'Contraseñas.txt', 'claves.tsv', 'credenciales.md', 'Credencial.csv', 'accessKeys.csv', 'prod_accessKeys.csv']) assert.equal(excludedByName(p), 'secret', p);
  for (const p of ['informe-claves-del-exito.md', 'password-policy.md', 'credenciales-proceso.docx']) assert.equal(excludedByName(p), null, p);
});

test('a snapshot past its deadline keeps nothing: what is there may already be the changed file', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'a.md': 'a\n' });
    const r = await s.h.snapshot(s.root, ['a.md'], { kind: 'session', id: 's' }, 'before-tool', { deadline: Date.now() - 1 });
    assert.deepEqual(r, { saved: [], skipped: [{ path: 'a.md', why: 'late' }] });
    assert.deepEqual(await s.h.held(s.root), []);
  } finally { await s.cleanup(); }
});

test('a folder keeps at most its byte cap: the oldest versions go first', async () => {
  const s = await setup();
  try {
    const h = new History({ home: s.home, forbidden: [], env: s.genv, now: () => Date.now(), maxFolderBytes: 2500 });
    for (let i = 0; i < 4; i++) { await put(s.root, { 'a.txt': `${String(i).repeat(1000)}` }); await h.snapshot(s.root, ['a.txt'], { kind: 'user' }, 'save'); await new Promise((r) => setTimeout(r, 5)); }
    assert.equal((await h.sweep(90)).dropped, 2);
    const list = await h.list(s.root, 'a.txt');
    assert.equal(list.length, 2);
    assert.match((await h.content(s.root, list[1]!.id))!.data.toString(), /^2+$/, 'the two newest stay');
    assert.ok(!s.objects().includes('0'.repeat(1000)), 'the oldest bytes are gone');
  } finally { await s.cleanup(); }
});

test('the cap never pushes out a file\'s only version: a seldom-changed file stays while a churning big one loses its oldest', async () => {
  const s = await setup();
  try {
    const h = new History({ home: s.home, forbidden: [], env: s.genv, now: () => Date.now(), maxFolderBytes: 2500 });
    await put(s.root, { 'contrato.md': 'QUIETFILE'.repeat(10) });
    await h.snapshot(s.root, ['contrato.md'], { kind: 'user' }, 'save');
    for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 5)); await put(s.root, { 'datos.csv': `${String(i).repeat(1000)}` }); await h.snapshot(s.root, ['datos.csv'], { kind: 'user' }, 'save'); }
    assert.equal((await h.sweep(90)).dropped, 2);
    assert.equal((await h.list(s.root, 'contrato.md')).length, 1, 'its only version stays, though it is the oldest');
    assert.equal((await h.list(s.root, 'datos.csv')).length, 2);
    assert.ok(s.objects().includes('QUIETFILE'));
  } finally { await s.cleanup(); }
});

test('a sweep that removes the folder while a version is being read: the read gets it or nothing, never half; keeping goes on after', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'a.md': 'uno\n' });
    const [v] = (await s.h.snapshot(s.root, ['a.md'], { kind: 'user' }, 'save')).saved;
    s.advance(100 * DAY);
    const [got, swept] = await Promise.all([s.h.content(s.root, v!.id), s.h.sweep(90)]);
    assert.equal(swept.removed, 1);
    assert.ok(got === null || got.data.toString() === 'uno\n');
    assert.equal(await s.h.content(s.root, v!.id), null);
    await writeFile(join(s.root, 'a.md'), 'dos\n');
    assert.equal((await s.h.snapshot(s.root, ['a.md'], { kind: 'user' }, 'save')).saved.length, 1);
  } finally { await s.cleanup(); }
});

test('Estado\'s sizes have one deadline for all the folders', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'a.md': 'a\n' });
    await s.h.snapshot(s.root, ['a.md'], { kind: 'user' }, 'save');
    const u = await s.h.usage(0);
    assert.equal(u.complete, false);
    assert.equal(u.folders.length, 1);
  } finally { await s.cleanup(); }
});

test('a line of the list edited by hand to name a file outside, or a key, is not a version', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'a.md': 'a\n' });
    const [v] = (await s.h.snapshot(s.root, ['a.md'], { kind: 'user' }, 'save')).saved;
    const file = join(s.home, History.keyOf(s.root), 'versions.jsonl');
    const forged = ['../../outside.txt', '.ssh/id_rsa', '/etc/hosts', 'id_ed25519'].map((path, i) => JSON.stringify({ ...v, id: `FORGED${'x'.repeat(5)}${i}`, path }));
    await writeFile(file, `${await readFile(file, 'utf8')}${forged.join('\n')}\n`);
    const again = new History({ home: s.home, forbidden: [], env: s.genv });
    assert.deepEqual((await again.list(s.root)).map((x) => x.path), ['a.md']);
    assert.equal(await again.content(s.root, 'FORGEDxxxxx0'), null);
    // The next sweep writes the list again without them (as for a name newly recognised as a key).
    assert.deepEqual(await again.sweep(90), { dropped: 0, removed: 0 });
    const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
    assert.equal(lines.length, 1);
    assert.ok(!lines[0]!.includes('FORGED'));
    assert.equal((await again.list(s.root)).length, 1);
  } finally { await s.cleanup(); }
});

test('a file over the limit is never copied (50 MB; small here)', async () => {
  const s = await setup({ maxFile: 1000 });
  try {
    await put(s.root, { 'big.bin': Buffer.alloc(1001, 1), 'ok.bin': Buffer.alloc(1000, 2) });
    const r = await s.h.snapshot(s.root, ['big.bin', 'ok.bin'], { kind: 'user' }, 'save');
    assert.deepEqual(r.saved.map((v) => v.path), ['ok.bin']);
    assert.deepEqual(r.skipped, [{ path: 'big.bin', why: 'too-big' }]);
  } finally { await s.cleanup(); }
});

test('the hidden git runs nothing of the project or of the environment: no hook, fsmonitor, filter, textconv or merge driver fires, and the project\'s .git is untouched', async () => {
  const t = await tempDir();
  try {
    const genv = await gitEnv(t.dir);
    const marks = join(t.dir, 'marks');
    await mkdir(marks);
    const mark = (name: string) => `touch ${shPath(join(marks, name))}`;
    const root = await realpath(await mkdir(join(t.dir, 'project'), { recursive: true }).then(() => join(t.dir, 'project')));
    gitAt(genv, root, 'init', '-q', '-b', 'main');
    // Every way a repo can make git run a program: hooks, fsmonitor, filters, textconv, merge drivers.
    const hooks = join(t.dir, 'evil-hooks');
    await mkdir(hooks);
    for (const h of ['pre-commit', 'post-commit', 'reference-transaction', 'post-index-change', 'pre-auto-gc', 'post-checkout', 'post-rewrite']) {
      await writeFile(join(hooks, h), `#!/bin/sh\n${mark(`hook-${h}`)}\n`);
      await chmod(join(hooks, h), 0o755);
    }
    const fsmonitor = join(t.dir, 'fsmonitor.sh');
    await writeFile(fsmonitor, `#!/bin/sh\n${mark('fsmonitor')}\n`);
    await chmod(fsmonitor, 0o755);
    const evil = `[core]\n\thooksPath = ${shPath(hooks)}\n\tfsmonitor = ${shPath(fsmonitor)}\n[filter "evil"]\n\tclean = ${mark('clean')}\n\tsmudge = ${mark('smudge')}\n\tprocess = ${mark('process')}\n\trequired = true\n[diff "evil"]\n\ttextconv = ${mark('textconv')}\n\tcommand = ${mark('diffcmd')}\n[merge "evil"]\n\tdriver = ${mark('merge')}\n`;
    await writeFile(join(root, '.git', 'config'), (await readFile(join(root, '.git', 'config'), 'utf8')) + evil);
    await writeFile(join(root, '.gitattributes'), '* filter=evil diff=evil merge=evil\n');
    // The same in Battuta's own environment: a global config, injected config, XDG files, programs.
    const globalEvil = join(t.dir, 'evil-global');
    await writeFile(globalEvil, evil);
    const xdg = join(t.dir, 'xdg');
    await put(xdg, { 'git/config': evil, 'git/attributes': '* filter=evil diff=evil\n' });
    const env = {
      ...genv, GIT_CONFIG_GLOBAL: globalEvil, GIT_CONFIG_NOSYSTEM: '0', XDG_CONFIG_HOME: xdg,
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: fsmonitor,
      GIT_CONFIG_PARAMETERS: `'filter.evil.clean'='${mark('param')}'`,
      GIT_EXTERNAL_DIFF: join(t.dir, 'fsmonitor.sh'), GIT_SSH_COMMAND: mark('ssh'), GIT_ASKPASS: mark('askpass'), GIT_DIR: join(root, '.git'), GIT_WORK_TREE: root,
    };
    await put(root, { 'informe.md': 'uno\n', 'datos.csv': 'a,b\n' });
    const listing = async () => { const out: string[] = []; const walk = async (d: string) => { for (const e of await readdir(d, { withFileTypes: true })) { const p = join(d, e.name); const st = await stat(p); out.push(`${p}:${st.size}:${st.mtimeMs}`); if (e.isDirectory()) await walk(p); } }; await walk(join(root, '.git')); return out.sort().join('\n'); };
    const before = await listing();
    const home = join(t.dir, 'battuta', 'history');
    let now = Date.now();
    const h = new History({ home, forbidden: [], env, now: () => now });
    const r = await h.snapshot(root, ['informe.md', 'datos.csv'], { kind: 'user' }, 'save');
    assert.equal(r.saved.length, 2, JSON.stringify(r.skipped));
    await writeFile(join(root, 'informe.md'), 'dos\n');
    await h.snapshot(root, ['informe.md'], { kind: 'session', id: 's1', name: 'x' }, 'turn');
    const list = await h.list(root, 'informe.md');
    assert.equal(list.length, 2);
    assert.equal((await h.content(root, list[1]!.id))!.data.toString(), 'uno\n', 'read back as it was, no smudge');
    // The sweep rewrites packs and prunes: still nothing runs.
    now += 200 * DAY;
    await writeFile(join(root, 'informe.md'), 'tres\n');
    await h.snapshot(root, ['informe.md'], { kind: 'user' }, 'save');
    await h.sweep(90);
    assert.deepEqual(await readdir(marks), [], 'no program ran');
    assert.equal(await listing(), before, "the project's own .git is untouched");
    // The hidden repository's config is Battuta's own.
    const cfg = await readFile(join(home, History.keyOf(root), 'git', 'config'), 'utf8');
    assert.match(cfg, /hooksPath = ".*battuta-no-hooks"/);
    assert.match(cfg, /fsmonitor = "false"/);
    assert.match(cfg, /allow = "never"/);
    assert.deepEqual(await readdir(join(home, History.keyOf(root), 'git', 'battuta-no-hooks')), []);
    // The control: the same environment with a plain git does run them, so the marks above are live.
    const scratch = join(t.dir, 'scratch.git');
    execFileSync('git', ['init', '-q', '--bare', scratch], { env: genv, stdio: 'pipe' });
    // (The fake «process» filter does not speak git's protocol, so git fails after starting it.)
    try { execFileSync('git', ['hash-object', '--path=informe.md', '--stdin'], { env: { ...env, GIT_DIR: scratch, GIT_WORK_TREE: root }, cwd: root, input: 'x\n', stdio: 'pipe' }); } catch { /* it ran */ }
    assert.ok((await readdir(marks)).length > 0, 'a filter fires without the hardening');
  } finally { await t.cleanup(); }
});

test('only what changed is kept: one file of fifty is one version and one object; the same file again adds nothing', async () => {
  const s = await setup();
  try {
    await put(s.root, Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`doc-${i}.txt`, `doc ${i}\n`])));
    const r = await s.h.snapshot(s.root, ['doc-7.txt'], { kind: 'session', id: 's1', name: 'informe' }, 'turn');
    assert.equal(r.saved.length, 1);
    assert.equal(s.objectCount(), 1, 'one blob, nothing else of the folder');
    const again = await s.h.snapshot(s.root, ['doc-7.txt'], { kind: 'session', id: 's1' }, 'turn');
    assert.deepEqual(again.saved, []);
    assert.deepEqual(again.skipped, [{ path: 'doc-7.txt', why: 'unchanged' }]);
    // Touched but the same bytes: read again, no new version.
    await writeFile(join(s.root, 'doc-7.txt'), 'doc 7\n');
    assert.deepEqual((await s.h.snapshot(s.root, ['doc-7.txt'], { kind: 'user' }, 'save')).saved, []);
    await writeFile(join(s.root, 'doc-7.txt'), 'doc 7, changed\n');
    assert.equal((await s.h.snapshot(s.root, ['doc-7.txt'], { kind: 'user' }, 'save')).saved.length, 1);
    assert.equal(s.objectCount(), 2);
    const list = await s.h.list(s.root, 'doc-7.txt');
    assert.deepEqual(list.map((v) => v.by.kind), ['user', 'session']);
    // Kept across a restart: the list is on disk.
    const again2 = new History({ home: s.home, forbidden: [], env: s.genv });
    assert.equal((await again2.list(s.root)).length, 2);
  } finally { await s.cleanup(); }
});

test('a version taken right before a change is listed only if the file did change (a command that only reads a file leaves nothing)', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'informe.md': 'antes\n', 'script.py': 'print(1)\n' });
    const by = { kind: 'session' as const, id: 's1', name: 'x' };
    // Both named by a command: held, not listed.
    const r = await s.h.snapshot(s.root, ['informe.md', 'script.py'], by, 'before-tool');
    assert.deepEqual(r.saved, []);
    assert.deepEqual(r.skipped.map((x) => x.why), ['held', 'held']);
    assert.deepEqual((await s.h.held(s.root)).sort(), ['informe.md', 'script.py']);
    // The command changed only the report: after the turn, its version before and after; the script, nothing.
    await writeFile(join(s.root, 'informe.md'), 'después\n');
    await s.h.snapshot(s.root, ['informe.md', ...(await s.h.held(s.root))], by, 'turn');
    assert.deepEqual((await s.h.list(s.root)).map((v) => [v.path, v.why]), [['informe.md', 'turn'], ['informe.md', 'before-tool']]);
    assert.deepEqual(await s.h.held(s.root), []);
    // A held one survives a sweep (its blob is kept) and is listed once the file changes.
    await s.h.snapshot(s.root, ['script.py'], by, 'before-tool');
    s.advance(100 * DAY);
    await s.h.sweep(90);
    await writeFile(join(s.root, 'script.py'), 'print(2)\n');
    await s.h.snapshot(s.root, ['script.py'], { kind: 'user' }, 'save');
    const list = await s.h.list(s.root, 'script.py');
    assert.deepEqual(list.map((v) => v.why), ['save', 'before-tool']);
    assert.equal((await s.h.content(s.root, list[1]!.id))!.data.toString(), 'print(1)\n');
  } finally { await s.cleanup(); }
});

test('a snapshot is bounded: at most so many files per look', async () => {
  const s = await setup();
  try {
    const h = new History({ home: s.home, forbidden: [], env: s.genv, maxFiles: 3 });
    await put(s.root, Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f${i}.txt`, `${i}`])));
    const r = await h.snapshot(s.root, [0, 1, 2, 3, 4].map((i) => `f${i}.txt`), { kind: 'user' }, 'save');
    assert.equal(r.saved.length, 3);
    assert.equal(r.skipped.filter((x) => x.why === 'limit').length, 2);
  } finally { await s.cleanup(); }
});

test('retention: the sweep drops versions older than the setting and frees their objects; a folder left empty goes', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'old.txt': 'OLD-VERSION\n', 'new.txt': 'new\n' });
    await s.h.snapshot(s.root, ['old.txt'], { kind: 'user' }, 'save');
    const oldBlob = (await s.h.list(s.root, 'old.txt'))[0]!.blob;
    s.advance(50 * DAY);
    await s.h.snapshot(s.root, ['new.txt'], { kind: 'user' }, 'save');
    s.advance(41 * DAY);
    const r = await s.h.sweep(90);
    assert.equal(r.dropped, 1);
    assert.deepEqual((await s.h.list(s.root)).map((v) => v.path), ['new.txt']);
    assert.ok(!s.objects().includes('OLD-VERSION'), 'its bytes are gone from disk');
    assert.throws(() => execFileSync('git', ['--git-dir', s.gitDir(), 'cat-file', '-e', oldBlob], { env: s.genv, stdio: 'pipe' }));
    assert.equal(s.objectCount(), 2, 'the new blob and the tree that keeps it');
    // Changed back: the same file can be kept again after it expired.
    s.advance(100 * DAY);
    const r2 = await s.h.sweep(90);
    assert.equal(r2.removed, 1);
    assert.equal(existsSync(join(s.home, History.keyOf(s.root))), false);
    assert.deepEqual(await s.h.list(s.root), []);
    assert.equal((await s.h.snapshot(s.root, ['new.txt'], { kind: 'user' }, 'save')).saved.length, 1);
    // A shorter setting drops more.
    s.advance(10 * DAY);
    assert.equal((await s.h.sweep(7)).dropped, 1);
  } finally { await s.cleanup(); }
});

test('with nothing to drop, many loose objects are packed (deltas between versions) and stay readable', async () => {
  const s = await setup();
  try {
    const h = new History({ home: s.home, forbidden: [], env: s.genv, looseMax: 2 });
    for (let i = 0; i < 4; i++) { await put(s.root, { 'a.txt': `línea ${'x'.repeat(2000)} ${i}\n` }); await h.snapshot(s.root, ['a.txt'], { kind: 'user' }, 'save'); }
    const loose = () => Number(/^(\d+) objects/.exec(execFileSync('git', ['--git-dir', s.gitDir(), 'count-objects'], { env: s.genv }).toString())![1]);
    assert.equal(loose(), 4);
    assert.deepEqual(await h.sweep(90), { dropped: 0, removed: 0 });
    assert.equal(loose(), 0, 'packed');
    const list = await h.list(s.root, 'a.txt');
    assert.equal(list.length, 4);
    assert.match((await h.content(s.root, list[3]!.id))!.data.toString(), / 0\n$/);
  } finally { await s.cleanup(); }
});

test('usage: the size per folder and in total', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'a.txt': 'a'.repeat(5000) });
    await s.h.snapshot(s.root, ['a.txt'], { kind: 'user' }, 'save');
    const u = await s.h.usage();
    assert.equal(u.folders.length, 1);
    assert.equal(u.folders[0]!.path, s.root);
    assert.equal(u.folders[0]!.versions, 1);
    assert.ok(u.bytes > 0 && u.bytes === u.folders[0]!.bytes);
  } finally { await s.cleanup(); }
});

test('a version is read as Files reads a file: text, or how its bytes are shown', () => {
  const t = describeVersion('a.md', Buffer.from('# Hola\n'), 2 * 1024 * 1024, 50 * 1024 * 1024);
  assert.equal(t.text, '# Hola\n');
  assert.equal(t.binary, false);
  const png = describeVersion('x.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), 2 * 1024 * 1024, 50 * 1024 * 1024);
  assert.equal(png.preview, 'image');
  assert.equal(png.binary, true);
});

test('before a tool: an edit outside the folder and a command with 300 path-like words keep nothing, quickly; «cd sub &&» and a Makefile are found', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'sub/Makefile': 'all:\n\techo hi\n', 'sub/notas.md': 'notas\n' });
    const fh = new FileHistory({ store: s.h, on: () => true, session: () => ({ cwd: s.root, name: 'x' }), days: () => 90 });
    await fh.beforeTool('s1', 'Edit', { file_path: '/etc/hosts', old_string: 'a', new_string: 'b' });
    const words = Array.from({ length: 300 }, (_, i) => `dir${i}/file${i}.txt`).join(' ');
    const t0 = Date.now();
    await fh.beforeTool('s1', 'Bash', { command: `cat ${words}` });
    assert.ok(Date.now() - t0 < 2000, 'bounded');
    assert.deepEqual(await s.h.held(s.root), []);
    assert.equal(existsSync(join(s.home, History.keyOf(s.root))), false, 'nothing kept, nothing made');
    await fh.beforeTool('s1', 'Bash', { command: 'cd sub && make -f Makefile && sed -i s/a/b/ notas.md' });
    assert.deepEqual((await s.h.held(s.root)).sort(), ['sub/Makefile', 'sub/notas.md']);
    assert.deepEqual(namesWithoutExtension('docker build -f ops/Dockerfile . && cat README'), ['ops/Dockerfile', 'README']);
  } finally { await s.cleanup(); }
});

test('before a tool, by the neutral view: Edit, Write, MultiEdit, NotebookEdit and Bash keep exactly what they kept by name', async () => {
  const cases: [string, Record<string, unknown>][] = [
    ['Edit', { file_path: 'a.md', old_string: 'a', new_string: 'b' }],
    ['Write', { file_path: 'b.md', content: 'x' }],
    ['MultiEdit', { file_path: 'c.md', edits: [{ old_string: 'a', new_string: 'b' }] }],
    ['NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'x' }],
    ['Bash', { command: 'cd sub && sed -i s/a/b/ notas.md' }],
    ['Read', { file_path: 'a.md' }],
  ];
  const held: Record<string, string[][]> = {};
  for (const withView of [false, true]) {
    for (const [name, rel] of cases) {
      const s = await setup();
      try {
        await put(s.root, { 'a.md': 'a\n', 'b.md': 'b\n', 'c.md': 'c\n', 'n.ipynb': '{}', 'sub/notas.md': 'n\n' });
        const input = Object.fromEntries(Object.entries(rel).map(([k, v]) => [k, (k === 'file_path' || k === 'notebook_path') ? join(s.root, String(v)) : v]));
        const fh = new FileHistory({ store: s.h, on: () => true, session: () => ({ cwd: s.root, name: 'x' }), days: () => 90 });
        await fh.beforeTool('s1', name, input, withView ? claudeToolCall(name, input) : undefined);
        (held[name] ??= []).push((await s.h.held(s.root)).sort());
      } finally { await s.cleanup(); }
    }
  }
  for (const [name] of cases) assert.deepEqual(held[name]![1], held[name]![0], name);
  // Each one keeps its own file, by name and by view alike (never two empty answers that agree).
  assert.deepEqual(held.Edit![0], ['a.md']);
  assert.deepEqual(held.Write![0], ['b.md']);
  assert.deepEqual(held.MultiEdit![0], ['c.md']);
  assert.deepEqual(held.NotebookEdit![0], ['n.ipynb']);
  assert.deepEqual(held.Bash![0], ['sub/notas.md']);
  assert.deepEqual(held.Read![0], [], 'a read keeps nothing');
});

test('before a deletion or a move (ACP\'s kinds), the file as it was is kept', async () => {
  const s = await setup();
  try {
    await put(s.root, { 'gone.md': 'x\n' });
    const fh = new FileHistory({ store: s.h, on: () => true, session: () => ({ cwd: s.root, name: 'x' }), days: () => 90 });
    await fh.beforeTool('s1', 'delete', {}, { kind: 'delete', title: 'delete', locations: [{ path: join(s.root, 'gone.md') }] });
    assert.deepEqual(await s.h.held(s.root), ['gone.md']);
  } finally { await s.cleanup(); }
});

test('before a tool, Historial says which files it could not keep; nothing when it is off', async () => {
  const s = await setup({ maxFile: 10 });
  try {
    await put(s.root, { 'small.md': 'x\n', 'big.md': 'y'.repeat(50) });
    const fh = new FileHistory({ store: s.h, on: () => true, session: () => ({ cwd: s.root, name: 'x' }), days: () => 90 });
    const r = await fh.beforeTool('s1', 'edit', {}, { kind: 'edit', title: 'edit', locations: [{ path: join(s.root, 'small.md') }, { path: join(s.root, 'big.md') }] });
    assert.deepEqual(r, { missed: [{ path: 'big.md', why: 'too-big' }] }, 'too big: no version');
    const again = await fh.beforeTool('s1', 'edit', {}, { kind: 'edit', title: 'edit', locations: [{ path: join(s.root, 'small.md') }] });
    assert.deepEqual(again, { missed: [] }, 'held from before: it has its version');
    const fresh = await fh.beforeTool('s1', 'edit', {}, { kind: 'edit', title: 'edit', locations: [{ path: join(s.root, 'new.md') }] });
    assert.deepEqual(fresh, { missed: [] }, 'a new file has no version to keep');
    const off = new FileHistory({ store: s.h, on: () => false, session: () => ({ cwd: s.root, name: 'x' }), days: () => 90 });
    assert.equal(await off.beforeTool('s1', 'edit', {}, { kind: 'edit', title: 'edit', locations: [{ path: join(s.root, 'big.md') }] }), undefined);
  } finally { await s.cleanup(); }
});

// What Historial never keeps on purpose (temporary files, dependencies, what git ignores) is
// not a problem to warn about; what it could not keep (outside the folder, forbidden, too big, too
// late) is, once per session and reason, not once per file and edit.
test('before a tool, only what matters is said, once per session and reason', async () => {
  const s = await setup({ maxFile: 10 });
  try {
    await put(s.root, {
      '.battuta-tmp/scratch.mjs': 'x\n', 'node_modules/pkg/index.js': 'x\n', 'dist/app.js': 'x\n', 'build.log': 'x\n',
      'big.md': 'y'.repeat(50), 'other-big.md': 'z'.repeat(50), '.gitignore': 'local.json\n', 'local.json': 'x\n',
    });
    const fh = new FileHistory({ store: s.h, on: () => true, session: () => ({ cwd: s.root, name: 'x' }), days: () => 90 });
    const edit = (sid: string, files: string[], unchecked?: string[]) => fh.beforeTool(sid, 'edit', {}, { kind: 'edit', title: 'edit', locations: files.map((f) => ({ path: join(s.root, f) })) }, unchecked);
    for (const f of ['.battuta-tmp/scratch.mjs', 'node_modules/pkg/index.js', 'dist/app.js', 'build.log', 'local.json']) {
      assert.deepEqual(await edit('s1', [f]), { missed: [] }, `${f}: never kept on purpose, nothing to say`);
    }
    assert.deepEqual(await edit('s1', ['big.md']), { missed: [{ path: 'big.md', why: 'too-big' }] }, 'too big: said');
    assert.deepEqual(await edit('s1', ['other-big.md']), { missed: [] }, 'too big again in the same session: said once');
    assert.deepEqual(await edit('s2', ['other-big.md']), { missed: [{ path: 'other-big.md', why: 'too-big' }] }, 'another session: said to it too');
    // Left out by the checks before Historial was asked (an engine's own filter): outside the folder.
    const elsewhere = join(s.root, '..', 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    const outside = join(elsewhere, 'notes.md');
    const more = join(elsewhere, 'more.md');
    await writeFile(outside, 'x\n');
    await writeFile(more, 'x\n');
    assert.deepEqual(await edit('s1', [], [outside]), { missed: [{ path: outside, why: 'outside' }] }, 'outside the folder, one that was already there: said');
    assert.deepEqual(await edit('s1', [], [more]), { missed: [] }, 'outside again: said once');
    assert.deepEqual(await edit('s3', [], [join(s.root, '.git', 'config')]), { missed: [] }, 'git\'s own folder: a tool folder, nothing to say');
  } finally { await s.cleanup(); }
});

test('before a tool, a passing file made by the session or in the system temp is not said', async () => {
  const s = await setup();
  try {
    const elsewhere = join(s.root, '..', 'passing');
    const tmp = join(s.root, '..', 'system-temp');
    await mkdir(elsewhere, { recursive: true });
    await mkdir(tmp, { recursive: true });
    const fh = new FileHistory({ store: s.h, on: () => true, session: () => ({ cwd: s.root, name: 'x', projectPath: s.root, temp: tmp }), days: () => 90 });
    const edit = (sid: string, path: string) => fh.beforeTool(sid, 'edit', {}, { kind: 'edit', title: 'edit', locations: [{ path }] });
    // A file the session makes outside its project: silent from its first write on.
    const script = join(elsewhere, 'measure.mjs');
    assert.deepEqual(await edit('s1', script), { missed: [] }, 'it was not there: the session makes it');
    await writeFile(script, 'x\n');
    assert.deepEqual(await edit('s1', script), { missed: [] }, 'made by it: nothing of the person\'s');
    // One that was already there, the person's: said.
    const mine = join(elsewhere, 'mine.md');
    await writeFile(mine, 'x\n');
    assert.deepEqual(await edit('s2', mine), { missed: [{ path: mine, why: 'outside' }] });
    // The system's temporary folder: silent, it was there or not.
    const scratch = join(tmp, 'scratch.md');
    await writeFile(scratch, 'x\n');
    assert.deepEqual(await edit('s3', scratch), { missed: [] });
    // What one session made is not another's: the other is told.
    assert.deepEqual(await edit('s4', script), { missed: [{ path: script, why: 'outside' }] });
  } finally { await s.cleanup(); }
});

test('a file that exists but cannot be looked at is the person\'s: it is said, never taken as made by the session', { skip: process.platform === 'win32' ? 'Windows has no POSIX permission bits: chmod cannot refuse a folder there' : process.getuid?.() === 0 ? 'root reads everything' : false }, async () => {
  const s = await setup();
  const lockedDir = join(s.root, '..', 'locked');
  const locked = join(lockedDir, 'mine.md');
  try {
    await mkdir(lockedDir, { recursive: true });
    await writeFile(locked, 'x\n');
    await chmod(lockedDir, 0o000);
    const fh = new FileHistory({ store: s.h, on: () => true, session: () => ({ cwd: s.root, name: 'x', projectPath: s.root }), days: () => 90 });
    // Left out by the checks, and named by the tool: neither is «made by the session» because lstat
    // was refused; both are the person's file and are said.
    assert.deepEqual(await fh.beforeTool('s1', 'edit', {}, { kind: 'edit', title: 'edit', locations: [] }, [locked]), { missed: [{ path: locked, why: 'outside' }] });
    assert.deepEqual(await fh.beforeTool('s2', 'edit', {}, { kind: 'edit', title: 'edit', locations: [{ path: locked }] }), { missed: [{ path: locked, why: 'outside' }] });
  } finally {
    await chmod(lockedDir, 0o755).catch(() => {});
    await s.cleanup();
  }
});

test('a folder\'s history erased for good: its versions and hidden repository go; another folder\'s stay', async () => {
  const s = await setup();
  try {
    const other = join(s.t.dir, 'otro');
    await mkdir(other, { recursive: true });
    const otherReal = await realpath(other);
    await put(s.root, { 'informe.md': 'Marcador-historial-inventado-6b2e\n' });
    await put(otherReal, { 'nota.md': 'se queda\n' });
    await s.h.snapshot(s.root, ['informe.md'], { kind: 'user' }, 'save');
    await s.h.snapshot(otherReal, ['nota.md'], { kind: 'user' }, 'save');
    assert.equal(existsSync(join(s.home, History.keyOf(s.root))), true);
    assert.equal(await eraseHistoryOf(s.home, s.root), true);
    assert.equal(existsSync(join(s.home, History.keyOf(s.root))), false);
    assert.equal(existsSync(join(s.home, History.keyOf(otherReal))), true);
    // Twice, or a folder with none: nothing to do, still true.
    assert.equal(await eraseHistoryOf(s.home, s.root), true);
  } finally { await s.cleanup(); }
});
