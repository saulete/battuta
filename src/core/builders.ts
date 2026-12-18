import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { RUN_FILES_MAX } from './run-results.ts';
import { ASSISTANTS } from '../shared/assistants.ts';
import { DraftSchema } from './routines.ts';
import type { SessionSummary } from '../shared/api.ts';
import { validSkillName, MAX_DESCRIPTION } from '../shared/skill-format.ts';

/**
 * The data of «Automatizar» (spec 6), one record per session in `builders.json` (version 2): its
 * draft and what it created. A link whose session is gone waits in `legacy` (with its session's id,
 * the newest 500), and what an earlier version left there is kept as it is, never read as a link.
 * Any other version of the file is neither read nor written. The data lives in the person's folder.
 */
export const BUILDERS_VERSION = 2;

/** How many entries set aside a person keeps, and how many trials a link keeps. */
export const BUILDER_MAX_LINKS = 200;
export const BUILDER_MAX_TRIALS = 5;
/** Links whose session is gone wait in `legacy`, the newest 500 (never evicted to the trash). */
export const BUILDER_MAX_LEGACY = 500;
/** A trial waiting for a permission is cut after this long: it would hold its link for ever. */
export const BUILDER_TRIAL_ASK_MS = 30 * 60_000;

/**
 * `r-<routine id>` · `d-<draft uuid>` · `l-<name>`: a recipe or skill of «Tuya», by its Library name
 * (one prefix for both: they share one folder of names). The name follows the Library's own rule
 * (lower case, digits and single hyphens), so a key never leaves that folder and never names one
 * folder twice on a disk that does not tell upper from lower case.
 */
export const BuilderKeySchema = z.string().regex(/^(r-[A-Za-z0-9-]{1,80}|d-[0-9a-f-]{36}|l-.+)$/)
  .refine((k) => !k.startsWith('l-') || validSkillName(k.slice(2)), 'not a Library name');
export type BuilderKey = z.infer<typeof BuilderKeySchema>;
/** The key of a recipe or skill of «Tuya»; throws for a name the Library would not take. */
export function pieceKey(name: string): string {
  if (!validSkillName(name)) throw new Error('builders: not a Library name');
  return `l-${name}`;
}
/** What each kind of draft makes. */
export const AutomationKindSchema = z.enum(['routine', 'recipe', 'skill']);
export type AutomationKind = z.infer<typeof AutomationKindSchema>;

/**
 * The form a builder session gets with each message. Same fields and caps as a routine's draft; a
 * script's order is here only to be read (the server never takes it from the page).
 */
export const BuilderRoutineForm = DraftSchema.pick({
  name: true, schedule: true, prompt: true, command: true, notify: true, missed: true,
  model: true, effort: true, permissionMode: true, where: true, recipe: true,
}).extend({
  projectPath: z.string().min(1).max(4096),
  kind: z.enum(['text', 'recipe', 'script']),
  assistant: z.enum(ASSISTANTS).nullable().optional(),
}).strict();
export type BuilderRoutineForm = z.infer<typeof BuilderRoutineForm>;
/** The form a message may carry: name and schedule may be empty while the assistant fills them. */
export const BuilderMessageForm = BuilderRoutineForm.extend({
  name: z.string().max(200),
  schedule: z.string().max(100),
});
export type BuilderMessageForm = z.infer<typeof BuilderMessageForm>;

/** One field of a recipe's form, with the limits of the Library's own page save. */
const PieceFieldSchema = z.object({
  id: z.string().max(80), title: z.string().max(400), description: z.string().max(2000).optional(), required: z.boolean().optional(),
  options: z.array(z.union([z.string().max(400), z.object({ value: z.string().max(400), label: z.string().max(400) }).strict()])).max(60).optional(),
}).strict();
/**
 * The form of a recipe or skill draft (`piece` says which): what the Library's editor holds. Name and
 * texts may be empty while the assistant fills them; the Library checks them again when it is saved.
 * Which piece of «Tuya» a save replaces is never here: the server keeps it (`piece`, `piecesOffered`).
 */
export const PieceForm = z.object({
  piece: z.enum(['recipe', 'skill']),
  name: z.string().max(200),
  description: z.string().max(4000),
  instructions: z.string().max(200_000),
  title: z.string().max(400).optional(),
  fields: z.array(PieceFieldSchema).max(40).optional(),
  needsFiles: z.boolean().optional(),
  modelMayUse: z.boolean().optional(),
}).strict();
export type PieceForm = z.infer<typeof PieceForm>;
/** The form any draft's message may carry: a routine's, or a recipe's or skill's. */
export const AutomationMessageForm = z.union([BuilderMessageForm, PieceForm]);
export type AutomationMessageForm = z.infer<typeof AutomationMessageForm>;
/** The kind a form is of. */
export const formKind = (f: AutomationMessageForm): AutomationKind => ('piece' in f ? f.piece : 'routine');

/** What a propose_recipe or propose_skill left in a draft: the proposal as the Library checked it. */
export const PieceDraftSchema = z.object({
  name: z.string().max(200),
  description: z.string().max(MAX_DESCRIPTION * 2),
  instructions: z.string().max(200_000),
  why: z.string().max(300).optional(),
  recipe: z.object({
    title: z.string().max(400).optional(),
    fields: z.array(PieceFieldSchema).max(40),
    needsFiles: z.boolean(),
    modelMayUse: z.boolean(),
  }).optional(),
});
export type PieceDraft = z.infer<typeof PieceDraftSchema>;
/** A piece of «Tuya» and its fingerprint when the server took it: the one a save may replace, and over what. */
export const PieceRefSchema = z.object({
  name: z.string().refine(validSkillName, 'not a Library name'),
  etag: z.string().max(80),
  /** A short hash of the form as it was loaded: the tab's form against it says whether it holds edits. */
  loaded: z.string().max(80).optional(),
  /**
   * What the piece was when the change loaded it: saving it as the other kind is a conversion, which
   * the server takes only when the save says so (`convert`). A change from before has none: the
   * Library says it then.
   */
  kind: z.enum(['recipe', 'skill']).optional(),
});
export type PieceRef = z.infer<typeof PieceRefSchema>;
/**
 * A piece of «Tuya» a proposal named, with what it is there (a recipe or a skill): a save may go over
 * it only as that same kind, so a proposal never turns a recipe into a skill (or back) by itself.
 */
