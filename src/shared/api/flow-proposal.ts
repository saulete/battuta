import type { StepCoverage } from './routines.ts';

/**
 * What the card of a flow routine shows (plan of Flujos, P8a), built by the server so the page only
 * paints it: the steps with their own words, the model of each AI step and the service a case's text
 * goes to, the examples' result of this exact version, what it reads and where it leaves things, what
 * asks for a click, and this computer's enclosure with the box it needs. The same view, from the
 * stored copy, is «Qué hace» on a routine's sheet. Everything that came from the flow's files is data:
 * the page paints it as text.
 */

/** One step, as the person reads it: never the words «Python», «script» or «JSON» (the page names them). */
export interface FlowCardStep {
  id: string;
  /** `code`: a code step, the same every time (`place`: a `dejar` step, counted apart); `ai`: with AI; `approval`: asks the person for a click. */
  kind: 'code' | 'ai' | 'approval';
  /** The one or two sentences the session wrote for the person, as written. */
  explica: string;
  /** Runs only when this holds (`comparar.estado != correcta`); absent: always. */
  when?: string;
  /**
   * What the step does if it fails: `seguir`, it leaves the failure in `fallo` and the steps after
   * it run; `parar`, or absent, the case stops and the next run takes it again.
   */
  si_falla?: 'parar' | 'seguir';
  /**
   * The flow is being written (`Nuevo flujo`): this step's file is not there yet, so the drawing
   * says «por escribir». Absent once the file is there (and always on a proposal's card).
   */
  pending?: true;
  /** A code step that runs once for the whole run (the day's sheet), not per case. */
  perRun?: boolean;
  /** The code step that splits what the person chose into cases (files, rows, clients), first, once per run. */
  split?: boolean;
  /**
   * A step that leaves the case's own file in a folder (and name) an earlier step said, inside the
   * folder chosen for what the flow leaves: copied, or moved when the person chose it (`chosen.move`).
   */
  place?: boolean;
  /**
   * An AI step: reading a case's document or writing a text, its model, and where the text goes.
   * `own`: the model written on the step itself (`modelo` in flujo.json); absent when it takes the
   * routine's or none, which is what «Por defecto» chooses. `model`: what runs, resolved.
   */
  ai?: { mode: 'read' | 'write'; model: string | null; own?: string | null; service: FlowCardService | null };
  /** A code step: the project's files it reads, and the folder it leaves what it makes in. */
  reads?: string[];
  writes?: string;
  /** An approval: the fields the person sees and the outputs to choose from. */
  fields?: string[];
  /** `edits`: this output lets the person change a text that goes on to the steps after the click. */
  outputs?: { id: string; text: string; edits?: boolean }[];
  /** What the step reaches beyond this computer; absent: nothing (spec 6, «Pasos que salen a internet»). */
  reach?: FlowStepReach;
}

/** What a step reaches beyond this computer: the card says it before «Crear», step by step. */
export interface FlowStepReach {
  /** A code step's internet: any site, or only the sites it names. */
  internet?: 'any' | string[];
  /** An AI step reads web pages (`leer_web`). */
  readsWeb?: boolean;
  /**
   * The tools of the person's connectors: a `conector` step's one (`call`), or the ones an AI step may
   * use, under the person's permissions. `search`: the connector searches the web (Brave Search).
   * `reads`: the connector marks the tool as one that only looks up; unmarked, it may change things.
   */
  tools?: { connector: string; tool: string; search?: boolean; reads?: boolean }[];
  /** A `conector` step: it calls its tool with the case's data, no AI. */
  call?: boolean;
  /** An AI step's most uses of its tools per case, when the flow declares it (`usos`). */
  uses?: number;
  /**
   * A code step that goes out runs loose here (no enclosure): it reaches this computer and any site,
   * whatever it declares. Enclosed, it goes out only through Battuta's proxy, to the sites it declares.
   */
  local?: boolean;
  /** Enclosed, and whoever runs Battuta lets flows reach the private network: said on its line. */
  privateNetwork?: boolean;
}

