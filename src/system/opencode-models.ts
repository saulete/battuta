import { execFile } from 'node:child_process';
import { rename } from 'node:fs/promises';
import { z } from 'zod';
import { readTextIfAny, writeJsonAtomic } from './store.ts';
import type { Effort } from '../shared/events.ts';
import { EFFORTS, validModelRef } from '../shared/models.ts';

/**
 * The names of OpenCode's free models: Battuta keeps no list of its own (they change almost every
 * week). It keeps the one OpenCode gave last, with its date, in the person's folder: from the model
 * options of a session that opened, or from `opencode models --standalone`. The menu offers them; an
 * old list is used all the same and the next session refreshes it. A file that cannot be read is set
 * aside, never trusted, and then there is no list.
 */
export interface FreeModel { value: string; name: string }
export interface FreeModelsList { at: number; models: FreeModel[] }

/** One of OpenCode's own models, by a plain name (never a path, never another provider's). */
const FREE = /^opencode\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const FileSchema = z.object({
  version: z.literal(1),
  // A date that can be a list's: not before 2020, not in the future (a clock off by a day is let be).
  at: z.number().refine((n) => n > Date.UTC(2020, 0, 1) && n < Date.now() + 864e5),
  models: z.array(z.object({ value: z.string().regex(FREE), name: z.string().min(1).max(200) })).max(500),
});

/** OpenCode's own models out of a list of model options, named without their provider. */
export function freeModelsOf(options: readonly { value: string; name?: string }[]): FreeModel[] {
  return options.filter((o) => FREE.test(o.value)).map((o) => ({ value: o.value, name: (o.name ?? o.value).replace(/^opencode\//, '').slice(0, 200) }));
}

export class OpencodeModels {
  private readonly file: string;
  private readonly onError: (e: unknown) => void;

  constructor(file: string, onError: (e: unknown) => void = (e) => console.error('opencode models:', e instanceof Error ? e.message : e)) {
    this.file = file;
    this.onError = onError;
  }

  /** The last list, or null: none yet, or one that could not be read (set aside). */
  async read(): Promise<FreeModelsList | null> {
    const text = await readTextIfAny(this.file);
    if (text === null) return null;
    try {
      const r = FileSchema.safeParse(JSON.parse(text));
      if (r.success) return { at: r.data.at, models: r.data.models };
    } catch { /* set aside below */ }
    this.onError(new Error(`${this.file} could not be read: set aside`));
    await rename(this.file, `${this.file}.broken-${Date.now()}`).catch(() => {});
    return null;
  }

  /** Keeps a list with its date; an empty one says nothing and is not kept. */
  async save(models: FreeModel[], at: number): Promise<void> {
    if (!models.length) return;
    await writeJsonAtomic(this.file, { version: 1, at, models: models.slice(0, 500) });
  }
}

/**
 * `opencode models --standalone` (its own private server, never the background one), with the
 * environment given: OpenCode's own models it lists, by name. Given up after `timeoutMs`; a failure
 * gives nothing (the caller keeps the list it has).
 */
export function listFreeModels(program: string, env: Record<string, string>, timeoutMs = 20_000, cwd?: string): Promise<FreeModel[]> {
  return new Promise((resolve, reject) => {
    execFile(program, ['models', '--standalone'], { env, ...(cwd ? { cwd } : {}), timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) { reject(err); return; }
      resolve(freeModelsOf(String(stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((value) => ({ value, name: value.replace(/^opencode\//, '') }))));
    });
  });
}

/**
 * The effort levels OpenCode gave for each model when a session chose it, by Battuta's reference:
 * on Battuta's scale, or null when it offers no effort for that model. `seen`: OpenCode has given levels
 * for some model, so a model without them takes no effort; until then a model without levels is not
 * known. Kept in its own file, beside the free models' list; one that cannot be read is set aside and
 * starts empty; at most LEVELS_MAX models, the oldest seen going first.
 */
export interface OpencodeLevelsView { seen: boolean; models: Record<string, Effort[] | null> }
export const LEVELS_MAX = 500;
const LevelsSchema = z.object({
  version: z.literal(1),
  seen: z.boolean(),
  models: z.record(z.string().max(300), z.object({ levels: z.array(z.enum(EFFORTS as [Effort, ...Effort[]])).max(5).nullable(), at: z.number() })),
});

export class OpencodeLevels {
  private readonly file: string;
  private readonly now: () => number;
  /** Read once, shared by every caller (two first calls at once never build two). */
  private loading: Promise<z.infer<typeof LevelsSchema>> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private readonly max: number;

  constructor(file: string, now: () => number = Date.now, max = LEVELS_MAX) {
    this.file = file;
    this.now = now;
    this.max = max;
  }

  private load(): Promise<z.infer<typeof LevelsSchema>> {
    return this.loading ??= this.loadOnce();
  }

  private async loadOnce(): Promise<z.infer<typeof LevelsSchema>> {
    const text = await readTextIfAny(this.file);
    let parsed: z.infer<typeof LevelsSchema> | null = null;
    if (text !== null) {
      try { const r = LevelsSchema.safeParse(JSON.parse(text)); if (r.success) parsed = r.data; } catch { /* set aside below */ }
      if (!parsed) {
        console.error(`opencode levels: ${this.file} could not be read: set aside`);
        await rename(this.file, `${this.file}.broken-${Date.now()}`).catch(() => {});
      }
    }
    return parsed ?? { version: 1, seen: false, models: {} };
  }

  async view(): Promise<OpencodeLevelsView> {
    const d = await this.load();
    return { seen: d.seen, models: Object.fromEntries(Object.entries(d.models).map(([ref, m]) => [ref, m.levels])) };
  }

  /** Keeps what a session said of a model; true when something changed (to tell the page). */
  async note(ref: string, levels: Effort[] | null): Promise<boolean> {
    if (!validModelRef(ref)) return false;
    const d = await this.load();
    const before = d.models[ref];
    const seen = d.seen || levels !== null;
    const same = before !== undefined && JSON.stringify(before.levels) === JSON.stringify(levels) && seen === d.seen;
    d.seen = seen;
    d.models[ref] = { levels, at: this.now() };
    const refs = Object.keys(d.models);
    if (refs.length > this.max) for (const r of refs.sort((a, b) => d.models[a]!.at - d.models[b]!.at).slice(0, refs.length - this.max)) delete d.models[r];
    // Written one after another; the date alone changing is written too (so the oldest go first).
    this.writing = this.writing.then(() => writeJsonAtomic(this.file, d)).catch((e: unknown) => console.error('opencode levels:', e instanceof Error ? e.message : e));
    await this.writing;
    return !same;
  }
}
