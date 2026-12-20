import { KNOWN_ASSISTANTS, type AssistantId } from '../shared/assistants.ts';
import { LEVELS, type LevelId } from '../shared/levels.ts';
import { z } from 'zod';
import { parseCron } from '../shared/cron.ts';
import { MAX_VALUE, MAX_INDICATIONS, MAX_PROJECT_ATTACHMENTS } from '../shared/recipes.ts';
import { NotifySchema, type Notify } from './run-schema.ts';
import type { RoutineRecipeRef } from '../shared/api.ts';

/**
 * What a routine is and what a session or the page may propose to make one (spec 6): the schemas,
 * the types they infer and the run settings they share, apart from the file that runs them.
 */

/**
 * How an AI run works (spec 6 «Cómo corre cada ejecución»): the session's modes but
 * Plan, which would wait for an ok nobody gives.
 */
export const ROUTINE_MODES = ['default', 'acceptEdits', 'auto', 'bypassPermissions'] as const;
export type RoutineMode = (typeof ROUTINE_MODES)[number];
const Mode = z.enum(ROUTINE_MODES);
const EffortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
/** `<provider>/<model>` (spec 6), as a session's. */
const ModelSchema = z.string().min(1).max(300);
/** Each file's short print by its path, beside a code print (program-code.ts): what tells a card which files changed. */
const PartsSchema = z.record(z.string().max(2000), z.string().max(64));
/** Where each run works: the project's folder (main) or a new worktree per run. */
const Where = z.enum(['main', 'worktree']);
/** What a run is launched with; absent fields are what older routines ran with. */
/**
 * `assistant`: which assistant runs it; absent, Claude Code (and a Battuta from before, which
 * drops the field, runs it with Claude Code).
 */
const RunSettings = { level: z.enum(LEVELS).optional(), model: ModelSchema.optional(), effort: EffortSchema.optional(), permissionMode: Mode.optional(), where: Where.optional(), assistant: z.enum(KNOWN_ASSISTANTS).optional() };
export interface RunChoice { level?: LevelId; model?: string; effort?: z.infer<typeof EffortSchema>; permissionMode?: RoutineMode; where?: 'main' | 'worktree'; assistant?: AssistantId }
/** What a recipe's run is launched with: its values, files and folders of the project, and indications. */
const RecipeFill = {
  values: z.record(z.string().max(100), z.string().max(MAX_VALUE)).optional(),
  /** Relative to the project; with `folder` now, a plain path in older files (both read). */
  attachments: z.array(z.union([z.string().min(1).max(4096), z.object({ path: z.string().min(1).max(4096), folder: z.boolean() })])).max(MAX_PROJECT_ATTACHMENTS).optional(),
  indications: z.string().max(MAX_INDICATIONS).optional(),
};
const RecipeRefSchema = z.object({ layer: z.string().max(4200).optional(), name: z.string().min(1).max(200), ...RecipeFill });
export const RunChoiceSchema = z.object({
  assistant: z.enum(KNOWN_ASSISTANTS).nullable().optional(), level: z.enum(LEVELS).nullable().optional(), model: ModelSchema.nullable().optional(), effort: EffortSchema.nullable().optional(), permissionMode: Mode.optional(), where: Where.optional(), recipe: z.object(RecipeFill).optional(),
  // Changed on the card by the person (spec 6): when it runs, what an AI one says and its name. The
  // proposal stays as the session wrote it until it is created.
  schedule: z.string().max(200).refine((x) => parseCron(x) !== null, 'bad-schedule').optional(),
  prompt: z.string().max(20_000).optional(),
  name: z.string().trim().min(1).max(200).optional(),
});

/** A flow's folder name in `.battuta-project/flujos/` (spec 6), and a version's fingerprint. */
const FlowName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const Print = z.string().regex(/^[0-9a-f]{64}$/);
/** A full path the person chose with the picker; checked on the disk when it is kept and when a run reads it. */
const ChosenPath = z.string().min(1).max(4096).refine((p) => !p.includes('\0'));
const FlowLimits = z.object({ files: z.number().int().positive().optional(), fileBytes: z.number().int().positive().optional(), totalBytes: z.number().int().positive().optional() }).strict();
/** How each step writes what it leaves (core/flows/writing.ts), by step id; checked again against the flow when chosen. */
const FlowWriting = z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.object({ mode: z.enum(['mismo', 'nuevo', 'por_caso']), keep: z.number().int().min(1).nullable() })).refine((w) => Object.keys(w).length <= 20);
/** The path of each thing that enters, by its entry's id in `flujo.json`: what «Crear» sends, and what the routine keeps. */
const entryId = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const FlowInputPaths = z.record(entryId, ChosenPath);
const FlowInputs = z.record(entryId, z.object({ path: ChosenPath }).strict());
/** The brakes the person turned off for a flow (spec 6, «Los frenos»): only `true` is kept; absent, the brake is on. */
const on = z.literal(true).optional();
const FlowAllow = z.object({ anyFormula: on, runnable: on, noTops: on, otherIndex: on }).strict();