/** A Python library the flow installs: its name and exact version, and the index it comes from when it is not PyPI. */
export interface FlowCardLibrary { name: string; version: string; index?: string }

/**
 * The brakes the person turned off for a routine (spec 6, «Los frenos»), each on by default: any
 * formula (and what a document fetches from outside when it opens), documents with macros and files
 * that run, no tops for what it leaves, and libraries from the index the flow names besides PyPI.
 * Only the ones turned off are present.
 */
export interface FlowAllowView { anyFormula?: true; runnable?: true; noTops?: true; otherIndex?: true }

/** The tops of what a flow leaves for the person: how many files, and how big each and all of them (bytes). */
export interface FlowOutputLimits { files: number; fileBytes: number; totalBytes: number }

/**
 * How a step writes the files it leaves where the person chose: `mismo`, the same file replaced each
 * run (Battuta keeps its earlier versions apart); `nuevo`, a new one each run, the last `keep` kept
 * (null: all); `por_caso`, one per case, all kept.
 */
export type FlowWritingMode = 'mismo' | 'nuevo' | 'por_caso';
export interface FlowWriting { mode: FlowWritingMode; keep: number | null }

/** A step that leaves files in the folder chosen, as the card offers how it writes them: what the flow proposes. */
export interface FlowOutputWrite extends FlowWriting {
  step: string;
  /** The step's own words for the person. */
  explica: string;
  /** Once for the whole run (a sheet, a report), not per case. */
  perRun: boolean;
}

/** The service an AI step sends each case's text to: its provider, by id and name. */
export interface FlowCardService { provider: string; name: string }

/** A trial of the examples (try_flow or «Probar»), whole: every example, not stopped. */
export interface FlowCardTrial {
  passed: number;
  total: number;
  /** How many would ask for a click. */
  approvals: number;
  costUsd: number;
  /** A provider did not say what it cost. */
  costUnknown: boolean;
  /** How long the whole trial took, measured; null for a trial recorded before it was kept. */
  ms: number | null;
  at: number;
  /** How much of the code steps were enclosed when it ran. */
  enclosure: StepCoverage;
}

export interface FlowCardExamples {
  /**
   * How many examples there are, and the fingerprint of all of them: «Crear» sends it back as
   * `examplesPrint` (nothing when the card shows no examples), and a different one is refused, as
   * with the flow's.
   */
  count: number;
  print: string;
  /** The newest whole trial of this exact version with these examples; null: «sin probar con esta versión». */
  trial: FlowCardTrial | null;
  /**
   * For a change of a routine: how its examples differ from the ones its version was accepted with
   * («antes 60, ahora 58», «cambió lo que debía salir en 3»); null when they are the same or unknown.
   */
  changed: { before: number; now: number; answersChanged: number } | null;
  /**
   * Who wrote what each example should give: the person (their sheet of past cases, or their word),
   * or the session. The card says «ya conoces» only for the person's; absent (a routine from before,
   * an included flow): it says neither.
   */
  by?: 'user' | 'session';
}

/** This computer and the code steps (plan of Flujos, §3). */
export interface FlowCardEnclosure {
  /** The flow has steps of code; without them there is nothing to enclose and no box. */
  hasCode: boolean;
  coverage: StepCoverage;
  /** The box is required before «Crear»: the code steps are enclosed only in part, or not at all. */
  needsConfirmation: boolean;
  /**
   * Several people share this Battuta and it does not enclose the code steps fully: the box is
   * asked as for one person, and the card warns that a step then reads what the server's account
   * reads, everyone's files too; whoever creates the routine decides.
   */
  shared?: boolean;
  /** On Linux without bubblewrap: what to install to enclose them. */
  install?: 'bubblewrap';
  /**
   * A code step goes out to the internet: on a Mac, where a step can read other programs' settings
   * (keys among them), it could now send them; the card says it next to the box.
   */
  online?: boolean;
  /**
   * Several people share this Battuta and a code step goes out: it reaches the server's own network
   * and the others' services. The card warns, and «Crear» needs the box.
   */
  sharedOnline?: boolean;
}

