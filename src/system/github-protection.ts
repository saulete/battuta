import { which, run } from './exec.ts';
import { gitIn } from './git-ops.ts';

/**
 * Whether the repo's main branch on GitHub only takes pull requests (spec 6): then «Juntar con
 * main» would make a local merge that GitHub refuses on push, and Battuta offers «Pedir que lo junte»
 * instead. Read with `gh`, when it is there and signed in. Anything unreadable (no GitHub remote, no
 * `gh`, a private repo whose plan hides its rules) is «unknown» and nothing changes.
 */

const NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

/** owner/repo of a GitHub remote URL (https, scp-like or ssh), or null. */
export function githubSlug(url: string): { owner: string; repo: string } | null {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com(?::\d+)?\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m || !NAME.test(m[1]!) || !NAME.test(m[2]!)) return null;
  return { owner: m[1]!, repo: m[2]! };
}

/** Rule types that make a direct push of a local merge fail (rulesets, «rules for a branch»). */
const BLOCKING = new Set(['pull_request', 'required_status_checks', 'required_linear_history', 'required_signatures', 'required_deployments', 'merge_queue', 'update', 'code_scanning', 'workflows']);

type BranchInfo = { protected?: boolean; protection?: { enabled?: boolean } } | null;
type Rules = { type?: string }[] | null;

/** Rules that refuse the push, or classic branch protection (its details need admin rights: counted as refusing). */
export function needsPullRequest(branch: BranchInfo, rules: Rules): boolean {
  if (Array.isArray(rules) && rules.some((r) => typeof r?.type === 'string' && BLOCKING.has(r.type))) return true;
  return branch?.protection?.enabled === true;
}

export interface ProtectionDeps {
  remoteUrl: (repo: string) => Promise<string | null>;
  /** `gh api <path>` parsed, or null on any failure. */
  api: (path: string) => Promise<unknown>;
  now?: () => number;
  ttlMs?: number;
}

/** A cached check (10 minutes per repo and branch: the worktree list is read often). */
export function createMainProtection(d: ProtectionDeps): (repo: string, branch: string) => Promise<boolean> {
  const ttl = d.ttlMs ?? 10 * 60_000;
  const now = d.now ?? Date.now;
  const cache = new Map<string, { at: number; value: Promise<boolean> }>();
  return async (repo, branch) => {
    const b = branch.replace(/^origin\//, '');
    const key = `${repo}\0${b}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttl) return hit.value;
    const value = (async () => {
      const url = await d.remoteUrl(repo);
      const slug = url ? githubSlug(url) : null;
      if (!slug || !/^[A-Za-z0-9._/-]{1,200}$/.test(b)) return false;
      const base = `repos/${slug.owner}/${slug.repo}`;
      const ref = b.split('/').map(encodeURIComponent).join('/');
      const [info, rules] = await Promise.all([d.api(`${base}/branches/${ref}`), d.api(`${base}/rules/branches/${ref}`)]);
      return needsPullRequest(info as BranchInfo, Array.isArray(rules) ? (rules as Rules) : null);
    })().catch(() => false);
    cache.set(key, { at: now(), value });
    return value;
  };
}

/** The real one: `git remote get-url origin` and `gh api`, no shell, short timeouts. */
export function githubMainProtection(): (repo: string, branch: string) => Promise<boolean> {
  let gh: Promise<string | null> | null = null;
  return createMainProtection({
    remoteUrl: async (repo) => {
      const r = await gitIn(repo, ['remote', 'get-url', 'origin'], 5000);
      return r.ok ? r.out.trim() : null;
    },
    api: async (path) => {
      const bin = await (gh ??= which('gh'));
      if (!bin) return null;
      const out = await run(bin, ['api', '--method', 'GET', path], { timeoutMs: 8000 });
      if (!out) return null;
      try { return JSON.parse(out) as unknown; } catch { return null; }
    },
  });
}