export const PieceOfferSchema = PieceRefSchema.extend({ kind: z.enum(['recipe', 'skill']) });
export type PieceOffer = z.infer<typeof PieceOfferSchema>;

const TrialStatus = z.enum(['running', 'asked', 'ok', 'failed', 'denied', 'interrupted', 'cancelled']);

/** One clean trial of the draft: where it ran, how it went and what it left (a RunFile of run-results). */
export const BuilderTrialSchema = z.object({
  id: z.string().max(200),
  sessionId: z.string().optional(),
  kind: z.enum(['ai', 'script']),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  cwd: z.string().max(4096),
  status: TrialStatus,
  /** When it began waiting for a permission: its time cap runs from here. */
  askedAt: z.number().optional(),
  said: z.string().max(2000).optional(),
  files: z.array(z.object({ path: z.string().max(4096), at: z.number() })).max(RUN_FILES_MAX).optional(),
  logPath: z.string().max(4096).optional(),
  durationMs: z.number().nonnegative().optional(),
  error: z.string().max(200).optional(),
  /** A script's trial: its exit code (null when it was stopped or could not start). */
  exitCode: z.number().int().nullable().optional(),
  /** It ran without the project's settings (the person said so at the trust gate). */
  withoutSettings: z.boolean().optional(),
  /** Its ending is being written: one finish per trial, even with two idle events. */
  ending: z.boolean().optional(),
  /** It ended but its session could not be closed: the next clean start closes it, once. */
  openAtEnd: z.boolean().optional(),
});
export type BuilderTrial = z.infer<typeof BuilderTrialSchema>;

/** How many routines a draft remembers as offered by its proposals, and proposals as declined. */
export const BUILDER_MAX_OFFERED = 20;

/**
 * The tab's own state of a draft (E2): the form as it is being edited, the proposal it shows, the
 * fields changed by hand since, and the proposals the person said no to. The form is validated when
 * it comes and never trusted: a script's order still comes only from its proposal.
 */
export const BuilderPageSchema = z.object({
  form: z.unknown(),
  /**
   * The routine the applied proposal replaces, kept only when this draft may replace it (its own
   * `saved.id` or one of `replacesOffered`): a reload goes on changing that one, never another.
   */
  replaces: z.string().max(80).optional(),
  appliedFrom: z.string().max(200).optional(),
  /**
   * The routine proposal `appliedFrom` names, as it was when the tab applied it: a newer proposal
   * replaces `proposal`, and «Probar» of a script still runs the one the form shows. Server's only.
   */
  applied: z.object({ id: z.string().max(200), draft: DraftSchema, at: z.number() }).optional(),
  /** The same for a recipe's or skill's proposal (`pieceProposal`): «Guardar» takes the one the form applied. */
  appliedPiece: z.object({ id: z.string().max(200), kind: z.enum(['recipe', 'skill']), draft: PieceDraftSchema, at: z.number() }).optional(),
  /** The last proposal the tab dealt with (applied, asked about or left): never applied by itself again. */
  handled: z.string().max(200).optional(),
  touched: z.array(z.string().max(40)).max(20).optional(),
  declined: z.array(z.string().max(200)).max(BUILDER_MAX_OFFERED).optional(),
  /** When the server kept it. */
  at: z.number(),
});
export type BuilderPage = z.infer<typeof BuilderPageSchema>;

/** One link. `form` and `saved` are the form and the routine as they were in its last message. */
export const BuilderLinkSchema = z.object({
  key: BuilderKeySchema,
  /** What it makes or made. A routine-only version sets a link of another kind aside, whole. */
  kind: AutomationKindSchema,
  sessionId: z.string().uuid().optional(),
  projectPath: z.string().max(4096),
  assistant: z.enum(ASSISTANTS).optional(),
  createdAt: z.number(),
  lastMessageAt: z.number().optional(),
  messages: z.number().int().nonnegative().default(0),
  form: z.unknown().optional(),
  saved: z.unknown().optional(),
  /** When the routine was last saved from this link: a proposal older than it is already used. */
  savedAt: z.number().optional(),
  /**
   * The form was loaded here (a routine's «Pedir un cambio» in an old session) and the assistant has
   * not seen it: the person's next message carries it whole.
   */
  formUnsent: z.boolean().optional(),
  proposal: z.object({ id: z.string().max(200), draft: DraftSchema, at: z.number() }).optional(),
  /** The draft this routine was made from (D3): the same draft gives that routine back, never another. */
  fromDraft: z.string().regex(/^d-[0-9a-f-]{36}$/).optional(),
  trials: z.array(BuilderTrialSchema).max(BUILDER_MAX_TRIALS).default([]),
  /**
   * The routines the proposals of this draft offered to replace, written only by the server as each
   * proposal comes: a save may replace one of these (or its own `saved.id`, or the applied
   * proposal's), never one the page names by itself.
   */
  replacesOffered: z.array(z.string().max(80)).max(BUILDER_MAX_OFFERED).optional(),
  /** The form as the person is editing it in the tab, kept so a reload or another device finds it. */
  page: BuilderPageSchema.optional(),
  /**
   * A recipe's or skill's last proposal (the routine's is `proposal`): only one of the two is kept,
   * the newest. Its kind is the tool that made it.
   */
  pieceProposal: z.object({ id: z.string().max(200), kind: z.enum(['recipe', 'skill']), draft: PieceDraftSchema, at: z.number() }).optional(),
  /**
   * The piece of «Tuya» this draft changes («Pedir un cambio»), with the fingerprint it was loaded
   * with: written only by the server; a save goes over it, never over another.
   */
  piece: PieceRefSchema.optional(),
  /**
   * The pieces of «Tuya» the proposals of this draft named (they were there), each with its
   * fingerprint and its kind then: written only by the server as each proposal comes, like
   * `replacesOffered`.
   */
  piecesOffered: z.array(PieceOfferSchema).max(BUILDER_MAX_OFFERED).optional(),
  /**
   * A routine's link made for a change that has not been saved yet (E6): it ties the change to its
   * session (so «Pedir un cambio» reuses it) but is not this session's creation until a save works.
   */
  unsaved: z.literal(true).optional(),
}).refine((l) => (l.key.startsWith('r-') ? l.kind === 'routine' : l.key.startsWith('l-') ? l.kind !== 'routine' : true), {
  // What a link made is what its key names: a routine's r-, a recipe's or skill's l-.
  message: 'the kind does not match the key',
});
export type BuilderLink = z.infer<typeof BuilderLinkSchema>;