export interface FlowProposalView {
  /** The flow's folder name in `.battuta-project/flujos/`. */
  flow: string;
  /** The fingerprint of what the card shows: «Crear» sends it back, and a different one is refused. */
  print: string;
  /** How the flow names one case and many («factura», «facturas»). */
  noun: { one: string; many: string };
  steps: FlowCardStep[];
  /** Where the cases come from (a folder of the project and the file pattern); both empty for a flow with `input`. */
  cases: { folder: string; pattern: string };
  /**
   * One thing the person points the flow at with the picker, inside or outside the project: a folder
   * or a file, with the flow's own words for it. The first one, for a flow with one thing; null for a
   * flow of the first form (`cases`). «Crear» sends the path chosen of each as `flowInputs`, by id.
   */
  input?: FlowInputView | null;
  /** Every thing that enters, each with its own picker and its id (`flowInputs` in «Crear»). Empty for the first form. */
  inputs?: FlowInputView[];
  /**
   * The flow leaves files where the person chooses with the picker (`flowOutput` in «Crear»), any kind
   * but nothing that runs when opened, each run under a new name with its date and time; with the
   * tops by default, which the person may raise up to `ceilings` (`flowLimits`). Null: it leaves none for the person.
   */
  output?: {
    explica: string; limits: FlowOutputLimits; ceilings: FlowOutputLimits; places?: boolean;
    /** The steps that leave files there, each with how the flow proposes they are written (`flowWriting` in «Crear» changes it). */
    writes?: FlowOutputWrite[];
    /** The versions Battuta keeps of a file written as `mismo`, for how many days, and the most files `keep` may say. */
    versions?: { perFile: number; days: number };
  } | null;
  /** Every file of the project a step reads, and every folder a step leaves things in. */
  reads: string[];
  writes: string[];
  /**
   * The Python libraries the flow installs, in the order it declares them (its dependencies too):
   * the card and «Qué hace» say them as «Instala: python-docx 1.1.2 · openpyxl 3.1.5». Empty: none.
   * Battuta installs them when the person accepts the version, never when it runs.
   */
  libraries: FlowCardLibrary[];
  /** The examples, or why they cannot be read (`examplesProblem`): then the card says it has none. */
  examples: FlowCardExamples | null;
  examplesProblem?: string;
  enclosure: FlowCardEnclosure;
  /** The flow on the disk is not what the session proposed: the card shows what is there now. */
  changedSinceProposed: boolean;
  /**
   * A change of a routine that reaches more than its version did (internet, a site, a tool), step by
   * step: the card says it as new. Absent: nothing new, or not a change.
   */
  reachAdded?: { step: string; reach: FlowStepReach }[];
  /** «Probar» is running for this card now. */
  trying: boolean;
  /**
   * «Pasarla a pasos»: the AI routine this flow would take the place of, and what its own latest
   * runs measured (cost and time per run, each from the runs that have it; null when none does).
   * Never an estimate: the flow's side is the trial of its examples, shown only once it ran.
   */
  converts?: FlowConvertsView;
}

/** The AI routine a flow proposal takes the place of, as its card compares them. */
export interface FlowConvertsView {
  id: string;
  name: string;
  /** Already paused before the proposal: «Deshacer» leaves it paused. */
  paused: boolean;
  /** How many of its finished runs were measured. */
  runs: number;
  costUsd: number | null;
  ms: number | null;
}

/** One thing that enters a flow, as the card shows it and «Crear» sends it. */
export interface FlowInputView {
  /** The entry's id in `flujo.json`, which the routine's choice is kept by. */
  id: string;
  kind: 'folder' | 'file';
  explica: string;
  /** A file's extensions, like `.csv`: the picker filters with them and the server checks them. */
  accept?: string[];
}

