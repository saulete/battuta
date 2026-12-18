/**
 * Shared passes for work that is asked often and costs much (the worktree list runs several git
 * programs per worktree): callers at the same time share it instead of each running its own.
 */

/**
 * One pass per key at a time. A call while none runs starts one. A call while one runs waits for
 * the next, which starts when the running one ends and is shared by every call made in between: an
 * answer never comes from a pass that began before the call (what changed just before is in it),
 * and there are never more than one running and one waiting per key.
 */
export class SharedPasses<T> {
  private running = new Map<string, Promise<T>>();
  private waiting = new Map<string, Promise<T>>();

  run(key: string, work: () => Promise<T>): Promise<T> {
    const queued = this.waiting.get(key);
    if (queued) return queued;
    const now = this.running.get(key);
    if (!now) return this.start(key, work);
    const next = now.then(() => {}, () => {}).then(() => {
      this.waiting.delete(key);
      return this.start(key, work);
    });
    this.waiting.set(key, next);
    return next;
  }

  private start(key: string, work: () => Promise<T>): Promise<T> {
    const p = (async () => work())();
    this.running.set(key, p);
    const done = () => { if (this.running.get(key) === p) this.running.delete(key); };
    p.then(done, done);
    return p;
  }
}

/**
 * `items.map(fn)`, at most `width` at a time, answers in the items' order. A failure stops new items
 * from starting and is thrown once the ones already running have ended: nothing is left working
 * behind the caller's back.
 */
export async function mapLimit<A, B>(items: readonly A[], width: number, fn: (item: A) => Promise<B>): Promise<B[]> {
  const out = new Array<B>(items.length);
  let next = 0;
  let failed: { error: unknown } | null = null;
  const lane = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i]!); } catch (error) { failed ??= { error }; }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(width, items.length)) }, lane));
  if (failed) throw (failed as { error: unknown }).error;
  return out;
}
