/**
 * What was just asked, kept for a few seconds: typing in ⌘K or Buscar asks for a
 * project's files and branches at each key, and each answer costs a `git ls-files` and a
 * `git branch`. Within `ttlMs` of an answer every key shares it, and a question still being answered is
 * shared too (a key pressed while git runs starts nothing new). A failure is not kept: the next one
 * asks again. At most `max` keys; the oldest go first.
 */
export class RecentCache<V> {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly max: number;
  /** `at`: when the answer came (null while it is being answered). */
  private readonly kept = new Map<string, { at: number | null; value: Promise<V> }>();

  constructor(ttlMs: number, o: { now?: () => number; max?: number } = {}) {
    this.ttlMs = ttlMs;
    this.now = o.now ?? Date.now;
    this.max = o.max ?? 64;
  }

  get(key: string, load: () => Promise<V>): Promise<V> {
    const k = this.kept.get(key);
    if (k && (k.at === null || this.now() - k.at < this.ttlMs)) return k.value;
    const value = load();
    const entry: { at: number | null; value: Promise<V> } = { at: null, value };
    this.kept.delete(key);
    this.kept.set(key, entry);
    value.then(() => { entry.at = this.now(); }, () => { if (this.kept.get(key) === entry) this.kept.delete(key); });
    while (this.kept.size > this.max) this.kept.delete(this.kept.keys().next().value!);
    return value;
  }
}
