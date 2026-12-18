import { readJson, writeJsonAtomic } from '../../system/store.ts';
import { TeamFileSchema, type TeamEntry } from './schema.ts';
import type { TeamActionView, TeamAnswerView } from '../../shared/team.ts';

/**
 * team.json (spec 6, phase 3): the switch of each session, the record of what a coordinator answered
 * for its daughters and when a team was stopped. Kept whole in memory and written as it changes.
 */
export class TeamStore {
  private readonly file: string;
  private entries = new Map<string, TeamEntry>();
  private write: Promise<void> = Promise.resolve();

  constructor(file: string) { this.file = file; }

  async load(): Promise<void> {
    const data = await readJson(this.file, TeamFileSchema, () => ({ version: 1 as const, sessions: {} }));
    this.entries = new Map(Object.entries(data.sessions));
  }

  get(id: string): TeamEntry | undefined { return this.entries.get(id); }

  set(id: string, entry: TeamEntry): void {
    this.entries.set(id, entry);
    this.persist();
  }

  answers(id: string): TeamAnswerView[] { return this.entries.get(id)?.answers ?? []; }

  /** What a coordinator closed or archived of this daughter, newest last and capped. */
  actions(id: string): TeamActionView[] { return this.entries.get(id)?.actions ?? []; }

  /** Appends one answer, newest last and capped: the record is a summary, never a transcript. */
  record(id: string, answer: TeamAnswerView): void {
    const e = this.entries.get(id) ?? {};
    const answers = [...(e.answers ?? []), answer].slice(-200);
    this.entries.set(id, { ...e, answers });
    this.persist();
  }

  /** Puts `answer` in the place of the newest one (a grouped line that grows). */
  replaceLast(id: string, answer: TeamAnswerView): void {
    const e = this.entries.get(id) ?? {};
    const answers = [...(e.answers ?? []).slice(0, -1), answer];
    this.entries.set(id, { ...e, answers });
    this.persist();
  }

  /** Appends one close or archive of this daughter. */
  recordAction(id: string, action: TeamActionView): void {
    const e = this.entries.get(id) ?? {};
    const actions = [...(e.actions ?? []), action].slice(-200);
    this.entries.set(id, { ...e, actions });
    this.persist();
  }

  forget(id: string): void {
    if (this.entries.delete(id)) this.persist();
  }

  private persist(): void {
    const data = { version: 1 as const, sessions: Object.fromEntries(this.entries) };
    this.write = this.write.catch(() => {}).then(() => writeJsonAtomic(this.file, data));
    this.write.catch((e: unknown) => console.error('team.json:', e));
  }

  /** Waits for what is being written (shutdown and tests). */
  async flush(): Promise<void> { await this.write.catch(() => {}); }
}
