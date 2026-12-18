/**
 * Biblioteca: what makes the agents work well, in open formats, by layer. «Tuya» is
 * written by Battuta; a project's `.claude/skills` and the person's `~/.claude/skills` («Tuyas en
 * Claude Code») are shown read only.
 */
/** `builtin`: the recipes that come with Battuta (the Office kit), read-only. */
export type LibraryLayerKind = 'library' | 'builtin' | 'project' | 'claude-user';
export type LibraryPieceKind = 'skill' | 'agent' | 'command';
export interface LibraryPieceView {
  kind: LibraryPieceKind;
  name: string;
  description: string;
  /** The session with its draft of this piece open, if any (a save by hand waits for it). */
  editing?: { sessionId: string } | null;
  /** Off: kept, but not handed to the sessions. */
  enabled: boolean;
  /** Marked as a recipe in its metadata (E2); `modelMayUse`: «Claude también puede usarla por su cuenta». */
  recipe: boolean;
  modelMayUse: boolean;
  /** What does not follow the standard, as codes (`bad-name`, `no-description`…). */
  problems: string[];
  /** How a session calls it: `/battuta:<name>` for the Library's, `/<name>` for the others. */
  invocation: string;
  /** Other layers with a piece of the same name (the duplicate-name warning, E3). */
  sameNameIn: { layer: string; kind: LibraryLayerKind; label: string }[];
  /** A project skill Claude Code does not show because one in ~/.claude/skills has its name. */
  hiddenByClaudeUser?: boolean;
  /** A link in «Tuya»: handed over, but changed where it points (Battuta never writes through it). */
  linked?: boolean;
  /** A recipe's title on screen (metadata `battuta-title`). */
  title?: string;
  /** A recipe that needs at least one file (metadata `battuta-attachments: "required"`). */
  needsFiles?: boolean;
  /** Its front matter says `disable-model-invocation: true`: only the user launches it (shown in Recetas as a hint). */
  manualOnly?: boolean;
}
export interface LibraryLayerView {
  /** Fixed ids inside, labels on screen: `user-local`, `project:<path>`, `claude-user`. */
  id: string;
  kind: LibraryLayerKind;
  writable: boolean;
  folder: string;
  /** A project layer: its project. */
  project?: { path: string; name: string };
  pieces: LibraryPieceView[];
}
export interface SkillDraft {
  name: string;
  description: string;
  instructions: string;
  /** Changes the skill of that name in «Tuya» instead of adding one. */
  replaces: boolean;
  /** One line: what changed and why. */
  why?: string;
  /** A change: the skill as it is now, so the card shows what changes (the card is the only gate). */
  before?: { description: string; instructions: string; recipe?: { title?: string; fields: RecipeDraft['fields']; needsFiles: boolean } };
  /** Proposed with propose_recipe: saved marked as a recipe, with its form. */
  recipe?: RecipeDraft;
}
/** A recipe's own part of a proposal: its title, form fields (all required), files and the model switch. */
export interface RecipeDraft {
  title?: string;
  /** Each option a text, or a stable value with its label. */
  fields: { id: string; title: string; description?: string; options?: (string | { value: string; label: string })[]; required?: boolean }[];
  needsFiles: boolean;
  /** «Claude también puede usarla por su cuenta»: off unless the session or the user turns it on. */
  modelMayUse: boolean;
}

/**
 * Recetas: what Recetas lists. A recipe of «Tuya», or a skill of another layer that only
 * the user launches (`hint`, `disable-model-invocation: true`), with its form as it is now.
 */
export interface RecipeView {
  layer: string;
  layerKind: LibraryLayerKind;
  /** The session with its draft of this recipe open, if any (a save by hand waits for it). */
  editing?: { sessionId: string } | null;
  /** A project layer's: its project (its skill is only there, so it launches only there). */
  project?: { path: string; name: string };
  name: string;
  title: string;
  description: string;
  invocation: string;
  writable: boolean;
  enabled: boolean;
  /** Not marked as a recipe: a skill from elsewhere with `disable-model-invocation: true`. */
  hint: boolean;
  modelMayUse: boolean;
  fields: RecipeFieldView[];
  needsFiles: boolean;
  /** The skill's and the form's problems, as codes; `canLaunch` false when one keeps it from launching. */
  problems: string[];
  canLaunch: boolean;
  linked?: boolean;
  /**
   * A recipe of the kit whose name a piece of «Tuya» takes: `copy`, a recipe (the person's copy,
   * which is what runs); `taken`, a plain skill (it keeps the name in the sessions, so the kit's
   * cannot run). Either way it is not launched from here.
   */
  replaced?: 'copy' | 'taken'; kitChanged?: true;
  /** A copy of a kit recipe whose included one changed since it was made: Recetas says so, with «Ver qué cambió». */
}
export interface RecipeFieldView { id: string; title: string; description?: string; options?: string[]; /** What each option shows (a list with stable values). */ optionLabels?: string[]; required: boolean }
export interface RecipesView { recipes: RecipeView[]; proposals: SkillProposalView[]; bridge: LibraryBridgeView }
/** A file or folder of the project a routine's recipe takes: a path (in older files) or with its kind, for the cards. */
export type RecipeAttachmentRef = string | { path: string; folder: boolean };
export const attachmentPath = (a: RecipeAttachmentRef): string => (typeof a === 'string' ? a : a.path);
/** A recipe attached to a routine: what each run launches, checked at every run. */
export interface RoutineRecipeRef {
  layer?: string;
  name: string;
  values?: Record<string, string>;
  /** Files and folders of the routine's project, relative to it. */
  attachments?: RecipeAttachmentRef[];
  indications?: string;
}
/** A session a session proposed with propose_session (spec 6): it answers to the one that proposed it. */
export type { SessionDraft } from '../proposal-cards.ts';
export interface SessionProposalView { id: string; sessionId: string; projectPath: string; draft: import('../proposal-cards.ts').SessionDraft; createdAt: number }

/** Groups of what a folder's settings run, as the trust dialog lists them. */
export type { FolderTrustGroups, FolderTrustView } from '../folder-trust.ts';

export interface SkillProposalView { id: string; sessionId: string; draft: SkillDraft; createdAt: number }
/**
 * The bridge to Claude Code: `ok` when the last check found the package loaded;
 * `blocked` when the managed settings forbid it (disableSideloadFlags); `broken` when it
 * did not load; `unknown` until a session has started. `claude`: the installed CLI and whether it is
 * older than the bridge needs, so the SDK's own copy is used.
 */
export interface LibraryBridgeView {
  state: 'ok' | 'blocked' | 'broken' | 'unknown';
  claude: { version: string | null; min: string; tooOld: boolean; usingBundled: boolean };
}
export interface LibraryView { layers: LibraryLayerView[]; proposals: SkillProposalView[]; bridge: LibraryBridgeView }
export interface LibraryImportResult { added: string[]; replaced: string[]; skipped: { name: string; why: string }[] }
