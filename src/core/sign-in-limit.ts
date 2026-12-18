/**
 * How many sign-in attempts are let through (spec 4): per source, and in all. An attempt takes its
 * place when it starts, before any slow check (a password hash takes a tenth of a second), so a
 * burst of attempts sent at once cannot all pass the limit before the first failure is recorded.
 *
 * The global cap bounds what many sources together may try (a password guessed from many
 * addresses). It never holds a source that signed in successfully not long ago, so a flood from
 * elsewhere does not lock the owner out of their usual address; their own limit still applies.
 */
export interface AttemptLimitRule {
  /** Failures (and attempts still being checked) allowed per source in the window. */
  perSource: number;
  /** The same, counting every source together; none when absent. */
  global?: number;
  windowMs: number;
  /** How long a source that signed in stays out of the global cap; 30 days unless said. */
  knownMs?: number;
  /**
   * Sources remembered at once. Past it the oldest settled one is forgotten (its failures with it),
   * never a new address refused: a full table must not lock anyone out.
   */
  maxSources?: number;
  /** Where the sources that signed in are kept; in memory unless said (a restart forgets them). */
  known?: KnownSources;
  now?: () => number;
}

/** The sources that signed in recently, by when. */
export interface KnownSources {
  has(source: string, now: number): boolean;
  add(source: string, now: number): void;
}

/** A reserved attempt, settled once: later calls do nothing. */
export interface Attempt {
  /** It failed: it stays counted for the window. */
  count(): void;
  /** It ended without saying anything about the secret (not configured, an error): not counted. */
  free(): void;
  /** It succeeded: its source starts again with no failures and is known for a while. */
  clear(): void;
}

interface Bucket { marks: number[]; open: number }

/** Sources kept as known at most, the oldest dropped first. */
export const KNOWN_MAX = 20;

/** The known sources in memory only. */
export function memoryKnown(knownMs: number): KnownSources {
  const known = new Map<string, number>();
  return {
    has: (source, now) => { const at = known.get(source); return at !== undefined && now - at <= knownMs; },
    add: (source, now) => {
      known.delete(source);
      known.set(source, now);
      if (known.size > KNOWN_MAX) known.delete(known.keys().next().value!);
    },
  };
}

export class AttemptLimit {
  private readonly sources = new Map<string, Bucket>();
  private readonly all: Bucket = { marks: [], open: 0 };
  private readonly known: KnownSources;
  private readonly rule: Required<Omit<AttemptLimitRule, 'global' | 'known'>> & { global?: number };

  constructor(rule: AttemptLimitRule) {
    this.rule = { knownMs: 30 * 24 * 60 * 60_000, maxSources: 10_000, now: Date.now, ...rule };
    this.known = rule.known ?? memoryKnown(this.rule.knownMs);
  }

  /** Reserves an attempt for `source`, or null when it must wait («too many»). */
  begin(source: string): Attempt | null {
    const now = this.rule.now();
    this.prune(now);
    const own = this.sources.get(source) ?? { marks: [], open: 0 };
    if (own.marks.length + own.open >= this.rule.perSource) return null;
    const global = this.rule.global;
    if (global !== undefined && !this.known.has(source, now) && this.all.marks.length + this.all.open >= global) return null;
    if (!this.sources.has(source)) {
      this.makeRoom();
      this.sources.set(source, own);
    }
    own.open++;
    this.all.open++;
    let settled = false;
    const settle = (): boolean => {
      if (settled) return false;
      settled = true;
      own.open--;
      this.all.open--;
      return true;
    };
    return {
      count: () => {
        if (!settle()) return;
        const at = this.rule.now();
        own.marks.push(at);
        this.all.marks.push(at);
      },
      free: () => { settle(); },
      clear: () => {
        if (!settle()) return;
        own.marks = [];
        this.known.add(source, this.rule.now());
      },
    };
  }

  /** Forgets every failure (the secret changed); attempts still open settle as usual. */
  reset(): void {
    for (const b of this.sources.values()) b.marks = [];
    this.all.marks = [];
  }

  /**
   * Below the cap again by forgetting the oldest sources with no attempt open. Their failures still
   * count in the global cap. If every one has an attempt open (as many as the cap at once), the
   * table grows past it for now: the next sweep brings it back.
   */
  private makeRoom(): void {
    if (this.sources.size < this.rule.maxSources) return;
    for (const [s, b] of this.sources) {
      if (this.sources.size < this.rule.maxSources) return;
      if (!b.open) this.sources.delete(s);
    }
  }

  private prune(now: number): void {
    const since = now - this.rule.windowMs;
    const fresh = (b: Bucket) => { if (b.marks.length && b.marks[0]! <= since) b.marks = b.marks.filter((t) => t > since); };
    fresh(this.all);
    for (const [s, b] of this.sources) {
      fresh(b);
      if (!b.marks.length && !b.open) this.sources.delete(s);
    }
  }
}