/** What the start's cleanup reads of a session: its summary, as the decisions there read it. */
export type BuilderSessionView = Pick<SessionSummary, 'status' | 'state' | 'alsoOutside' | 'assistant' | 'projectPath'> & { startError?: 'model-gone' };
/** The steps of «create a routine and link it»: the old link moves to it, or nothing is left behind. */
export interface NewRoutineSteps {
  create: () => Promise<{ id: string; name: string }>;
  move: (to: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}
/**
 * Creates the routine and moves its draft's link to it. If the move fails, the routine just created
 * is removed (as any delete) and the link stays where it was: two or none.
 */
export async function createLinkedRoutine(key: string, steps: NewRoutineSteps): Promise<{ id: string; name: string }> {
  const created = await steps.create();
  try {
    await steps.move(`r-${created.id}`);
  } catch (e) {
    await steps.remove(created.id).catch((err: unknown) => console.error('builders: the routine just created was not removed:', err));
    throw e;
  }
  return created;
}

const DamagedSchema = z.object({ copy: z.string().max(4096), at: z.number() }).optional();
/** One session's record: its draft and what it created. */
const SessionRecordV2Schema = z.object({
  sessionId: z.string().uuid(),
  projectPath: z.string().max(4096),
  createdAt: z.number(),
  updatedAt: z.number(),
  draft: BuilderLinkSchema.optional(),
  creations: z.array(BuilderLinkSchema).default([]),
});
/** A session's record, whole and consistent (its draft a d-, its creations made things), or null. */
function sessionRecord(raw: unknown): z.infer<typeof SessionRecordV2Schema> | null {
  const ok = SessionRecordV2Schema.safeParse(raw);
  if (!ok.success) return null;
  const r = ok.data;
  if (r.draft && (!r.draft.key.startsWith('d-') || r.draft.sessionId !== r.sessionId)) return null;
  if (r.creations.some((l) => !(l.key.startsWith('r-') || l.key.startsWith('l-')) || l.sessionId !== r.sessionId)) return null;
  // A creation's kind says what its key is: a routine's r-, a recipe's or skill's l-.
  if (r.creations.some((l) => (l.kind === 'routine') !== l.key.startsWith('r-'))) return null;
  return r;
}
const StoredFileSchema = z.object({
  version: z.number(),
  sessions: z.array(z.unknown()).optional(),
  legacy: z.array(z.unknown()).optional(),
  broken: z.array(z.unknown()).optional(),
  damaged: DamagedSchema,
}).passthrough();
/** One session's automation: its draft and what it made, read or written together. */
export interface AutomationLinks {
  sessionId: string;
  projectPath: string;
  createdAt: number;
  updatedAt: number;
  draft: BuilderLink | null;
  creations: BuilderLink[];
}

/** What closing a link or a trial may leave behind: the caller sends those sessions to the trash. */
export interface BuilderEvicted {
  links: BuilderLink[];
  trials: { key: string; trial: BuilderTrial }[];
}

/** What the cleanup needs of the sessions and routines: nothing here closes or trashes by itself. */
export interface BuilderCleanupDeps {
  now?: number;
  /** The summary of a session, or null when Battuta does not own it (gone). */
  session: (id: string) => BuilderSessionView | null;
  /** Whether a session is in the trash: its link waits, untouched, until it is purged or restored. */
  trashedSession?: (id: string) => boolean;
  /** Every session Battuta keeps, for the trials marked without a link. */
  sessions: () => readonly Pick<SessionSummary, 'id' | 'automation'>[];
  /** Takes a trial's mark off: it shows as a normal session again. */
  unmark: (id: string) => Promise<void>;
  /** The one rule when a trial's session is let go: close it and send it to the trash. */
  evict: (id: string) => Promise<void>;
  /** Closes it without sending it to the trash: a trial a restart cut keeps its chat to look at. */
  close?: (id: string) => Promise<void>;
  /** Something was kept aside (now or at an earlier start): an absence proves nothing, and nothing is destroyed. */
  hasRoutinesAside?: () => boolean;
  hasSessionsAside?: () => boolean;
  hasBrokenLinks?: () => boolean;
}

/**
 * The automation links of one person, in `builders.json` of their folder. Validated record by record
 * on load: one that does not fit is kept aside (the last 200), never the whole file; one unreadable
 * file is set aside as a copy and load says it was not clean, so the caller does not clean up on it.
 */
export class Builders {
  private links = new Map<string, BuilderLink>();
  /**
   * `legacy` as the file had it: what an earlier version kept there, never read as links, written
   * back as it was. A link whose session is gone joins it at the cleanup (the newest 500 stay).
   */
  private legacy: unknown[] = [];
  private broken: unknown[] = [];
  private damaged: { copy: string; at: number } | undefined;
  private lostAtStart = false;
  /** A version this Battuta does not read (an earlier one included): nothing is read or written. */
  private unsupported = false;
  private evictHook: ((sessionId: string) => Promise<void>) | undefined;
  private trialGoneHook: ((trial: BuilderTrial) => Promise<void>) | undefined;
  private trialEndHook: ((trialId: string) => Promise<void>) | undefined;
  private readonly file: string;
  /** How the file is written; the tests swap it to cut a write midway. */
  private readonly write: (file: string, data: unknown) => Promise<void>;