/** What a routine created now gets when its proposal does not say. */
export const NEW_ROUTINE_NOTIFY: Notify = 'files';
/**
 * What propose_routine says of the notice: the default, and that a session never picks
 * another by itself; the card shows it and the person may change it before «Crear».
 */
export const ROUTINE_NOTIFY_NOTE = '`notify` says when a finished run goes to the user\'s Te toca: "files" (if it fails, asks or leaves something new: the default), "problems" (only if it fails or asks) or "always". Leave it out to take the default; set it only if the user asks for another, never by your own choice.';
/** «Crear» on a proposal's card: how each run works, and the notice as the card left it. */
export const AcceptChoiceSchema = RunChoiceSchema.extend({
  notify: NotifySchema.optional(), missed: z.enum(['once', 'skip']).optional(),
  /**
   * A flow: the fingerprints the card showed, of the flow and of its examples (none when it showed no
   * examples): «Crear» is refused if either is another now. And the box when the steps are not fully enclosed.
   */
  flowPrint: Print.optional(), examplesPrint: Print.optional(), confirm: z.boolean().optional(),
  /** A flow: what the person chose with the picker (never a session), and the tops of what it leaves. */
  flowInputs: FlowInputPaths.optional(), flowInput: ChosenPath.optional(), flowOutput: ChosenPath.optional(), flowLimits: FlowLimits.optional(), flowMove: z.boolean().optional(),
  flowWriting: FlowWriting.optional(),
  /** A flow: the brakes the person turned off on the card (never a session). */
  flowAllow: FlowAllow.optional(),
});
/** How a routine made from the page runs, as «Crear» on a card says it, and «Si se pierde». */
export const PageChoiceSchema = AcceptChoiceSchema.omit({ name: true, schedule: true, prompt: true, recipe: true, flowPrint: true, examplesPrint: true, confirm: true }).strict();

/** Local routines and scheduled messages (spec 6). Battuta is the scheduler. */
export const RoutineSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(200),
  projectPath: z.string(),
  /** `flow`: a routine with steps (spec 6); a Battuta from before sets it aside, and it comes back on updating. */
  kind: z.enum(['ai', 'script', 'flow']),
  /** Flow: its folder's name and the version that runs, a fixed copy in the data store. */
  flow: z.object({
    name: FlowName, version: Print,
    /** What the person chose with the picker: what enters, by its entry's id, and where it leaves files with its tops. */
    inputs: FlowInputs.optional(),
    /** A flow with one entry, as a Battuta from before the named entries kept it. */
    input: z.object({ path: ChosenPath }).optional(),
    output: z.object({ path: ChosenPath, limits: FlowLimits.optional(), move: z.boolean().optional(), writing: FlowWriting.optional() }).optional(),
    /** The brakes the person turned off; a Battuta from before drops it, and every brake is on again there. */
    allow: FlowAllow.optional(),
  }).optional(),
  /** AI: what the session is asked each run. */
  prompt: z.string().max(20_000).optional(),
  /** Script: program and arguments, run without a shell. */
  command: z.array(z.string().max(4000)).max(64).optional(),
  /**
   * Script: the print of the code its command runs, as the person approved it (program-code.ts,
   * `commandPrint`), and when. A run whose code prints otherwise does not start. A routine from
   * before has none: its first run asks.
   */
  code: z.object({ print: z.string().max(200), at: z.number(), parts: PartsSchema.optional() }).optional(),
  /**
   * Script in a new worktree: the code its last refused run found there (it is not the project's folder),
   * which the card shows and «Permitir» binds, so the next run, from the same commit, runs.
   */
  codeSeen: z.object({ print: z.string().max(200), parts: PartsSchema.optional(), files: z.array(z.string().max(4000)).max(64).optional(), code: z.object({ file: z.string().max(4000), text: z.string().max(5000) }).optional() }).optional(),
  schedule: z.string().refine((s) => parseCron(s) !== null, 'bad-schedule'),
  missed: z.enum(['once', 'skip']).default('once'),
  /**
   * «Al terminar»: Te toca only when it fails or asks; also when it leaves something new (`files`,
   * what new routines get); or always. Absent in routines from before: «only when it fails or asks».
   */
  notify: NotifySchema.default('problems'),
  paused: z.boolean().default(false),
  ...RunSettings,
  /**
   * A recipe each run launches, instead of `prompt`. Kept as written, whatever it holds:
   * one this version cannot read never sets the routine aside, its runs fail and say why.
   */
  recipe: z.unknown().optional(),
  /**
   * Made from a template of the Office kit: with no model of its own, each run takes the
   * default model of the moment (Ajustes › Modelos), whichever assistant serves it. A previous
   * Battuta drops the mark and runs it with Claude Code's default, as any routine without a model.
   */
  template: z.string().max(80).optional(),
  /**
   * Its version, one more at every change. A routine written before versions counts as 0; a save by
   * hand says which one it read, so it never writes over a later change (spec 4B).
   */
  rev: z.number().int().nonnegative().default(0),
  createdAt: z.number(),
  lastCheck: z.number(),
});
export type Routine = z.infer<typeof RoutineSchema>;

