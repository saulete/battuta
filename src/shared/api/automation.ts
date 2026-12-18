/** A clean trial of a session's draft (spec 6): what ran, how it went and what it left. */
export interface BuilderTrialView {
  id: string; sessionId?: string; kind: 'ai' | 'script'; startedAt: number; endedAt?: number; cwd: string;
  status: 'running' | 'asked' | 'ok' | 'failed' | 'denied' | 'interrupted' | 'cancelled';
  said?: string; files?: { path: string; at: number }[]; logPath?: string; durationMs?: number; error?: string;
  /** A script's trial: its exit code (null when it was stopped or could not start). */
  exitCode?: number | null;
  /** It ran without the project's settings (the person said so at the trust gate). */
  withoutSettings?: boolean;
  /**
   * The orders it was allowed once, each with what the card would save and whether it was saved
   * already: its card offers the ones still to decide as rules.
   */
  rules?: { id: string; rule: string; tool?: string; at: number; saved?: 'exact' | 'args'; ruleId?: string }[];
}

/** The form the tab sends with a message: the draft it is making, before it is a proposal. */
export type AutomationForm = Omit<import('../chat.ts').RoutineDraft, 'kind' | 'assistant'> & {
  kind: 'text' | 'recipe' | 'script';
  projectPath: string;
  assistant?: 'claude-code' | 'opencode' | null;
};

/** What a draft makes: a routine, or a recipe or skill of «Tuya». */
export type AutomationKind = 'routine' | 'recipe' | 'skill';
/** The element a draft is a change of, as the page that discards it knows it: a routine's id or a piece's name. */
export type AutomationElement = { kind: 'routine'; id: string } | { kind: 'piece'; name: string };
/** The form of a recipe or skill draft, as the Library's editor holds it (`piece` says which). */
export interface PieceFormView {
  piece: 'recipe' | 'skill'; name: string; description: string; instructions: string;
  title?: string; fields?: import('../recipes.ts').FieldDraft[]; needsFiles?: boolean; modelMayUse?: boolean;
}
/** What propose_recipe or propose_skill left in a draft, as the Library checked it. */
export interface PieceDraftView {
  name: string; description: string; instructions: string; why?: string;
  recipe?: { title?: string; fields: import('../recipes.ts').FieldDraft[]; needsFiles: boolean; modelMayUse: boolean };
}

/** What the «Automatizar» tab reads of one session's automation: its one draft, of any kind, and what it made. */
export interface AutomationView {
  sessionId: string;
  /** The open draft, or null: the tab is empty and offers to start one. */
  draft: {
    form: AutomationForm | null;
    proposal: { id: string; draft: import('../chat.ts').RoutineDraft; at: number } | null;
    savedAt: number | null;
    trials: BuilderTrialView[];
    /** A change: the routine it changes. */
    routineId?: string;
    /**
     * The routine was saved from elsewhere since this change started: whether the draft holds edits
     * of its own (then the page asks before reloading; without them it reloads).
     */
    routineChanged?: { edited: boolean };
    /**
     * The form as the person left it in the tab (E2), with the proposal it shows, the fields changed
     * by hand since and the proposals declined; `at` is the server's time it was kept.
     */
    /** `appliedSends`: the proposal the form applied, kept since a newer one came, sends or publishes something. */
    page?: { form: AutomationForm | null; replaces?: string; appliedFrom?: string; handled?: string; touched?: string[]; declined?: string[]; appliedSends?: true; at: number };
    /** Which draft this is: the tab keeps its form only onto the draft it was editing. */
    id?: string;
    /** What it makes (absent: a routine). `form` and `proposal` are a routine's; a recipe's or skill's go below. */
    kind?: AutomationKind;
    /** A recipe's or skill's form as last sent, when that is what the draft holds. */
    pieceForm?: PieceFormView | null;
    /** The newest proposal, when it came from propose_recipe or propose_skill (then `proposal` is null). */
    pieceProposal?: { id: string; kind: 'recipe' | 'skill'; draft: PieceDraftView; at: number };
    /** A change of this piece of «Tuya» («Pedir un cambio»); the server keeps its fingerprint. */
    pieceName?: string;
    /** What that piece was when the change loaded it: saving it as the other kind is a conversion. */
    pieceKind?: 'recipe' | 'skill';
    /** The pieces of «Tuya» this draft's proposals named, as they are there: a save may go over one of them, as that kind. */
    pieceOffers?: { name: string; kind: 'recipe' | 'skill' }[];
    /** That piece was saved from elsewhere since: whether the draft holds edits of its own. */
    pieceChanged?: { edited: boolean };
    /** The tab's own recipe or skill form, as the person left it (`page.form` is a routine's). */
    pagePieceForm?: PieceFormView | null;
  } | null;
  /** What this session made, oldest first: the icons and «Creado en esta sesión». `id`: a routine's id, or a piece's name. */
  creations: { kind: AutomationKind; id: string; name: string; missing?: true }[];
}
