/**
 * Publishing a version of Battuta by hand (docs/releasing.md): the signing key's file and the
 * package. Used by scripts/release-key.ts and scripts/release.ts, which add the terminal.
 *
 * The private key lives in a file of its own format, never inside the repository: the PKCS8 of
 * Node's own `export({ cipher, passphrase })` derives its key with PBKDF2 and 2048 rounds, far too
 * cheap. Here: scrypt with N=2^20, r=8 (about 1 GiB and some 30 s per try), AES-256-GCM, and the
 * header (public key, parameters) as authenticated data. The decrypted key exists only in memory.
 */
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, randomBytes, scryptSync, type KeyObject } from 'node:crypto';
import { createReadStream, createWriteStream, lstatSync, realpathSync, statSync } from 'node:fs';
import { dropLocalGitEnv } from './git-local-env.ts';
import { lstat, mkdir, open, readdir, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix, relative, resolve, isAbsolute } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import { createGzip } from 'node:zlib';
import { z } from 'zod';
import { finderLeftover, treeHash, type TreeEntry } from '../src/system/release-tree.ts';
import { notRedistributed, externalFromLock } from '../src/system/release-external.ts';
import {
  keyOf, signManifest, signatureFile, verifyManifest, isBareFileName, ManifestSchema, parseVersion, LAYOUT, MANIFEST_MAX_BYTES,
  type Artifact, type Manifest, type ReleaseKey,
} from '../src/system/release-manifest.ts';

// --- The key file -------------------------------------------------------------------------------

export const KDF = { N: 2 ** 20, r: 8, p: 1 } as const;
export interface Kdf { N: number; r: number; p: number }

export interface KeyFile {
  format: 1;
  kind: 'battuta-release-key';
  keyId: string;
  publicKey: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  cipher: 'aes-256-gcm';
  iv: string;
  tag: string;
  data: string;
}

const MIN_PASSPHRASE = 24;

/** Why a passphrase is not long enough, or null. */
export function passphraseProblem(p: string): string | null {
  const chars = [...p.trim()];
  if (chars.length < MIN_PASSPHRASE) return `at least ${MIN_PASSPHRASE} characters (a sentence of several words)`;
  if (new Set(chars).size < 8) return 'more varied: at least 8 different characters';
  return null;
}

const derive = (passphrase: string, salt: Buffer, k: Kdf): Buffer =>
  scryptSync(passphrase.normalize('NFC'), salt, 32, { N: k.N, r: k.r, p: k.p, maxmem: 256 * k.N * k.r });

/** The authenticated header: changing any of it (another public key passed off) breaks the decryption. */
const aad = (f: Omit<KeyFile, 'iv' | 'tag' | 'data'>) => Buffer.from(JSON.stringify([f.format, f.kind, f.keyId, f.publicKey, f.kdf.name, f.kdf.N, f.kdf.r, f.kdf.p, f.kdf.salt, f.cipher]));

export function encryptKey(privateKey: KeyObject, passphrase: string, kdf: Kdf = KDF): KeyFile {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('release-key: not an Ed25519 key');
  const pub = keyOf(createPublicKey(privateKey));
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const head = { format: 1 as const, kind: 'battuta-release-key' as const, keyId: pub.id, publicKey: pub.publicKey, kdf: { name: 'scrypt' as const, ...kdf, salt: salt.toString('base64') }, cipher: 'aes-256-gcm' as const };
  const key = derive(passphrase, salt, kdf);
  const der = privateKey.export({ format: 'der', type: 'pkcs8' });
  try {
    const c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(aad(head));
    const data = Buffer.concat([c.update(der), c.final()]);
    return { ...head, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
  } finally { key.fill(0); der.fill(0); }
}

/**
 * The private key, if the passphrase is right. `minN` is KDF.N: a key file re-encrypted with a cheaper
 * derivation is refused (tests pass a lower one to run fast).
 */
export function decryptKey(f: KeyFile, passphrase: string, minN: number = KDF.N): KeyObject {
  if (f.format !== 1 || f.kind !== 'battuta-release-key' || f.kdf?.name !== 'scrypt' || f.cipher !== 'aes-256-gcm') throw new Error('release-key: not a Battuta release key file');
  if (!(f.kdf.N >= minN && f.kdf.N <= 2 ** 22 && f.kdf.r >= 8 && f.kdf.r <= 32 && f.kdf.p >= 1 && f.kdf.p <= 4)) throw new Error('release-key: unexpected key derivation parameters (too cheap or too costly)');
  const key = derive(passphrase, Buffer.from(f.kdf.salt, 'base64'), f.kdf);
  let der: Buffer | null = null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(f.iv, 'base64'));
    d.setAAD(aad(f));
    d.setAuthTag(Buffer.from(f.tag, 'base64'));
    try { der = Buffer.concat([d.update(Buffer.from(f.data, 'base64')), d.final()]); } catch { throw new Error('release-key: wrong passphrase, or the file was changed'); }
    const priv = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    if (keyOf(createPublicKey(priv)).id !== f.keyId) throw new Error('release-key: wrong passphrase, or the file was changed');
    return priv;
  } finally { key.fill(0); der?.fill(0); }
}

