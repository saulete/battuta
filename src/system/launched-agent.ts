import type { Readable, Writable } from 'node:stream';
import type { AgentHandle } from '../core/tenancy.ts';
import { redactSecrets } from '../shared/agent-secrets.ts';
import { redactDetail } from '../shared/startup.ts';

/**
 * An assistant a launcher started, as the core uses it: the same shape as one the core
 * starts itself (its input and output, a stop, its end, its last error lines). Trusted no further than
 * needed: its reference must be opaque; a stop is TERM with its input closed, then KILL; one that never
 * says it ended is taken for dead `deadMs` after the kill (10 s), and that is said; its error output
 * never shows a key.
 */
export interface LaunchedAgent {
  stdin: Writable;
  stdout: Readable;
  ref: string;
  pid: number | undefined;
  exited: Promise<{ code: number | null; signal: string | null }>;
  kill(graceMs?: number): Promise<void>;
  stderrTail(): string;
}

const REF = /^[A-Za-z0-9._:-]{1,128}$/;
/** A known key's prefix (a container's id, a long hex run, is fine). */
const KEYLIKE = /(?:^|[^A-Za-z0-9])(?:sk-|AIza|ghp_|github_pat_|xox[bp]-)/;
const TAIL = 4000;

export function wrapLaunched(h: AgentHandle, o: { secrets: readonly string[]; deadMs?: number; onLost?: (ref: string) => void }): LaunchedAgent {
  if (typeof h.ref !== 'string' || !REF.test(h.ref) || KEYLIKE.test(h.ref) || o.secrets.some((k) => k.length >= 8 && h.ref.includes(k))) throw new Error('launcher-ref: the launcher gave a reference that is not opaque');
  // Kept twice as long as shown: a key across the cut is taken out before the cut.
  let tail = '';
  h.stderr?.on('data', (d: Buffer | string) => { tail = (tail + d.toString()).slice(-2 * TAIL); });
  h.stderr?.on('error', () => {});
  h.stdin.on('error', () => {});
  let lostTimer: NodeJS.Timeout | null = null;
  let done = false;
  let resolveLost!: (v: { code: number | null; signal: string | null }) => void;
  const lost = new Promise<{ code: number | null; signal: string | null }>((r) => { resolveLost = r; });
  const exited = Promise.race([h.exited.then((v) => { done = true; return v; }), lost]);
  return {
    stdin: h.stdin, stdout: h.stdout, ref: h.ref, pid: h.pid, exited,
    kill: async (graceMs = 10_000) => {
      if (done) return;
      try { h.kill('SIGTERM'); } catch { /* the launcher's own */ }
      h.stdin.end();
      const settled = await Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), graceMs))]);
      if (!settled) { try { h.kill('SIGKILL'); } catch { /* the launcher's own */ } }
      // A launcher that never says its assistant ended: taken for dead `deadMs` after the KILL, so its
      // place frees (and it is said).
      lostTimer ??= setTimeout(() => { if (!done) { done = true; o.onLost?.(h.ref); resolveLost({ code: null, signal: 'lost' }); } }, o.deadMs ?? 10_000);
      lostTimer.unref?.();
      await exited;
      clearTimeout(lostTimer);
    },
    stderrTail: () => redactDetail(redactSecrets(tail, o.secrets)).slice(-TAIL),
  };
}