  constructor(home: string, opts: { write?: (file: string, data: unknown) => Promise<void> } = {}) {
    this.file = join(home, 'builders.json');
    this.write = opts.write ?? writeJsonAtomic;
  }

  /** How a trial's session let go by the cap is closed and trashed: the app's one rule (D2). */
  onEvict(hook: (sessionId: string) => Promise<void>): void {
    this.evictHook = hook;
  }

  /** How a script's trial let go by the cap (it has no session) is stopped and its log removed. */
  onTrialGone(hook: (trial: BuilderTrial) => Promise<void>): void {
    this.trialGoneHook = hook;
  }

  /**
   * Reads the file. Not clean: unreadable (it was set aside), a link kept aside, or damaged at an
   * earlier start (its links are unknown, so an absence proves nothing).
   */
  async load(): Promise<boolean> {
    let unreadable = false;
    let missing = false;
    this.lostAtStart = false;
    this.unsupported = false;
    const kept: { copy?: string } = {};
    const f = await readJson(this.file, StoredFileSchema.nullable(), () => { missing = true; return null; }, { onBroken: (c) => { unreadable = true; kept.copy = c; } });
    this.links.clear();
    this.legacy = [];
    if (missing && !unreadable) {
      // No file: a new person, written the first time there is something to keep.
      this.broken = [];
      this.damaged = undefined;
      return true;
    }
    if (unreadable) {
      // The file was set aside: written with the mark, so the next start still distrusts an absence.
      this.broken = [];
      this.damaged = { copy: kept.copy!, at: Date.now() };
      this.lostAtStart = true;
      await this.save();
      return false;
    }
    if (!f || f.version !== BUILDERS_VERSION) {
      // A version this Battuta does not read (a later one, or the first one): it is left exactly as
      // it is, and Estado says so. No cleanup runs on it.
      this.unsupported = true;
      this.broken = [];
      this.damaged = undefined;
      return false;
    }
    this.legacy = f.legacy ?? [];
    this.broken = (f.broken ?? []).slice(-BUILDER_MAX_LINKS);
    // A copy from more than seven days ago is no longer a reason to distrust these links.
    this.damaged = f.damaged && Date.now() - f.damaged.at <= 7 * 864e5 ? f.damaged : undefined;
    let newBroken = false;
    const keepLink = (raw: unknown): void => {
      const ok = BuilderLinkSchema.safeParse(raw);
      if (ok.success) this.links.set(ok.data.key, ok.data);
      else { this.broken.push({ kind: 'link', entry: raw }); newBroken = true; }
    };
    const loaded = new Set<string>();
    for (const raw of f.sessions ?? []) {
      const ok = sessionRecord(raw);
      if (!ok) {
        this.broken.push({ kind: 'session', entry: raw });
        newBroken = true;
        continue;
      }
      loaded.add(ok.sessionId);
      if (ok.draft) keepLink(ok.draft);
      for (const creation of ok.creations) keepLink(creation);
    }
    const recovered = this.recoverBroken(loaded);
    this.broken = this.broken.slice(-BUILDER_MAX_LINKS);
    if (newBroken || recovered) {
      // Written down so the next start knows too: a lost file must not make every marked session
      // look like an orphan.
      await this.save();
    }
    return !unreadable && !this.damaged && this.broken.length === 0;
  }

  /**
   * What an earlier start set aside and now fits (a version that only knew routines sets a session
   * with a recipe or skill aside, whole): it comes back, and only whole. A session already read from
   * the file keeps that record, and one with a key already here is not doubled: those stay aside.
   * What still does not fit stays exactly where it was, in the same order. True when any came back.
   */
  private recoverBroken(loaded: Set<string>): boolean {
    const keys = new Set(this.links.keys());
    const rest: unknown[] = [];
    let any = false;
    for (const b of this.broken) {
      const e = b as { kind?: unknown; entry?: unknown } | null;
      if (e?.kind === 'session') {
        const ok = sessionRecord(e.entry);
        const links = ok ? [...(ok.draft ? [ok.draft] : []), ...ok.creations] : [];
        if (ok && !loaded.has(ok.sessionId) && links.every((l) => !keys.has(l.key)) && new Set(links.map((l) => l.key)).size === links.length) {
          for (const l of links) { this.links.set(l.key, l); keys.add(l.key); }
          loaded.add(ok.sessionId);
          any = true;
          continue;
        }
      }
      rest.push(b);
    }
    this.broken = rest;
    return any;
  }

  /**
   * The sessions an entry still aside names (its own, its trials'): the cleanup never takes them for
   * orphans, since their link is the one kept aside. Read loosely: it did not fit.
   */
  private namedAside(): Set<string> {
    const out = new Set<string>();
    const add = (v: unknown) => { if (typeof v === 'string') out.add(v); };
    const fromLink = (l: unknown) => {
      if (!l || typeof l !== 'object') return;
      const x = l as { sessionId?: unknown; trials?: unknown };
      add(x.sessionId);
      if (Array.isArray(x.trials)) for (const t of x.trials) add((t as { sessionId?: unknown } | null)?.sessionId);
    };
    for (const b of this.broken) {
      const e = b as { kind?: unknown; entry?: unknown } | null;
      if (!e?.entry || typeof e.entry !== 'object') continue;
      if (e.kind === 'session') {
        const r = e.entry as { sessionId?: unknown; draft?: unknown; creations?: unknown };
        add(r.sessionId);
        fromLink(r.draft);
        if (Array.isArray(r.creations)) for (const c of r.creations) fromLink(c);
      } else fromLink(e.entry);
    }
    return out;
  }

