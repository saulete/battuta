import { realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../store.ts';
import { isInside, scanFolder, sha, type Finding } from './scan.ts';

/** How many answers about what a repository brings are kept per repository (its worktrees, its changes). */
const REPO_ANSWERS = 50;
const RecordSchema = z.object({
  folder: z.string(),
  hash: z.string(),
  trusted: z.boolean(),
  at: z.number().optional(),
  /**
   * The fingerprint rule the answer was given under. Absent in answers from before the files a
   * command runs entered the fingerprint; this version writes 2. Only those absent ones inherit.
   */
  rule: z.number().optional(),
});
const ReviewSchema = z.object({ folder: z.string(), hashes: z.array(z.string()) });
const FileSchema = z.object({
  version: z.literal(1),
  /** By the file's path: its fingerprint, whether it is trusted, and from which folder it was decided. */
  files: z.record(z.string(), RecordSchema),
  /** The update's one-time look at the folders already used is done. */
  migrated: z.boolean().default(false),
  /** Folders already used whose content Battuta cannot prove already ran: the one-time list. */
  review: z.array(ReviewSchema).default([]),
  /**
   * What a repository would run on a write of Battuta's (repo-runners.ts), by its common
   * git dir: each fingerprint the person was shown and their answer. Several, since its worktrees
   * may bring different hooks (a `.githooks/` per branch). Never Claude Code's settings.
   */
  repos: z.record(z.string(), z.array(z.object({ hash: z.string(), trusted: z.boolean(), at: z.number() }))).default({}),
  /**
   * The update's one-time step: the folders already trusted for their settings got their repository's
   * own trust, for what it brought then (a folder's yes no longer counts for git live). An older
   * version that rewrites the file drops it, and the step runs again, harmlessly.
   */
  reposFromFolders: z.boolean().default(false),
  /** Project connector definitions: the real file's fingerprint and when it was approved. */
  connectors: z.record(z.string(), z.object({ hash: z.string(), at: z.number() })).default({}),
});
type TrustFile = z.infer<typeof FileSchema>;

export interface TrustCheck {
  /** The session's folder, resolved. */
  folder: string;
  /** Every file that runs something (or cannot be read for sure). */
  files: Finding[];
  /** Those not trusted with their current content. */
  missing: Finding[];
  trusted: boolean;
  /** The person chose «No: abrir sin sus ajustes» for exactly this content. */
  decided?: 'untrusted';
  /** One fingerprint of the whole: what the start compares again right before the spawn. */
  fingerprint: string;
}

export interface FolderTrustDeps {
  /** This person's file (their data folder). */
  file: string;
  home: string;
  /** The worktree a folder is in, and the main folder it was made from. */
  worktreeOf?: (cwd: string) => Promise<{ root: string; main: string } | null>;
  now?: () => number;
  /**
   * A folder the person just trusted for its settings («Sí, confío», or the update's «en todos»): its
   * repository gets its own trust for what it brings now, recorded apart, so a hook that
   * appears later asks again and asking again for the folder leaves it.
   */
  onFolderTrusted?: (folder: string) => Promise<unknown>;
}

export class FolderTrust {
  private data: TrustFile = { version: 1, files: {}, migrated: false, review: [], repos: {}, reposFromFolders: false, connectors: {} };
  private readonly d: FolderTrustDeps;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(d: FolderTrustDeps) { this.d = d; }

  async load(): Promise<void> {
    this.data = await readJson(this.d.file, FileSchema, () => ({ version: 1 as const, files: {}, migrated: false, review: [], repos: {}, reposFromFolders: false, connectors: {} }));
  }

  /** One write at a time, in order. */
  private save(): Promise<void> {
    const next = this.chain.then(() => writeJsonAtomic(this.d.file, this.data, { mode: 0o600 }));
    this.chain = next.catch(() => {});
    return next;
  }

  private now(): number { return (this.d.now ?? Date.now)(); }

  /**
   * Where a saved answer from before scripts may pass into the new rule: the date the person
   * trusted it, when that answer is still the old rule's (no mark, its hash) and every script it
   * runs is readable and was last modified at or before that date. A record written by this
   * version, a missing date, an unreadable file or a newer script gives null: ask.
   */
  private inheritanceAt(f: Finding, saved: TrustFile['files'][string] | undefined): number | null {
    if (!saved?.trusted || saved.rule !== undefined || !f.legacyHash || saved.hash !== f.legacyHash) return null;
    if (saved.at === undefined) return null;
    const at = saved.at;
    if ((f.scripts ?? []).some((s) => !s.readable || s.mtimeMs > at)) return null;
    return at;
  }

  /**
   * The one-time inheritance of the rule that put the files a command runs into the fingerprint,
   * for one record and only on the check that meets it. A record trusted under the old rule takes
   * the new hash once, marked as this rule's; a later change asks as usual.
   */
  private adopt(f: Finding, key: string): boolean {
    const r = this.data.files[key];
    if (this.inheritanceAt(f, r) === null) return false;
    this.data.files[key] = { ...r!, hash: f.hash, rule: 2 };
    return true;
  }

  /**
   * A worktree's file inherits from the record of its main folder, into a record of its own: the
   * main record is only read (its hash and date), never written with the worktree's content and
   * scripts. An answer of the worktree's own, a «No» included, wins.
   */
  private adoptTwin(f: Finding, folder: string, key: string, main: string): boolean {
    if (this.data.files[key]) return false;
    const at = this.inheritanceAt(f, this.data.files[main]);
    if (at === null) return false;
    this.data.files[key] = { folder, hash: f.hash, trusted: true, at, rule: 2 };
    return true;
  }

  /** What the folder brings and whether all of it is trusted with its current content. */
  async check(cwd: string): Promise<TrustCheck> {
    const { folder, files } = await scanFolder(cwd, { home: this.d.home });
    const fingerprint = sha(files.map((f) => `${f.file}\n${f.hash}`).join('\n'));
    const wt = await this.d.worktreeOf?.(folder).catch(() => null) ?? null;
    const wtRoot = wt ? await realpath(wt.root).catch(() => wt.root) : null;
    const wtMain = wt ? await realpath(wt.main).catch(() => wt.main) : null;
    // A folder trusted before scripts entered the fingerprint inherits its content here, once per
    // record, without walking every folder at load: an unmounted one cannot block the start.
    let adopted = false;
    for (const f of files) {
      if (this.adopt(f, f.file)) adopted = true;
      // Its twins in the main checkout are read for the hash and the date, never written.
      if (wtRoot && wtMain && isInside(f.file, wtRoot)) {
        const mainKey = join(wtMain, relative(wtRoot, f.file));
        if (this.adoptTwin(f, folder, f.file, mainKey)) adopted = true;
      }
    }
    if (adopted) await this.save();
    const ok = (f: Finding, want: boolean) => {
      const r = this.data.files[f.file];
      if (r && r.hash === f.hash && r.trusted === want) return true;
      // A worktree's file with the same content as the trusted one in its main folder.
      if (want && wtRoot && wtMain && isInside(f.file, wtRoot)) {
        const twin = this.data.files[join(wtMain, relative(wtRoot, f.file))];
        if (twin && twin.trusted && twin.hash === f.hash) return true;
      }
      return false;
    };
    const missing = files.filter((f) => !ok(f, true));
    const decided = missing.length > 0 && missing.every((f) => ok(f, false)) ? 'untrusted' as const : undefined;
    return { folder, files, missing, trusted: missing.length === 0, ...(decided ? { decided } : {}), fingerprint };
  }

  /**
   * Whether a project's connector definition was approved with exactly this fingerprint. A file in a
   * worktree counts when its main folder has the same content approved.
   */
  async connectorTrusted(real: string, hash: string, cwd?: string): Promise<boolean> {
    const r = this.data.connectors[real];
    if (r && r.hash === hash) return true;
    if (!cwd) return false;
    const wt = await this.d.worktreeOf?.(cwd).catch(() => null) ?? null;
    if (!wt) return false;
    const [root, main] = await Promise.all([realpath(wt.root).catch(() => wt.root), realpath(wt.main).catch(() => wt.main)]);
    if (!isInside(real, root)) return false;
    const twin = this.data.connectors[join(main, relative(root, real))];
    return !!twin && twin.hash === hash;
  }

  /** The person approved this project connector definition, with exactly this fingerprint. */
  async decideConnector(real: string, hash: string): Promise<void> {
    this.data.connectors[real] = { hash, at: this.now() };
    await this.save();
  }

  /** The approval goes: the definition is asked about again. */
  async forgetConnector(real: string): Promise<void> {
    if (!Object.hasOwn(this.data.connectors, real)) return;
    delete this.data.connectors[real];
    await this.save();
  }

  /**
   * The person's answer for a folder, given with the fingerprints they were shown: if what is there
   * now is not exactly that, nothing is kept ('changed') and they are asked again.
   */
  async decide(cwd: string, trust: boolean, hashes: string[]): Promise<'ok' | 'changed'> {
    const c = await this.check(cwd);
    const shown = new Set(hashes);
    if (c.files.some((f) => !shown.has(f.hash))) return 'changed';
    const at = this.now();
    for (const f of c.files) {
      // «No: abrir sin sus ajustes» here never takes back a trust given elsewhere to this same content
      // (an .mcp.json in a parent folder that other folders share).
      const was = this.data.files[f.file];
      if (!trust && was?.trusted && was.hash === f.hash) continue;
      this.data.files[f.file] = { folder: c.folder, hash: f.hash, trusted: trust, at, rule: 2 };
    }
    this.data.review = this.data.review.filter((r) => r.folder !== c.folder);
    await this.save();
    if (trust) await this.d.onFolderTrusted?.(c.folder).catch(() => {});
    return 'ok';
  }

  /**
   * The person's answer for what a repository would run on a git write: only for exactly
   * this fingerprint. Trusted, or decided against (nothing is written); none when not asked.
   */
  repoDecision(repo: string, fingerprint: string): 'trusted' | 'untrusted' | null {
    const r = (this.data.repos[repo] ?? []).find((x) => x.hash === fingerprint);
    if (!r) return null;
    return r.trusted ? 'trusted' : 'untrusted';
  }

  /**
   * The person trusts this folder's settings now («Sí, confiar»), with their current content. Only
   * for the update's step (migrateRepos): a folder's yes reaches its repository as a recorded answer,
   * never live. A trust whose files changed since, or a folder that brings nothing, is not one.
   */
  async folderTrusted(folder: string): Promise<boolean> {
    if (!this.list().some((f) => f.folder === folder && f.trusted)) return false;
    const c = await this.check(folder).catch(() => null);
    return !!c && c.files.length > 0 && c.trusted;
  }

  /** The answer for one fingerprint of a repository; the others stay (the newest 50 are kept). */
  async decideRepo(repo: string, fingerprint: string, trust: boolean): Promise<void> {
    const rest = (this.data.repos[repo] ?? []).filter((x) => x.hash !== fingerprint);
    this.data.repos[repo] = [...rest, { hash: fingerprint, trusted: trust, at: this.now() }].slice(-REPO_ANSWERS);
    await this.save();
  }

  /**
   * The repositories decided, for Ajustes: by common git dir, the folder people know (the
   * main checkout: the dir without its `.git`), whether the latest answer trusts it, and when.
   */
  repoList(): { repo: string; folder: string; trusted: boolean; at: number }[] {
    const out: { repo: string; folder: string; trusted: boolean; at: number }[] = [];
    for (const [repo, answers] of Object.entries(this.data.repos)) {
      const last = [...answers].sort((a, b) => a.at - b.at).at(-1);
      if (!last) continue;
      out.push({ repo, folder: repo.replace(/[\\/]\.git[\\/]?$/, ''), trusted: last.trusted, at: last.at });
    }
    return out.sort((a, b) => a.folder.localeCompare(b.folder));
  }

  /** «Volver a preguntar» for a repository: every answer it had goes; its next git write asks again. */
  async forgetRepo(repo: string): Promise<void> {
    if (!Object.hasOwn(this.data.repos, repo)) return;
    delete this.data.repos[repo];
    await this.save();
  }

  /**
   * Once, on the update that records a folder's yes as its repository's own: each folder trusted now
   * for its settings is handed to `grant` (the caller records its repository's trust for what it brings
   * now, when the folder is that repository's top), a few at a time. Nobody loses a trust they had: when
   * one could not be told for sure ('failed': git did not answer, a folder not reachable now), the step
   * stays undone and runs again at the next start.
   */
  async migrateRepos(grant: (folder: string) => Promise<'granted' | 'skipped' | 'failed'>): Promise<void> {
    if (this.data.reposFromFolders) return;
    const folders = this.list().filter((f) => f.trusted).map((f) => f.folder);
    let failed = false;
    const next = async (): Promise<void> => {
      for (let folder = folders.shift(); folder !== undefined; folder = folders.shift()) {
        const ok = await this.folderTrusted(folder).catch(() => false);
        if (ok && await grant(folder).catch(() => 'failed' as const) === 'failed') failed = true;
      }
    };
    await Promise.all([next(), next(), next(), next()]);
    if (failed) return;
    this.data.reposFromFolders = true;
    await this.save();
  }

  /** The folders decided, for Ajustes: trusted or opened without their settings, with when. */
  list(): { folder: string; trusted: boolean; at: number; files: string[] }[] {
    const by = new Map<string, { folder: string; trusted: boolean; at: number; files: string[] }>();
    for (const [file, r] of Object.entries(this.data.files)) {
      const e = by.get(r.folder) ?? { folder: r.folder, trusted: r.trusted, at: r.at ?? 0, files: [] };
      e.files.push(file);
      e.trusted &&= r.trusted;
      e.at = Math.max(e.at, r.at ?? 0);
      by.set(r.folder, e);
    }
    return [...by.values()].sort((a, b) => a.folder.localeCompare(b.folder));
  }

  /** «Volver a preguntar» in Ajustes: the folder's decision goes; it is asked again. */
  async remove(folder: string): Promise<void> {
    for (const [file, r] of Object.entries(this.data.files)) if (r.folder === folder) delete this.data.files[file];
    for (const file of Object.keys(this.data.connectors)) if (isInside(file, folder)) delete this.data.connectors[file];
    await this.save();
  }

  /**
   * Once, on the update that brings folder trust: the folders that already have Battuta sessions. One is
   * trusted with its current content only if all of it already ran there: every file changed (the
   * later of mtime and ctime) before its last session started, none is a link or unreadable, and its
   * settings files are in the folder itself (Claude Code reads hooks only there; an .mcp.json and the
   * commands, agents and skills it reads from parents too). The others wait in a list shown once.
   */
  async migrate(sessions: { cwd: string; createdAt: number }[]): Promise<void> {
    if (this.data.migrated) return;
    const last = new Map<string, number>();
    for (const s of sessions) {
      const real = await realpath(s.cwd).catch(() => null);
      if (real) last.set(real, Math.max(last.get(real) ?? 0, s.createdAt));
    }
    const at = this.now();
    for (const [folder, started] of last) {
      const c = await this.check(folder).catch(() => null);
      if (!c || c.trusted) continue;
      const ran = (f: Finding) => !f.unreadable && f.mtimeMs < started && (f.kind === 'mcp' || f.kind === 'extra' || dirname(dirname(f.file)) === c.folder);
      if (c.missing.every(ran)) for (const f of c.missing) this.data.files[f.file] = { folder: c.folder, hash: f.hash, trusted: true, at, rule: 2 };
      else if (!this.data.review.some((r) => r.folder === c.folder)) this.data.review.push({ folder: c.folder, hashes: c.missing.map((f) => f.hash) });
    }
    this.data.migrated = true;
    await this.save();
  }

  /** The one-time list of folders already used, still waiting. */
  review(): { folder: string; hashes: string[] }[] { return this.data.review.map((r) => ({ ...r })); }

  /** «Sí, confío en todos»: each listed folder, only with the content it was listed with. */
  async reviewAll(): Promise<{ trusted: string[]; changed: string[] }> {
    const trusted: string[] = [];
    const changed: string[] = [];
    for (const r of this.data.review) {
      const c = await this.check(r.folder).catch(() => null);
      const listed = new Set(r.hashes);
      if (!c || c.missing.some((f) => !listed.has(f.hash))) { changed.push(r.folder); continue; }
      const at = this.now();
      for (const f of c.missing) this.data.files[f.file] = { folder: c.folder, hash: f.hash, trusted: true, at, rule: 2 };
      trusted.push(r.folder);
    }
    this.data.review = [];
    await this.save();
    for (const folder of trusted) await this.d.onFolderTrusted?.(folder).catch(() => {});
    return { trusted, changed };
  }

  /** «Preguntarme en cada uno»: the list goes; each folder is asked when it is opened. */
  async reviewOneByOne(): Promise<void> {
    this.data.review = [];
    await this.save();
  }
}