const b64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(4096);
const KeyFileSchema = z.object({
  format: z.literal(1),
  kind: z.literal('battuta-release-key'),
  keyId: z.string().regex(/^[0-9a-f]{16}$/),
  publicKey: b64,
  kdf: z.object({ name: z.literal('scrypt'), N: z.number().int(), r: z.number().int(), p: z.number().int(), salt: b64 }).strict(),
  cipher: z.literal('aes-256-gcm'),
  iv: b64,
  tag: b64,
  data: b64,
}).strict();

export async function readKeyFile(path: string): Promise<KeyFile> {
  try { return KeyFileSchema.parse(JSON.parse(await readFile(path, 'utf8'))); } catch { throw new Error(`release-key: ${path} is not a Battuta release key file`); }
}

/**
 * A secret typed at an interactive terminal, without echo. Never from a pipe, an argument, a
 * variable or a file: without a terminal it refuses (an agent session has none).
 */
export async function readHidden(prompt: string, input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stderr): Promise<string> {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') {
    throw new Error('release: the passphrase is only read from an interactive terminal, typed by the person who publishes');
  }
  output.write(prompt);
  input.setRawMode(true);
  input.resume();
  return new Promise((resolveP, reject) => {
    let s = '';
    // An escape sequence (an arrow key, a function key) is dropped whole, not typed into the secret.
    let esc: '' | 'start' | 'csi' = '';
    const decoder = new StringDecoder('utf8');
    const done = () => {
      input.off('data', onData);
      process.off('SIGTERM', onTerm);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
    };
    const onTerm = () => { done(); reject(new Error('release: cancelled')); };
    const onData = (buf: Buffer) => {
      for (const ch of decoder.write(buf)) {
        if (esc === 'start') { esc = ch === '[' || ch === 'O' ? 'csi' : ''; continue; }
        if (esc === 'csi') { if (ch >= '@' && ch <= '~') esc = ''; continue; }
        if (ch === '\u001b') { esc = 'start'; continue; }
        if (ch === '\r' || ch === '\n') { done(); resolveP(s); return; }
        if (ch === '\u0003' || ch === '\u0004') { done(); reject(new Error('release: cancelled')); return; }
        if (ch === '\u007f' || ch === '\b') { s = [...s].slice(0, -1).join(''); continue; }
        if (ch >= ' ') s += ch;
      }
    };
    input.on('data', onData);
    process.once('SIGTERM', onTerm);
  });
}

/**
 * Whether a key file would land inside a repository, where it could be committed by mistake: this
 * one (its real path, whatever the case of the letters), or any git work tree at all (the main
 * checkout of a worktree, another clone). Nothing on the way has to exist; a link that leads nowhere
 * is refused as if it led inside (it could, once its target is made).
 */
export function insideRepo(path: string, repo: string): boolean {
  // The nearest part of the path that exists, with its links followed, and the rest appended: the
  // path itself when it exists (a link into the repository counts), else the folder it would go in,
  // however many of its folders are still to be made.
  const rest: string[] = [];
  let at = resolve(path);
  let real: string;
  for (;;) {
    try { real = realpathSync(at); break; } catch { /* not there, or a link to nowhere */ }
    try { if (lstatSync(at).isSymbolicLink()) return true; } catch { /* not there: one level up */ }
    const up = dirname(at);
    if (up === at) { real = at; break; }
    rest.unshift(basename(at));
    at = up;
  }
  const target = rest.length ? join(real, ...rest) : real;
  const fold = (p: string) => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = relative(fold(realpathSync(repo)), fold(target));
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return true;
  // Any git work tree at all, asked from the folder that exists (the main checkout of a worktree, a clone).
  let dir = real;
  try { if (!statSync(real).isDirectory()) dir = dirname(real); } catch { dir = dirname(real); }
  // Without the caller's GIT_DIR and the like, which would make git answer for another repository.
  const env = { ...process.env };
  dropLocalGitEnv(env);
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env }).trim() === 'true';
  } catch { return false; }
}