/** A routine's recipe, when this version can read it; null otherwise. */
export function routineRecipe(r: Pick<Routine, 'recipe'>): RoutineRecipeRef | null {
  if (r.recipe === undefined) return null;
  const x = RecipeRefSchema.safeParse(r.recipe);
  return x.success ? x.data : null;
}

/** What a session proposed with `propose_routine` (rule 6: created by talking), waiting for the user's yes. */
export const DraftSchema = z.object({
  name: z.string().min(1).max(200),
  kind: z.enum(['ai', 'script', 'flow']),
  /** A flow: its folder's name in `.battuta-project/flujos/`. */
  flujo: FlowName.optional(),
  schedule: z.string().min(9).max(100),
  prompt: z.string().max(20_000).optional(),
  command: z.array(z.string().max(4000)).max(64).optional(),
  notify: NotifySchema.optional(),
  missed: z.enum(['once', 'skip']).optional(),
  /** «Pedir un cambio»: the routine this proposal replaces. */
  replaces: z.string().max(80).optional(),
  /**
   * A change that moves its routine to another of the person's projects (spec 6): the same routine, its
   * id and runs, there. Who takes the proposal checks the folder is one of theirs; never on a flow.
   */
  projectPath: z.string().min(1).max(4096).optional(),
  /**
   * A flow that takes the place of an AI routine («Pasarla a pasos»): that routine is left as it is
   * until the person accepts, and is paused then (never removed), so «Deshacer» brings it back.
   */
  converts: z.string().max(80).optional(),
  /** How each run works; the user may change them on the card before «Crear». */
  ...RunSettings,
  /** Why the session suggests that model, effort, permissions or place, if it suggests any. */
  why: z.string().max(500).optional(),
  /** A script: what its trial run did, in one line. */
  tested: z.string().max(500).optional(),
  /**
   * A flow: who wrote what each example should give. "user" only when every answer is the user's
   * (their sheet of past cases, or what they confirmed); else "session". The card tells the user.
   */
  answers: z.enum(['user', 'session']).optional(),
  /** A script that sends or publishes something (a mail, another tool): it was not run as a trial. */
  sends: z.boolean().optional(),
  /** An AI routine that launches a recipe; the card fills its values before «Crear». */
  recipe: RecipeRefSchema.optional(),
});

/**
 * «Nueva rutina» from the page (spec 6): an AI routine, a text or an existing recipe, and nothing a
 * session alone may say (a command, the routine it replaces, a template's mark, its notes). Strict:
 * anything else is refused, not dropped.
 */
export const PageDraftSchema = z.object({
  projectPath: z.string().min(1).max(4096),
  name: z.string().trim().min(1).max(200),
  schedule: z.string().max(200).refine((x) => parseCron(x) !== null, 'bad-schedule'),
  prompt: z.string().trim().min(1).max(20_000).optional(),
  recipe: RecipeRefSchema.strict().optional(),
}).strict().refine((x) => (x.prompt === undefined) !== (x.recipe === undefined), 'prompt-or-recipe');
export type PageDraft = z.infer<typeof PageDraftSchema>;
export const ProposalSchema = z.object({
  id: z.string(), sessionId: z.string(), projectPath: z.string(), draft: DraftSchema, createdAt: z.number(),
  /** A flow: the folder its draft was read from (the session's, a worktree perhaps) and the fingerprint read then. */
  cwd: z.string().max(4096).optional(), flowPrint: Print.optional(),
});
export type Proposal = z.infer<typeof ProposalSchema>;