  /** False for a version this Battuta does not know: no cleanup and no write may use it. */
  isSupported(): boolean {
    return !this.unsupported;
  }

  /** The automation record of one session, read from its links. */
  automationFor(sessionId: string): AutomationLinks | null {
    const links = [...this.links.values()].filter((l) => l.sessionId === sessionId);
    if (!links.length) return null;
    const draft = links.find((l) => l.key.startsWith('d-')) ?? null;
    // A change not saved yet is tied to the session but made nothing (E6).
    const creations = links.filter((l) => (l.key.startsWith('r-') || l.key.startsWith('l-')) && !l.unsaved).sort((a, b) => a.createdAt - b.createdAt);
    return {
      sessionId,
      projectPath: links[0]!.projectPath,
      createdAt: Math.min(...links.map((l) => l.createdAt)),
      updatedAt: Math.max(...links.map((l) => l.createdAt)),
      draft: draft ? structuredClone(draft) : null,
      creations: creations.map((l) => structuredClone(l)),
    };
  }

  /**
   * A session was purged from the trash: what pointed at it goes now, never before. Its created
   * routines stay; the trials of its draft are returned for the caller to close and trash.
   */
  async purgeSession(sessionId: string): Promise<string[]> {
    const trials: string[] = [];
    for (const [key, link] of [...this.links]) {
      if (link.sessionId === sessionId) {
        // A draft or a creation goes whole; the routines it made stay, and the draft's trials go.
        if (key.startsWith('d-')) for (const trial of link.trials) if (trial.sessionId) trials.push(trial.sessionId);
        this.links.delete(key);
        continue;
      }
      if (!link.trials.some((t) => t.sessionId === sessionId)) continue;
      this.links.set(key, { ...link, trials: link.trials.filter((t) => t.sessionId !== sessionId) });
    }
    await this.save();
    return trials;
  }

  /** The routine a draft already made. */
  createdFromDraft(key: string, routineExists: (id: string) => boolean = () => true): BuilderLink | undefined {
    for (const link of this.links.values()) {
      if (link.fromDraft === key && link.key.startsWith('r-') && routineExists(link.key.slice(2))) return structuredClone(link);
    }
    return undefined;
  }

  /** The open draft of a session, if it has one. */
  draftFor(sessionId: string): BuilderLink | undefined {
    for (const link of this.links.values()) if (link.sessionId === sessionId && link.key.startsWith('d-')) return structuredClone(link);
    return undefined;
  }

  /** A session with a draft gets one (of this kind); an existing one comes back as it is. */
  async ensureDraft(sessionId: string, projectPath: string, kind: AutomationKind = 'routine'): Promise<BuilderLink> {
    const cur = this.draftFor(sessionId);
    if (cur) return cur;
    const key = `d-${randomUUID()}`;
    await this.put({ key, kind, sessionId, projectPath, createdAt: Date.now(), messages: 0, trials: [] });
    return this.get(key)!;
  }

  /**
   * A recipe's or skill's proposal into a draft: the newest one, in place of a routine's. A piece of
   * «Tuya» it names (`offered`, with its fingerprint and kind now) joins the ones this draft may
   * replace; the same name again takes the newer one. An empty draft takes the proposal's kind.
   */
  async setPieceProposal(key: string, proposal: NonNullable<BuilderLink['pieceProposal']>, offered: PieceOffer | null): Promise<BuilderLink | null> {
    const cur = this.locate(key);
    if (!cur) return null;
    const list = cur.piecesOffered ?? [];
    const piecesOffered = offered ? [...list.filter((p) => p.name !== offered.name), offered].slice(-BUILDER_MAX_OFFERED) : list;
    const empty = !cur.form && !cur.page && !cur.proposal && !cur.pieceProposal && !cur.saved && !cur.piece;
    return this.patch(key, {
      pieceProposal: proposal, proposal: undefined,
      ...(piecesOffered !== list ? { piecesOffered } : {}),
      ...(empty ? { kind: proposal.kind } : {}),
    });
  }

  /** The file itself could not be read at this start: its links are unknown until a newer one reads it. */
  fileLostAtStart(): boolean {
    return this.lostAtStart;
  }

  /** builders.json was set aside whole, at this start or a recent one (its links are unknown). */
  isDamaged(): boolean {
    return this.lostAtStart || !!this.damaged;
  }

  /** Whether a link of this phase was kept aside (now or earlier), or the file was lost while fresh. */
  hasBrokenLinks(): boolean {
    // A file this Battuta does not know is doubt itself: nothing marked is taken for an orphan.
    if (this.unsupported || this.damaged) return true;
    return this.broken.some((b) => {
      const e = b as { kind?: unknown; entry?: { kind?: unknown } } | null;
      if (e?.kind !== 'link') return false;
      // A link of a later phase (another kind) is kept aside without casting doubt on these ones.
      return e.entry?.kind === undefined || e.entry.kind === 'routine';
    });
  }

  all(): BuilderLink[] {
    return [...this.links.values()].map((l) => structuredClone(l));
  }

  get(key: string): BuilderLink | undefined {
    const l = this.links.get(key);
    return l ? structuredClone(l) : undefined;
  }

  /** The link and trial with this id, wherever the link is now (a saved draft moves it). */
  trialById(trialId: string): { key: string; trial: BuilderTrial } | null {
    for (const link of this.links.values()) {
      const trial = link.trials.find((t) => t.id === trialId);
      if (trial) return { key: link.key, trial: structuredClone(trial) };
    }
    return null;
  }