// --- The package --------------------------------------------------------------------------------

/** What goes in: a name in the package and either a folder on disk or the bytes of a small file. */
type Source = { name: string; dir: string } | { name: string; content: Buffer };

interface Entry { name: string; type: 'dir' | 'file' | 'link'; mode: number; size: number; path?: string; content?: Buffer; link?: string }

/** Finder's leftovers, never part of a version. */
const JUNK = finderLeftover;

/** The packed folders: their names in the package and their real place on disk. */
interface Top { name: string; real: string }

/** A package the version never carries, by its place in the package: `app/node_modules/<name>`. */
export function leftOut(path: string): boolean {
  const m = /^app\/node_modules\/((@[^/]+\/)?[^/]+)$/.exec(path);
  return !!m && notRedistributed(m[1]!);
}

/** The SDK anywhere else than where it is left out (a nested copy, another folder, a link to it): refused. */
const SDK_ANYWHERE = /@anthropic-ai\/claude-agent-sdk/i;

async function walk(root: string, name: string, out: Entry[], tops: Top[]): Promise<void> {
  if (SDK_ANYWHERE.test(name)) throw new Error(`release: ${name} is the Claude Agent SDK, which a distributed package never carries`);
  const st = await lstat(root);
  if (st.isSymbolicLink()) {
    const link = await readlink(root);
    let resolved = '';
    try { resolved = realpathSync(root); } catch { /* dangling: judged below */ }
    if (SDK_ANYWHERE.test(link) || /claude-agent-sdk/i.test(resolved)) throw new Error(`release: the link ${name} → ${link} leads to the Claude Agent SDK, which is left out`);
    // A link stays inside the package: relative, inside one of the packed folders both as written
    // and once resolved on disk (a link through another link is followed for real).
    const target = posix.normalize(posix.join(posix.dirname(name), link));
    const named = tops.some((t) => target === t.name || target.startsWith(`${t.name}/`));
    let real = '';
    try { real = realpathSync(root); } catch { throw new Error(`release: the link ${name} → ${link} leads nowhere`); }
    const there = !!real && tops.some((t) => real === t.real || real.startsWith(`${t.real}/`));
    if (isAbsolute(link) || link.includes('\\') || !named || !there) throw new Error(`release: the link ${name} → ${link} leads out of the package`);
    out.push({ name, type: 'link', mode: 0o755, size: 0, link });
  } else if (st.isDirectory()) {
    out.push({ name: `${name}/`, type: 'dir', mode: 0o755, size: 0 });
    for (const e of (await readdir(root)).sort()) if (!JUNK(e) && !leftOut(`${name}/${e}`)) await walk(join(root, e), `${name}/${e}`, out, tops);
  } else if (st.isFile()) {
    // A hard link is packed as a file of its own: the package holds no hard links.
    out.push({ name, type: 'file', mode: st.mode & 0o111 ? 0o755 : 0o644, size: st.size, path: root });
  } else {
    throw new Error(`release: ${name} is not a file, a folder or a link`);
  }
}

function octal(n: number, len: number): string { return n.toString(8).padStart(len - 1, '0') + '\0'; }

function pax(records: Record<string, string>, mtime: number): Buffer {
  let body = '';
  for (const [k, v] of Object.entries(records)) {
    const rest = ` ${k}=${v}\n`;
    let len = Buffer.byteLength(rest) + 1;
    while (String(len).length + Buffer.byteLength(rest) !== len) len = String(len).length + Buffer.byteLength(rest);
    body += `${len}${rest}`;
  }
  const data = Buffer.from(body);
  return Buffer.concat([header({ name: 'PaxHeader', type: 'x', mode: 0o644, size: data.length, mtime }), pad(data)]);
}

const pad = (b: Buffer) => (b.length % 512 ? Buffer.concat([b, Buffer.alloc(512 - (b.length % 512))]) : b);
const ascii = (s: string, max: number) => /^[\x20-\x7e]*$/.test(s) && Buffer.byteLength(s) <= max;