/**
 * What a flow remembers between runs («Memoria del flujo», Ajustes of a routine with steps): the
 * JSON object its split and its end steps read as `estado.json`, when it was saved, and whether an
 * earlier version is kept to go back to.
 */
export interface FlowMemoryView {
  estado: Record<string, unknown>;
  at: number | null;
  canGoBack: boolean;
}

/** «Qué hace» on a flow routine's sheet: the stored copy as the card showed it, how it was accepted, and whether the project's draft changed. */
export interface FlowRoutineView extends Omit<FlowProposalView, 'changedSinceProposed' | 'trying' | 'converts'> {
  acceptance: 'enclosed' | 'partial' | 'confirmed';
  acceptedBy: string;
  acceptedAt: number;
  /**
   * The routine's own model: what a step of AI without `modelo` runs, and what «Por defecto» on its
   * card means. Absent when the routine names none (its runs then have no model unless the step says one).
   */
  defaultModel?: string | null;
  /** The draft in the project is not this version (or is not there): «hay cambios sin publicar». */
  draftChanged: boolean;
  /**
   * Whether a run may start on this computer now: `ok`, or `needs-confirmation` (the box, again,
   * for this computer).
   */
  runs: 'ok' | 'needs-confirmation';
  /** What the person chose when it was created: each thing that enters, and where it leaves files with the tops in force. */
  chosen?: {
    inputs?: { id: string; path: string | null }[]; input?: string | null; output: string | null; limits: FlowOutputLimits | null; move?: boolean; allow?: FlowAllowView;
    /** How each step in `output.writes` writes now, by step id: the person's choice, else the flow's. */
    writing?: Record<string, FlowWriting>;
  };
}

/**
 * What «Crear» sends for a flow (POST /api/routines/proposals/:id/accept): what the card showed, so
 * the server keeps that and nothing else, the box, and what the person changed on the card.
 */
export interface FlowAcceptChoice {
  /** The card's `print`. */
  flowPrint: string;
  /** The card's `examples.print`; left out when the card shows no examples. */
  examplesPrint?: string;
  /** The box, where `enclosure.needsConfirmation`. */
  confirm?: boolean;
  /** The path chosen of each thing that enters, by its id (a folder or a file, never written by a session). */
  flowInputs?: Record<string, string>;
  /** A flow with one entry, as older clients sent it. */
  flowInput?: string;
  /** The folder chosen with the picker for what the flow leaves, where the card has `output`. */
  flowOutput?: string;
  /** Other tops than the card's, within its `ceilings`. */
  flowLimits?: Partial<FlowOutputLimits>;
  /**
   * Where `output.places`: move the cases (copy them and remove the original) instead of copying
   * them. It removes files of the person's, so the card says it and it is never the default.
   */
  flowMove?: boolean;
  /** How a step of `output.writes` writes, where the person chose otherwise than the card proposes, by step id. */
  flowWriting?: Record<string, FlowWriting>;
  /** The brakes the person turned off on the card; absent: all on. A flow whose libraries name another index needs `otherIndex`. */
  flowAllow?: FlowAllowView;
  name?: string;
  schedule?: string;
  notify?: 'problems' | 'files' | 'always';
  missed?: 'once' | 'skip';
}

/** «Crear» refused because the flow or its examples changed on the disk since the card read them: the card again, as it is now. */
export interface FlowChangedView { error: 'flow-changed'; card: FlowProposalView }

/**
 * «Nuevo flujo»: the flow a session is writing in `.battuta-project/flujos/`, read from the disk as
 * it is now, to draw its steps beside the chat. Nothing of it runs. `ready`: its flujo.json passes
 * the format and the steps are the card's own; otherwise, what of it can be drawn already.
 */
export interface FlowSketchView {
  flow: string;
  ready: boolean;
  steps: FlowCardStep[];
  /** How the flow names one case and many, once it says it. */
  noun: { one: string; many: string } | null;
}

/** The session's drawing: null while it has written no flow yet. */
export interface FlowDraftView { sketch: FlowSketchView | null }