  /** The link and trial a session belongs to, wherever the link is now (a saved draft moves it). */
  trialBySession(sessionId: string): { key: string; trial: BuilderTrial } | null {
    for (const link of this.links.values()) {
      const trial = link.trials.find((t) => t.sessionId === sessionId);
      if (trial) return { key: link.key, trial: structuredClone(trial) };
    }
    return null;
  }

  /** Adds or replaces a link, applying the trials' cap: what was evicted comes back so its sessions go too. */
  async put(link: BuilderLink): Promise<BuilderEvicted> {
    const evicted: BuilderEvicted = { links: [], trials: [] };
    // One link keeps at most five trials; the oldest go, with their sessions.
    let trials = link.trials;
    if (trials.length > BUILDER_MAX_TRIALS) {
      const oldest = [...trials].sort((a, b) => a.startedAt - b.startedAt).slice(0, trials.length - BUILDER_MAX_TRIALS);
      trials = trials.filter((t) => !oldest.some((x) => x.id === t.id));
      for (const trial of oldest) evicted.trials.push({ key: link.key, trial });
    }
    const ok = BuilderLinkSchema.parse({ ...link, trials });
    this.links.set(ok.key, ok);
    await this.save();
    await this.evictAll(evicted);
    return evicted;
  }

  private locate(key: string): BuilderLink | undefined {
    return this.links.get(key);
  }

  private keep(key: string, next: BuilderLink): void {
    if (this.links.has(key)) this.links.set(key, next);
  }

  /** Changes some fields of a link; null when it is not there. */
  async patch(key: string, change: Partial<BuilderLink>): Promise<BuilderLink | null> {
    const cur = this.locate(key);
    if (!cur) return null;
    const next = BuilderLinkSchema.parse({ ...cur, ...change, key });
    this.keep(key, next);
    await this.save();
    return structuredClone(next);
  }

  /** Adds one trial, letting the oldest go when the link already keeps five. */
  async addTrial(key: string, trial: BuilderTrial): Promise<BuilderEvicted> {
    const cur = this.locate(key);
    if (!cur) return { links: [], trials: [] };
    const evicted: BuilderEvicted = { links: [], trials: [] };
    const trials = [...cur.trials, trial];
    while (trials.length > BUILDER_MAX_TRIALS) {
      const oldest = trials.reduce((a, b) => (a.startedAt <= b.startedAt ? a : b));
      trials.splice(trials.indexOf(oldest), 1);
      evicted.trials.push({ key, trial: oldest });
      console.info('builders: a trial was let go by the cap', { key, trialId: oldest.id });
    }
    this.keep(key, { ...cur, trials });
    await this.save();
    await this.evictAll(evicted);
    return evicted;
  }

  /** A cap in a hot operation applies the app's one rule too: close and trash, in the same step. */
  private async evictAll(evicted: BuilderEvicted): Promise<void> {
    for (const link of evicted.links) if (link.sessionId) await this.evictHook?.(link.sessionId);
    for (const t of evicted.trials) {
      if (t.trial.sessionId) await this.evictHook?.(t.trial.sessionId);
      else await this.trialGoneHook?.(t.trial);
    }
  }

  /** Leaves a session out of every link: the one it pointed to comes back as a normal session. */
  async releaseSession(sessionId: string): Promise<void> {
    let changed = false;
    for (const [key, link] of this.links) {
      // The session's own draft and creations stay whole; a restored trial is taken out of its trial,
      // so it is not closed again.
      if (!link.trials.some((t) => t.sessionId === sessionId)) continue;
      this.links.set(key, { ...link, trials: link.trials.map((t) => (t.sessionId === sessionId ? { ...t, sessionId: undefined } : t)) });
      changed = true;
    }
    if (changed) await this.save();
  }

  /**
   * Moves a draft's link to the routine that was created from it (D3). Never over another one. The
   * routine it was made from (`fromDraft`) is written in the same step, so a restart knows the draft
   * was already made. The file is written before the memory keeps the move: a failed write leaves the
   * links as they were.
   */
  async move(from: string, to: string, extra: Pick<BuilderLink, 'fromDraft'> = {}): Promise<void> {
    const valid = BuilderKeySchema.safeParse(to);
    if (!valid.success) throw new Error('builders: the key it moves to is not one');
    const old = this.links.get(from);
    if (!old) return;
    if (from !== to && this.links.has(to)) throw new Error('builders: there is a link for that key already');
    // A draft moved to the routine it made is a routine's link, whatever it held before; what it held
    // of a recipe or skill stays with no one.
    const asRoutine = to.startsWith('r-') ? { kind: 'routine' as const, piece: undefined, piecesOffered: undefined, pieceProposal: undefined } : {};
    const next = BuilderLinkSchema.parse({ ...old, ...extra, ...asRoutine, key: to });
    this.links.delete(from);
    this.links.set(to, next);
    try { await this.save(); }
    catch (e) {
      this.links.delete(to);
      this.links.set(from, old);
      throw e;
    }
  }

  /** Changes one trial of a link (its status while it runs or asks). */
  async patchTrial(key: string, sessionId: string, change: Pick<Partial<BuilderTrial>, 'status' | 'askedAt'>): Promise<BuilderLink | null> {
    const cur = this.locate(key);
    if (!cur) return null;
    const trials = cur.trials.map((t) => (t.sessionId === sessionId ? { ...t, ...change } : t));
    const next = BuilderLinkSchema.parse({ ...cur, trials });
    this.keep(key, next);
    await this.save();
    return structuredClone(next);
  }

  /** A finished trial whose session could not be closed: the next clean start closes it once. */
  async markTrialOpen(key: string, trialId: string, open: boolean): Promise<void> {
    const cur = this.locate(key);
    if (!cur?.trials.some((t) => t.id === trialId)) return;
    const trials = cur.trials.map((t) => (t.id === trialId ? { ...t, openAtEnd: open } : t));
    const next = BuilderLinkSchema.parse({ ...cur, trials });
    this.keep(key, next);
    await this.save();
  }