function header(h: { name: string; type: '0' | '2' | '5' | 'x'; mode: number; size: number; mtime: number; link?: string }): Buffer {
  const b = Buffer.alloc(512);
  b.write(h.name.slice(0, 100), 0, 100, 'utf8');
  b.write(octal(h.mode, 8), 100);
  b.write(octal(0, 8), 108);
  b.write(octal(0, 8), 116);
  b.write(octal(h.size, 12), 124);
  b.write(octal(h.mtime, 12), 136);
  b.write('        ', 148);
  b.write(h.type, 156);
  if (h.link) b.write(h.link.slice(0, 100), 157, 100, 'utf8');
  b.write('ustar\0', 257);
  b.write('00', 263);
  let sum = 0;
  for (const x of b) sum += x;
  b.write(octal(sum, 7) + ' ', 148);
  return b;
}

/**
 * A gzipped tar of `sources`, written by hand so that what goes in is decided here: owner 0, one
 * date, modes 755 or 644, no hard links, links that stay inside, long names in pax records. Returns
 * the hash of the tree it packed (release-tree.ts), from the very bytes written.
 */
export async function packTarGz(sources: Source[], out: string, mtime: number): Promise<{ tree: string; bytes: number; entries: number }> {
  const entries: Entry[] = [];
  const tops: Top[] = sources.filter((s): s is { name: string; dir: string } => 'dir' in s).map((s) => ({ name: s.name, real: realpathSync(s.dir) }));
  for (const s of sources) {
    if ('dir' in s) await walk(s.dir, s.name, entries, tops);
    else entries.push({ name: s.name, type: 'file', mode: 0o644, size: s.content.length, content: s.content });
  }
  const tree: TreeEntry[] = [];
  async function* blocks(): AsyncGenerator<Buffer> {
    for (const e of entries) {
      const records: Record<string, string> = {};
      if (!ascii(e.name, 100)) records.path = e.name;
      if (e.link && !ascii(e.link, 100)) records.linkpath = e.link;
      if (Object.keys(records).length) yield pax(records, mtime);
      yield header({ name: e.name, type: e.type === 'dir' ? '5' : e.type === 'link' ? '2' : '0', mode: e.mode, size: e.size, mtime, link: e.link });
      if (e.type === 'dir') { tree.push({ type: 'dir', path: e.name.replace(/\/$/, '') }); continue; }
      if (e.type === 'link') { tree.push({ type: 'link', path: e.name, link: e.link! }); continue; }
      const h = createHash('sha256');
      if (e.content) { h.update(e.content); yield pad(e.content); }
      else {
        let written = 0;
        for await (const chunk of createReadStream(e.path!)) { written += (chunk as Buffer).length; h.update(chunk as Buffer); yield chunk as Buffer; }
        if (written !== e.size) throw new Error(`release: ${e.name} changed while it was packed`);
        if (written % 512) yield Buffer.alloc(512 - (written % 512));
      }
      tree.push({ type: 'file', path: e.name, sha256: h.digest('hex') });
    }
    yield Buffer.alloc(1024);
  }
  await pipeline(Readable.from(blocks()), createGzip({ level: 9 }), createWriteStream(out, { mode: 0o644 }));
  return { tree: treeHash(tree), bytes: entries.reduce((n, e) => n + (e.type === 'file' ? e.size : 0), 0), entries: entries.length };
}

