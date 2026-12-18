import { push, type PushResult } from '../system/git-ops.ts';
import { entriesOf } from '../system/git-head.ts';
import { repoRunners, repoTrusted, type RepoTrustSource } from '../system/repo-runners.ts';

/**
 * «Subir», the one push of every button that shows it (the version-control panel, and «Subir» after
 * «Juntar con main»). In a repository its person trusts, as git does, with its hooks: with a
 * pre-push hook (a check that may take long) it goes on in the background, one at a time per
 * repository, and its state says it is going on and then how it ended (kept an hour). Without trust,
 * as before: at once, with nothing of the repository's. Lost on a restart of Battuta.
 */
export type PushJob = { state: 'running'; since: number } | { state: 'done'; ok: boolean; error?: string; detail?: string; at: number };

/** What a route answers: 200 pushed, 202 started in the background (with its start), 409 why not. */
export interface PushAnswer { status: 200 | 202 | 409; body: Record<string, unknown> }

const DONE_KEPT_MS = 60 * 60_000;
const tail = (err: string, n = 6) => err.trim().split('\n').slice(-n).join('\n');
/** Why a push failed, for the page: the reason it brings, Battuta's own, or git's words. */
const failure = (r: PushResult) => r.why ?? (r.err === 'no-remote' || r.err === 'no-branch' || r.err === 'not-a-repo' ? r.err : 'git');

export class PushJobs {
  private readonly jobs = new Map<string, PushJob>();
  private readonly now: () => number;
  private readonly gitEnv: (() => Record<string, string>) | undefined;

  constructor(o: { now?: () => number; gitEnv?: () => Record<string, string> } = {}) {
    this.now = o.now ?? Date.now;
    this.gitEnv = o.gitEnv;
  }

  /** The repository's own key: its checkout's top, the same from any panel or button. */
  private async keyOf(root: string): Promise<string> {
    return (await repoRunners(root).catch(() => null))?.top ?? root;
  }

  /** Going on, or how the last one ended (for an hour); null otherwise. */
  async view(root: string): Promise<PushJob | null> {
    const key = await this.keyOf(root);
    const j = this.jobs.get(key);
    if (j?.state === 'done' && this.now() - j.at > DONE_KEPT_MS) { this.jobs.delete(key); return null; }
    return j ?? null;
  }

  /** «Subir» in `root`: trusted with its hooks, else as before. */
  async push(root: string, trust: RepoTrustSource | undefined): Promise<PushAnswer> {
    const personEnv = this.gitEnv?.();
    const personConfig = personEnv ? entriesOf(personEnv) : undefined;
    const git = { ...(personConfig ? { personConfig } : {}), ...(personEnv?.GH_CONFIG_DIR ? { ghDir: personEnv.GH_CONFIG_DIR } : {}) };
    if (!trust || !await repoTrusted(root, trust)) return this.answer(await push(root, git));
    const runners = await repoRunners(root).catch(() => null);
    const key = runners?.top ?? root;
    if (this.jobs.get(key)?.state === 'running') return { status: 409, body: { error: 'pushing' } };
    // No pre-push hook: nothing that may take long, so at once (its other hooks still run).
    if (!runners?.items.some((i) => i.kind === 'hook' && i.name === 'pre-push')) return this.answer(await push(root, { hooks: true, ...git }));
    // Checked and claimed with nothing awaited between: two «Subir» at once never both start.
    const since = this.now();
    this.jobs.set(key, { state: 'running', since });
    void push(root, { hooks: true, ...git }).catch((e: unknown): PushResult => ({ ok: false, out: '', err: e instanceof Error ? e.message : String(e) })).then((r) => {
      const at = this.now();
      if (r.ok) { this.jobs.set(key, { state: 'done', ok: true, at }); return; }
      // A hook that said no: more of its own words, for the page.
      const why = failure(r);
      this.jobs.set(key, { state: 'done', ok: false, error: why, detail: tail(r.err, why === 'hook-refused' ? 12 : 6), at });
    });
    return { status: 202, body: { started: true, since } };
  }

  private answer(r: PushResult): PushAnswer {
    return r.ok ? { status: 200, body: { out: r.out } } : { status: 409, body: { error: failure(r), detail: tail(r.err) } };
  }
}