  /**
   * Takes a trial for its one ending: the memory changes before the file does, so a second event
   * that arrives while the result is being read finds it taken. False: already ending or ended.
   */
  async beginTrialEnd(key: string, trialId: string, endedAt: number): Promise<boolean> {
    const cur = this.locate(key);
    const trial = cur?.trials.find((t) => t.id === trialId);
    if (!cur || !trial || trial.endedAt || trial.ending) return false;
    const trials = cur.trials.map((t) => (t.id === trialId
      ? { ...t, ending: true, endedAt, durationMs: Math.max(0, endedAt - t.startedAt) }
      : t));
    const next = BuilderLinkSchema.parse({ ...cur, trials });
    this.keep(key, next);
    await this.save();
    return true;
  }

  /**
   * What a finished trial said and left. A trial whose permission was denied stays `denied`: the
   * reason it stopped is what the person must see, even if its turn ended fine.
   */
  async finishTrial(key: string, trialId: string, change: {
    status: 'ok' | 'failed' | 'interrupted' | 'cancelled';
    endedAt: number;
    said?: string;
    files?: BuilderTrial['files'];
    logPath?: string;
    durationMs?: number;
    error?: string;
    exitCode?: number | null;
  }): Promise<BuilderLink | null> {
    const cur = this.locate(key);
    if (!cur) return null;
    const trials = cur.trials.map((t) => (t.id === trialId
      ? { ...t, ...change, status: t.status === 'denied' ? ('denied' as const) : change.status, ending: false }
      : t));
    const next = BuilderLinkSchema.parse({ ...cur, trials });
    this.keep(key, next);
    await this.save();
    // Whatever ended it (its result, a cap, a cancel, a cut): what it held for the trial goes now.
    await this.trialEndHook?.(trialId).catch((e: unknown) => console.error('builders: what a trial held was not let go:', e));
    return structuredClone(next);
  }

  /** What an ended trial held (a recipe's or skill's temporary piece) is let go by this hook. */
  onTrialEnd(hook: (trialId: string) => Promise<void>): void {
    this.trialEndHook = hook;
  }

  /** A trial whose permission was denied, while it still runs: the panel says why it stopped. */
  async trialDenied(key: string, sessionId: string): Promise<BuilderLink | null> {
    const cur = this.locate(key);
    const trial = cur?.trials.find((t) => t.sessionId === sessionId);
    if (!cur || !trial || (trial.status !== 'running' && trial.status !== 'asked')) return null;
    return this.patchTrial(key, sessionId, { status: 'denied' });
  }

  /** Keeps the last proposal of a builder's chat: it lives here, never among the pending ones. */
  async setProposal(key: string, proposal: BuilderLink['proposal']): Promise<BuilderLink | null> {
    if (!proposal) return null;
    // The newest proposal is the one kept: a routine's takes the place of a recipe's or skill's.
    const cur = this.locate(key);
    if (cur?.pieceProposal) {
      const empty = !cur.form && !cur.page && !cur.saved && !cur.piece;
      await this.patch(key, { pieceProposal: undefined, ...(empty ? { kind: 'routine' as const } : {}) });
    }
    // A proposal that replaces a routine leaves it among the ones this draft may replace (E1).
    const replaces = proposal.draft.replaces;
    const offered = this.locate(key)?.replacesOffered ?? [];
    const nextOffered = typeof replaces === 'string' && !offered.includes(replaces) ? [...offered, replaces].slice(-BUILDER_MAX_OFFERED) : offered;
    return this.patch(key, { proposal, ...(nextOffered !== offered ? { replacesOffered: nextOffered } : {}) });
  }

  /**
   * The tab's state of a draft (E2), stamped with the server's time. The stamp is also its version: a
   * tab sends the one it started from, so it always moves forward, even twice in the same millisecond.
   */
  async setPage(key: string, page: Omit<BuilderPage, 'at'>): Promise<BuilderLink | null> {
    const before = this.locate(key)?.page?.at ?? 0;
    return this.patch(key, { page: { ...page, at: Math.max(Date.now(), before + 1) } });
  }

  async remove(key: string): Promise<void> {
    if (!this.links.delete(key)) return;
    await this.save();
  }

  /** A link whose session is gone joins `legacy`, at the end; past the cap the oldest go. */
  private toLegacy(link: BuilderLink): void {
    this.legacy = [...this.legacy, link].slice(-BUILDER_MAX_LEGACY);
  }

  /**
   * Writes the file: one record per session, its draft and creations together, and `legacy` as it is.
   * A version this Battuta does not read is never written.
   */
  async save(): Promise<void> {
    if (this.unsupported) return;
    const groups = new Map<string, { sessionId: string; projectPath: string; createdAt: number; updatedAt: number; draft?: BuilderLink; creations: BuilderLink[] }>();
    // Every link lives in its session's record. One without a session (never made by this code) is
    // written in `legacy` so it is not lost, and stays a link in memory: nothing moves by itself.
    const orphans: BuilderLink[] = [];
    for (const link of this.links.values()) {
      if (!link.sessionId) { orphans.push(link); continue; }
      const g = groups.get(link.sessionId) ?? { sessionId: link.sessionId, projectPath: link.projectPath, createdAt: link.createdAt, updatedAt: link.createdAt, creations: [] };
      g.createdAt = Math.min(g.createdAt, link.createdAt);
      g.updatedAt = Math.max(g.updatedAt, link.createdAt);
      if (link.key.startsWith('d-')) g.draft = link;
      else g.creations.push(link);
      groups.set(link.sessionId, g);
    }
    await this.write(this.file, {
      version: BUILDERS_VERSION,
      sessions: [...groups.values()].sort((a, b) => a.createdAt - b.createdAt).map((g) => ({ ...g, creations: [...g.creations].sort((a, b) => a.createdAt - b.createdAt) })),
      legacy: orphans.length ? [...this.legacy, ...orphans] : this.legacy,
      broken: this.broken,
      ...(this.damaged ? { damaged: this.damaged } : {}),
    });
  }