async function sha256(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

async function artifactOf(path: string, platform: Artifact['platform'], arch: Artifact['arch']): Promise<Artifact> {
  const fh = await open(path, 'r');
  try { return { platform, arch, file: basename(path), size: (await fh.stat()).size, sha256: await sha256(path) }; } finally { await fh.close(); }
}

// --- The release --------------------------------------------------------------------------------

export const NOTE_HEADINGS = {
  es: ['## Novedades', '## Datos', '## Contrato de extensión'],
  en: ['## What is new', '## Data', '## Extension contract'],
} as const;

export interface ReleaseOptions {
  repo: string;
  /** The built Battuta.app. */
  app: string;
  out: string;
  keyFile: string;
  /** The installer to list in the manifest (the .dmg), if any. */
  dmg?: string;
  minFrom?: string;
  /** The trusted keys (release-keys.ts); the signing key must be one of them. */
  keys: readonly ReleaseKey[];
  /** The passphrase, typed at the terminal (readHidden). */
  passphrase: () => Promise<string>;
  /** The git remote the tag and main must be on (origin). */
  remote?: string;
  /** Only for tests: the cheapest key derivation accepted (KDF.N otherwise). */
  minKdfN?: number;
  log?: (s: string) => void;
}

/** The id git gives a blob with these bytes (sha1, or sha256 in a repository of that format). */
function blobId(content: Buffer, oidLength: number): string {
  return createHash(oidLength === 64 ? 'sha256' : 'sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

/**
 * The app's `src/` is exactly the tag's: every file with the same bytes, nothing more. The package
 * ships the sources it runs, so this checks what packaged.json only declares.
 */
async function sameSources(repo: string, appSrc: string): Promise<void> {
  const listed = execFileSync('git', ['ls-tree', '-r', '-z', 'HEAD', '--', 'src'], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);
  const want = new Map<string, { mode: string; oid: string }>();
  for (const l of listed) {
    const [meta = '', path = ''] = l.split('\t');
    const [mode = '', , oid = ''] = meta.split(' ');
    want.set(path.slice('src/'.length), { mode, oid });
  }
  const have: string[] = [];
  const list = async (dir: string, rel: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (JUNK(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await list(join(dir, e.name), r);
      else have.push(r);
    }
  };
  await list(appSrc, '');
  for (const r of have) if (!want.has(r)) throw new Error(`release: the app has src/${r}, which the tag does not`);
  for (const [r, w] of want) {
    const p = join(appSrc, r);
    let content: Buffer;
    try { content = w.mode === '120000' ? Buffer.from(await readlink(p)) : await readFile(p); } catch { throw new Error(`release: the app lacks src/${r}`); }
    if (blobId(content, w.oid.length) !== w.oid) throw new Error(`release: the app's src/${r} differs from the tag's (built from changed sources?)`);
    if (w.mode === '100755' && !((await lstat(p)).mode & 0o100)) throw new Error(`release: the app's src/${r} lost its executable bit`);
  }
}

/** What the app's entry demands of a version (packaged.ts `usable`): present before anything is signed. */
async function requiredFiles(res: string): Promise<void> {
  for (const [rel, exec] of [['node/bin/node', true], ['app/src/main.ts', false], ['app/src/launcher.ts', false], ['app/packaged.json', false]] as const) {
    let st;
    try { st = await lstat(join(res, rel)); } catch { throw new Error(`release: the app lacks ${rel}`); }
    if (!st.isFile() || (exec && !(st.mode & 0o100))) throw new Error(`release: ${rel} in the app is not a ${exec ? 'runnable ' : ''}file`);
  }
}

/** The licence and its notices: every copy of Battuta carries them. */
const LEGAL_FILES = ['LICENSE', 'NOTICE'] as const;

/**
 * `dir` holds `LICENSE` and `NOTICE` byte for byte as the commit being published has them: the
 * AGPL asks for its text and notices with every copy conveyed (sections 4 and 5), and the section 7
 * permission of NOTICE only holds if it travels with the work. Plain files under exactly those names
 * (a case-insensitive disk would also find `License`). For the app's `app/` folder now, and for any
 * other package the project ships (installers) with its own folder.
 */
export async function legalFiles(repo: string, dir: string, what = 'the app'): Promise<void> {
  const listed = execFileSync('git', ['ls-tree', '-z', 'HEAD', '--', ...LEGAL_FILES], { cwd: repo, encoding: 'utf8' }).split('\0').filter(Boolean);
  const want = new Map<string, { mode: string; oid: string }>();
  for (const l of listed) {
    const [meta = '', path = ''] = l.split('\t');
    const [mode = '', , oid = ''] = meta.split(' ');
    want.set(path, { mode, oid });
  }
  let names: string[];
  try { names = await readdir(dir); } catch { names = []; }
  for (const f of LEGAL_FILES) {
    const w = want.get(f);
    if (!w) throw new Error(`release: the tag has no ${f}; every copy of Battuta carries it`);
    if (w.mode !== '100644' && w.mode !== '100755') throw new Error(`release: ${f} in the tag is not a plain file`);
    const why = 'the AGPL asks for the licence and its notices with every copy, and the section 7 permission only holds if it travels with the work';
    if (!names.includes(f)) throw new Error(`release: ${what} lacks ${f} (${why}); copy it from the root of the tag into ${dir}`);
    const p = join(dir, f);
    if (!(await lstat(p)).isFile()) throw new Error(`release: ${f} in ${what} is not a file`);
    if (blobId(await readFile(p), w.oid.length) !== w.oid) throw new Error(`release: ${what}'s ${f} differs from the tag's; copy it again from the root of the tag`);
  }
}

export interface ReleaseFiles { package: string; manifest: string; signature: string; notes: string; command: string[] }

const sh = (repo: string, ...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/**
 * Packs a built app into a signed release, in `out`, and returns the command that publishes it. It
 * never tags, never publishes and never touches a tag: the person makes the tag and runs the command.
 */
export async function buildRelease(o: ReleaseOptions): Promise<ReleaseFiles> {
  const log = o.log ?? ((s: string) => console.log(s));
  const pkg = JSON.parse(await readFile(join(o.repo, 'package.json'), 'utf8')) as { version?: string };
  const version = pkg.version ?? '';
  if (!parseVersion(version)) throw new Error(`release: package.json has no x.y.z version (${version})`);
  if (o.minFrom && !parseVersion(o.minFrom)) throw new Error(`release: --min-from is not a version (${o.minFrom})`);
  const tag = `v${version}`;

  // Provenance: exactly the tagged commit, with nothing changed.
  if (sh(o.repo, 'status', '--porcelain', '--untracked-files=normal')) throw new Error('release: the working tree is not clean');
  let tagged: string;
  try { tagged = sh(o.repo, 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`); } catch { throw new Error(`release: there is no tag ${tag}; make it by hand on the commit to publish`); }
  const head = sh(o.repo, 'rev-parse', 'HEAD');
  if (head !== tagged) throw new Error(`release: HEAD is not at ${tag}`);
  const mtime = Number(sh(o.repo, 'log', '-1', '--format=%ct', head));

  // The same tag on the remote, on a commit main already has there: what `gh release create
  // --verify-tag` publishes is what was checked here.
  const remote = o.remote ?? 'origin';
  let lines: string[];
  try { lines = sh(o.repo, 'ls-remote', '--tags', remote, `refs/tags/${tag}`, `refs/tags/${tag}^{}`).split('\n').filter(Boolean); } catch { throw new Error(`release: cannot read the tags of ${remote}`); }
  const remoteTag = (lines.find((l) => l.endsWith('^{}')) ?? lines[0] ?? '').split('\t')[0];
  if (!remoteTag) throw new Error(`release: ${tag} is not on ${remote}; push it first`);
  if (remoteTag !== head) throw new Error(`release: ${tag} on ${remote} is ${remoteTag}, not ${head}`);
  try { sh(o.repo, 'fetch', '-q', remote, 'main'); } catch { throw new Error(`release: cannot fetch main from ${remote}`); }
  try { sh(o.repo, 'merge-base', '--is-ancestor', head, 'FETCH_HEAD'); } catch { throw new Error(`release: ${tag} is not on ${remote}/main`); }

  if (o.keys.length < 2) throw new Error('release: release-keys.ts must hold two trusted keys (active and spare) before anything is published');
  if (new Set(o.keys.map((k) => k.id)).size !== o.keys.length) throw new Error('release: release-keys.ts lists the same key twice');

  const res = join(o.app, 'Contents', 'Resources');
  await requiredFiles(res);
  const built = JSON.parse(await readFile(join(res, 'app', 'packaged.json'), 'utf8')) as Record<string, unknown>;
  if (built.commit !== head) throw new Error(`release: the app was built from commit ${String(built.commit)}, not from ${tag} (${head})`);
  if (built.version !== version) throw new Error(`release: the app says version ${String(built.version)}, the tag ${version}`);
  if (built.layout !== LAYOUT) throw new Error(`release: the app has layout ${String(built.layout)}, this script packs layout ${LAYOUT}`);
  if (built.platform !== 'darwin' || built.arch !== 'arm64') throw new Error(`release: only darwin/arm64 is packed for now (the app is ${String(built.platform)}/${String(built.arch)} arch)`);
  await sameSources(o.repo, join(res, 'app', 'src'));
  await legalFiles(o.repo, join(res, 'app'));
  // What is left out of the package and fetched from npm at install: the app must have been
  // built with exactly the lock's versions of it, which the signed manifest names.
  const lock = JSON.parse(await readFile(join(o.repo, 'package-lock.json'), 'utf8')) as Parameters<typeof externalFromLock>[0];
  const npm = externalFromLock(lock, 'darwin', 'arm64');
  for (const x of npm) {
    let built: { version?: string };
    try { built = JSON.parse(await readFile(join(res, 'app', 'node_modules', x.name, 'package.json'), 'utf8')) as { version?: string }; } catch { throw new Error(`release: the app lacks ${x.name}`); }
    if (built.version !== x.version) throw new Error(`release: the app has ${x.name} ${String(built.version)}, package-lock.json ${x.version}`);
  }
  // The app is built with the SDK inside (it runs from it); an installer made from it would carry it
  // too. Until the installer leaves it out and fetches it, none is published.
  if (o.dmg) throw new Error('release: an installer cannot be published yet: it would carry the Claude Agent SDK');

  const notes = { es: '', en: '' };
  for (const lang of ['es', 'en'] as const) {
    notes[lang] = await readFile(join(o.repo, 'docs', 'releases', `${version}.${lang}.md`), 'utf8');
    for (const h of NOTE_HEADINGS[lang]) if (!notes[lang].split('\n').includes(h)) throw new Error(`release: docs/releases/${version}.${lang}.md has no «${h}» heading`);
  }
  // The manifest's size is known before packing (the rest is fixed-length): said now, not after the passphrase.
  const draft = Buffer.byteLength(JSON.stringify({ notes, commit: head, version, minFrom: o.minFrom ?? '' }, null, 2)) + 2048;
  if (draft > MANIFEST_MAX_BYTES) throw new Error(`release: the notes make the manifest larger than ${MANIFEST_MAX_BYTES} bytes; shorten them`);

  await mkdir(o.out, { recursive: true });
  const sigPath = join(o.out, 'release.json.sig');
  await rm(sigPath, { force: true });
  const pkgPath = join(o.out, `battuta-${version}-darwin-arm64.tar.gz`);
  log(`release: packing ${pkgPath}`);
  const packed = await packTarGz([
    { name: 'VERSION', content: Buffer.from(`${version}\n`) },
    { name: 'LAYOUT', content: Buffer.from(`${LAYOUT}\n`) },
    { name: 'node', dir: join(res, 'node') },
    { name: 'app', dir: join(res, 'app') },
  ], pkgPath, mtime);

  const manifest: Manifest = ManifestSchema.parse({
    product: 'battuta', format: 1, layout: LAYOUT, version, date: new Date().toISOString(), commit: head,
    ...(o.minFrom ? { minFrom: o.minFrom } : {}),
    notes,
    packages: [{ ...(await artifactOf(pkgPath, 'darwin', 'arm64')), tree: packed.tree, unpacked: { bytes: packed.bytes, entries: packed.entries }, npm }],
    ...(o.dmg ? { installers: [await artifactOf(o.dmg, 'darwin', 'arm64')] } : {}),
  });
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  const manifestPath = join(o.out, 'release.json');
  await writeFile(manifestPath, bytes);

  // The key, decrypted in memory only for this signature.
  if (bytes.length > MANIFEST_MAX_BYTES) throw new Error(`release: the manifest is larger than ${MANIFEST_MAX_BYTES} bytes`);
  const priv = decryptKey(await readKeyFile(o.keyFile), await o.passphrase(), o.minKdfN);
  const sig = signManifest(bytes, priv);
  if (!o.keys.some((k) => k.id === sig.keyId)) throw new Error(`release: the key ${sig.keyId} is not one of the trusted keys in release-keys.ts`);
  const sigText = signatureFile([sig]);
  if (!verifyManifest(bytes, Buffer.from(sigText), o.keys).ok) throw new Error('release: the signature does not verify');
  await writeFile(sigPath, sigText);

  const notesPath = join(o.out, 'release-notes.md');
  await writeFile(notesPath, `${notes.es.trim()}\n\n---\n\n${notes.en.trim()}\n`);
  const command = ['gh', 'release', 'create', tag, '--verify-tag', '--title', `Battuta ${version}`, '--notes-file', notesPath, pkgPath, manifestPath, sigPath, ...(o.dmg ? [o.dmg] : [])];
  return { package: pkgPath, manifest: manifestPath, signature: sigPath, notes: notesPath, command };
}
