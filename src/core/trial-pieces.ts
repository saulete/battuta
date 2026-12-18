import { join } from 'node:path';
import { assertPlainFolder, childNames, ensurePlainFolder, makeNewFolder, plainFolderOrGone, removeFolder, writeNewFile } from '../system/library-files.ts';
import { newSkillText, recipeMetadata, validSkillName, withMetadata } from '../shared/skill-format.ts';
import { schemaOf, SCHEMA_FILE } from '../shared/recipes.ts';
import type { RecipeDraft } from '../shared/api.ts';
import type { Merged } from './library.ts';

/**
 * «Probar» a recipe or skill without saving it (spec 6, phases 2 and 3). The draft's piece is written
 * for one trial in `<home>/run/trial-pieces/<trial id>/skills/<name>/`: the person's own folder,
 * outside «Tuya» and the shared Library, and handed only to that trial's session (the Claude Code
 * bridge and OpenCode's copy ask `overlay` for it, by session). Its folder goes when the trial ends
 * and at start.
 *
 * Nothing here follows a link: the trial id is the server's own (a v4 UUID), the name follows the
 * Library's rule, every folder on the way is checked to be a real folder, the trial's folder is made
 * new (never reused) and each file is created exclusively without following a link.
 */
export const TRIAL_PIECES_DIR = 'trial-pieces';
/** A trial id as the server makes it (randomUUID): the only names its folders take. */
const TRIAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The draft's piece as the Library would save it. */
export interface TrialPieceDraft { name: string; description: string; instructions: string; recipe?: RecipeDraft }

/** What a save of this draft would write: its SKILL.md (with a recipe's marks) and a recipe's form. */
export function trialPieceFiles(d: TrialPieceDraft): { skill: string; schema: string | null } {
  let skill = newSkillText(d);
  if (d.recipe) skill = withMetadata(skill, recipeMetadata(d.recipe));
  const schema = d.recipe ? schemaOf(d.recipe.fields) : null;
  return { skill, schema: schema ? `${JSON.stringify(schema, null, 2)}\n` : null };
}

interface Written { draft: TrialPieceDraft; dir: string }

export class TrialPieces {
  private readonly run: string;
  private readonly root: string;
  /** Trial id → its draft's piece, while the trial lasts. */
  private written = new Map<string, Written>();
  /** The trial a session runs, from its own mark (set before its process starts). */
  private readonly trialOf: (sessionId: string) => string | undefined;

  /** `run`: `<home>/run`, the person's own run folder. */
  constructor(run: string, trialOf: (sessionId: string) => string | undefined) {
    this.run = run;
    this.root = join(run, TRIAL_PIECES_DIR);
    this.trialOf = trialOf;
  }

  /** What a session sees of a trial's piece: only a trial's session, and only while its piece is there. */
  private of(sessionId: string): (Written & { trialId: string }) | null {
    const trialId = this.trialOf(sessionId);
    const w = trialId ? this.written.get(trialId) : undefined;
    return w && trialId ? { ...w, trialId } : null;
  }

  /** Writes the draft's piece for this trial; its skill folder. Refused for any id or name it did not expect. */
  async write(trialId: string, d: TrialPieceDraft): Promise<string> {
    if (!TRIAL_ID.test(trialId)) throw new Error('trial pieces: not a trial id');
    if (!validSkillName(d.name)) throw new Error('trial pieces: not a Library name');
    await ensurePlainFolder(this.run);
    await ensurePlainFolder(this.root);
    const base = join(this.root, trialId);
    await makeNewFolder(base);
    await makeNewFolder(join(base, 'skills'));
    const dir = join(base, 'skills', d.name);
    await makeNewFolder(dir);
    const files = trialPieceFiles(d);
    await writeNewFile(join(dir, 'SKILL.md'), files.skill);
    if (files.schema) await writeNewFile(join(dir, SCHEMA_FILE), files.schema);
    this.written.set(trialId, { draft: d, dir });
    return dir;
  }

  /** The trial whose piece this session sees, if any. */
  trialOfSession(sessionId: string): string | undefined { return this.of(sessionId)?.trialId; }

  /**
   * The Library as this session sees it: a trial's session gets the draft's piece, in place of one of
   * the same name; any other session gets the list as it is (the very same array).
   */
  overlay(sessionId: string, winners: Merged['winners']): Merged['winners'] {
    const b = this.of(sessionId);
    if (!b) return winners;
    const r = b.draft.recipe;
    const piece: Merged['winners'][number] = {
      kind: 'skill', name: b.draft.name, description: b.draft.description, problems: [], recipe: !!r,
      modelMayUse: r ? r.modelMayUse : true, enabled: true, from: b.dir, layer: TRIAL_PIECES_DIR, replaces: [],
      ...(r?.title ? { title: r.title } : {}), ...(r ? { needsFiles: r.needsFiles } : {}),
    };
    // In the place of the one it replaces, or last when it is new.
    const same = (w: Merged['winners'][number]) => w.kind === 'skill' && w.name === b.draft.name;
    return winners.some(same) ? winners.map((w) => (same(w) ? piece : w)) : [...winners, piece];
  }

  /**
   * For an assistant without its own `/battuta:` (OpenCode): the draft's recipe body in its trial,
   * `'skill'` for the draft's plain skill, null for anything else (asked of the Library then).
   */
  recipeFor(sessionId: string, name: string): { name: string; title: string; body: string; otherFiles: string[] } | 'skill' | null {
    const b = this.of(sessionId);
    if (!b || b.draft.name !== name) return null;
    if (!b.draft.recipe) return 'skill';
    return { name, title: b.draft.recipe.title || name, body: b.draft.instructions.trim(), otherFiles: [] };
  }

  /** The trial is over: no session sees its piece, and its folder goes. */
  async release(trialId: string): Promise<void> {
    this.written.delete(trialId);
    if (!TRIAL_ID.test(trialId) || !(await this.walkable())) return;
    await removeFolder(join(this.root, trialId));
  }

  /** The trials with a folder here now (a start finds them left by the one before). */
  async onDisk(): Promise<string[]> {
    if (!(await this.walkable())) return [];
    return (await childNames(this.root)).filter((n) => TRIAL_ID.test(n));
  }

  /** What is not a trial's folder (a name it never makes) goes at start. */
  async sweepStrays(): Promise<void> {
    if (!(await this.walkable())) return;
    for (const n of await childNames(this.root)) {
      if (!TRIAL_ID.test(n)) await removeFolder(join(this.root, n)).catch(() => {});
    }
  }

  /**
   * Whether the trials' folder (and the run folder holding it) are real folders to walk or empty. A
   * link there is never followed: the trials' one is removed itself, and nothing is walked, so what
   * it points to is never emptied.
   */
  private async walkable(): Promise<boolean> {
    const run = await lstatPlain(this.run);
    if (!run) return false;
    return plainFolderOrGone(this.root);
  }
}

/** The run folder as a real folder (never removed here: it is the bridge's too); a link or nothing: false. */
async function lstatPlain(dir: string): Promise<boolean> {
  try { await assertPlainFolder(dir); return true; } catch { return false; }
}