  /**
   * The cleanup of a start (D2): a link whose session is gone, a trial a restart cut, a trial's
   * session marked without a link (a cut between the two writes), and the trials' cap. With anything
   * set aside nothing is destroyed: an absence proves nothing. Never touches a session without the
   * trial's mark unless a link names it. A creation whose routine is gone stays: the tab says so.
   */
  async cleanup(deps: BuilderCleanupDeps): Promise<void> {
    const now = deps.now ?? Date.now();
    const evict = async (id: string | undefined) => {
      if (!id) return;
      await deps.evict(id).catch((e: unknown) => console.error('builders: a session was not let go:', e));
    };
    let changed = false;
    // Anything kept aside — now or at an earlier start — makes an absence worthless as evidence.
    const routinesAside = deps.hasRoutinesAside?.() ?? false;
    const sessionsAside = deps.hasSessionsAside?.() ?? false;
    const linksAside = deps.hasBrokenLinks?.() ?? false;
    // With doubt, nothing is hidden nor destroyed: the session is brought back into view (no mark).
    const revealed = new Set<string>();
    const reveal = async (id: string | undefined) => {
      if (!id) return;
      revealed.add(id);
      await deps.unmark(id).catch((e: unknown) => console.error('builders: a session was not brought back into view:', e));
    };
    for (const link of [...this.links.values()]) {
      // The session is gone: its link has no record to live in, so it waits in `legacy`, whole and
      // with its session's id. Never while sessions are in doubt (one kept aside, a file set aside):
      // the session may be there. One in the trash keeps its link until it is restored or purged (D4).
      if (!sessionsAside && link.sessionId && !deps.session(link.sessionId) && !deps.trashedSession?.(link.sessionId)) {
        this.links.delete(link.key);
        this.toLegacy(link);
        changed = true;
        continue;
      }
      // Any trial without an ending is cut, a denied one included: its status stays, its end is
      // written and, when nothing is in doubt, its session is closed.
      for (const trial of link.trials) {
        // A restored trial is no longer a trial (its mark went): nothing is closed.
        const marks = trial.sessionId ? deps.sessions().find((x) => x.id === trial.sessionId) : undefined;
        if (trial.sessionId && !marks?.automation) continue;
        // An ending that a restart cut halfway: its status was never written.
        if (trial.ending && (trial.status === 'running' || trial.status === 'asked')) {
          trial.status = 'interrupted';
          trial.ending = false;
          changed = true;
        }
        // A wait from an older version starts its cap now; the timer is armed after the load.
        if (trial.status === 'asked' && !trial.askedAt) { trial.askedAt = now; changed = true; }
        const s = trial.sessionId ? deps.session(trial.sessionId) : null;
        if (!trial.endedAt) {
          const working = !!s && s.status === 'open' && (s.state === 'running' || s.state === 'requires_action' || s.state === 'starting');
          if (working) continue;
          if (trial.status !== 'denied') trial.status = 'interrupted';
          trial.endedAt = now;
          trial.durationMs = Math.max(0, now - trial.startedAt);
          if (trial.sessionId && !sessionsAside) await deps.close?.(trial.sessionId).catch((e: unknown) => console.error('builders: a trial session was not closed:', e));
          changed = true;
          continue;
        }
        // A finished trial whose close failed once is closed now; one the person reopened stays.
        if (!sessionsAside && trial.openAtEnd && trial.sessionId && s?.status === 'open') {
          await deps.close?.(trial.sessionId).catch((e: unknown) => console.error('builders: a trial session was not closed:', e));
          trial.openAtEnd = false;
          changed = true;
        }
      }
    }
    // A trial's session with no link naming it is a cut between creating it and writing the link: it
    // goes. A session without the mark is never touched, and with something set aside the missing
    // link may be the one kept aside: it is shown again instead.
    // An entry still aside names its sessions too: they are never taken for orphans.
    const named = this.namedAside();
    for (const l of this.links.values()) {
      if (l.sessionId) named.add(l.sessionId);
      for (const trial of l.trials) if (trial.sessionId) named.add(trial.sessionId);
    }
    // What waits in `legacy` names its sessions too, read loosely: an old trial is kept to look at.
    for (const l of this.legacy) {
      if (!l || typeof l !== 'object') continue;
      const x = l as { sessionId?: unknown; trials?: unknown };
      if (typeof x.sessionId === 'string') named.add(x.sessionId);
      if (Array.isArray(x.trials)) for (const t of x.trials) { const id = (t as { sessionId?: unknown } | null)?.sessionId; if (typeof id === 'string') named.add(id); }
    }
    for (const s of deps.sessions()) {
      if (!s.automation || named.has(s.id) || revealed.has(s.id)) continue;
      if (sessionsAside || linksAside) await reveal(s.id);
      else await evict(s.id);
    }
    // A trial's cap, only without doubt: nothing is destroyed on a guess.
    if (!routinesAside && !sessionsAside && !linksAside) {
      for (const link of [...this.links.values()]) {
        if (link.trials.length <= BUILDER_MAX_TRIALS) continue;
        const oldest = [...link.trials].sort((a, b) => a.startedAt - b.startedAt).slice(0, link.trials.length - BUILDER_MAX_TRIALS);
        for (const trial of oldest) await evict(trial.sessionId);
        this.links.set(link.key, { ...link, trials: link.trials.filter((t) => !oldest.some((x) => x.id === t.id)) });
        changed = true;
      }
    }
    if (changed) await this.save();
  }
}
