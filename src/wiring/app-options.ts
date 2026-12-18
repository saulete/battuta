import type { DialogAnswer } from '../system/confirm-dialog.ts';
import type { PeerOwner } from '../system/peer-owner.ts';
import type { OtherInstancesView } from '../shared/api.ts';
import type { Engine } from '../engine/engine.ts';
import type { Tenancy } from '../core/tenancy.ts';
import type { spawnPty } from '../system/pty.ts';
import type { TerminalLimits } from '../server/terminals.ts';
import type { OsTrash } from '../system/os-trash.ts';
import type { ReleaseLook } from '../core/release-check.ts';
import type { SwitchPlan } from '../system/release-switch.ts';
import type { Commands, GitRun, HelperPlan, StepResult } from '../system/self-update.ts';
import type { InstalledCheck } from '../system/release-install.ts';

/** What createApp is started with (src/wiring.ts): the environment, and what tests replace. */
export interface AppOptions {
  env?: Record<string, string | undefined>;
  /** This start took a stale lock of another machine: Estado says so while this process runs. */
  lockTakenFrom?: { host: string; at: number };
  /** 0 picks a free port (tests). Default: the port in settings. */
  port?: number;
  webRoot?: string;
  onShutdown?: () => void;
  /** Ajustes › Servidor «Reiniciar ahora»: stop so the container starts again. Default: onShutdown. */
  onRestart?: () => void;
  /** The engine; tests pass the fake one. Default: the Agent SDK. */
  engine?: Engine;
  /** Tests: OpenCode's program, instead of the one downloaded and checked (a fake ACP agent). */
  opencodeProgram?: () => Promise<string>;
  /** Tests: the release OpenCode's program comes from, this system's key in it and the network to fetch it. */
  opencodeDownload?: { release: import('../system/assistant-binary.ts').BinaryRelease; platform: string; fetch: import('../system/releases.ts').Fetch };
  /** Tests: a flow routine's ports and this computer's enclosure (wiring/flow-routines.ts). */
  flowTest?: import('./flow-routines.ts').FlowRoutinesDeps['test'];
  /** Tests: the assistant and model the included flows use, instead of the first ready one. */
  includedFlowTest?: { assistant: import('../shared/assistants.ts').AssistantId | null; model: string | null };
  /** Tests: where the routines' Python comes from (wiring/python.ts). */
  pythonDownload?: import('./python.ts').PythonDownload;
  /** Tests: OpenCode's sessions run on this engine instead of its program (still only where it may be on). */
  opencodeEngine?: Engine;
  /** Tests: how long a trial may wait for a permission before it is cut (30 minutes). */
  trialAskMs?: number;
  /** Tests: a script trial's time limit (a run's, one hour). */
  scriptTrialLimitMs?: number;
  /** Tests: how long the extension's store may take to answer before it is left out (10 s). */
  dataStoreWaitMs?: number;
  /** Tests only, in code: the store instead of the SQLite in the data folder (the common battery's Postgres), one person still. */
  testDataStore?: () => import('../core/data-store.ts').DataStore;
  /** Tests only, in code: false clears the passes scheduled at start, so a sweep of the routes sees only what they write. */
  passes?: false;
  /**
   * Tests only, in code: the screens (route names) the page makes break while drawing, to prove a
   * broken screen never blanks the app. Never set by an environment variable, a setting, a route or
   * an address: only a test that builds the app passes it.
   */
  testFailScreens?: string[];
  /** Tests only: force the mail module on, whatever the starting point. */
  mailOn?: boolean;
  /** Tests only, in code: the MX lookup that says where a domain's mail lives, instead of the system's. */
  mailResolveMx?: import('../core/mail/index.ts').ResolveMx;
  /** Tests only, in code: the gap between two checks of the same mail account or server (2 s). */
  mailCheckGapMs?: number;
  /** Tests only, in code: a local authority that imitates Microsoft's sign-in for mail. */
  mailOAuthAuthority?: string;
  /** Tests only, in code: a mail provider's servers pointed at the local test servers. */
  mailPresets?: Record<string, { imap?: { host: string; port: number; tls: 'implicit' | 'starttls' | 'plain' }; smtp?: { host: string; port: number; tls: 'implicit' | 'starttls' | 'plain' } }>;
  /** For tests: how long an extension's launcher may take to prepare or start an assistant (2 minutes). */
  launcherLimitMs?: number;
  /** Tests: a secret store in memory instead of the system's, and a fake network for providers. */
  secrets?: import('../system/secrets.ts').Secrets;
  fetch?: import('../core/providers/index.ts').Fetch;
  /** Tests: «Abrir» recorded instead of handed to the system's app. */
  openPath?: (abs: string) => Promise<void>;
  /** Tests: «Mostrar en el Finder / Explorador» recorded instead of handed to the file manager. */
  reveal?: (abs: string) => Promise<void>;
  /**
   * «Borrar el proyecto…»: the Mac's Trash, or null for Battuta's own (a server). Tests
   * pass a stand-in, never the real Trash. Default: the system's on macOS, Battuta's elsewhere.
   */
  osTrash?: OsTrash | null;
  /**
   * Tests and the demo: another checkout to update, other commands, and the hand-over to
   * the helper recorded instead of run. Default: the folder this code runs from, npm and the helper.
   */
  /**
   * `startTimeoutMs`: for each git call that reads what Battuta started with (default 5 s; tests).
   * `git`: the runner of those calls (tests pass one that reports a time-out at once).
   */
  selfUpdate?: { checkout?: string; commands?: Partial<Commands>; handOver?: (plan: HelperPlan) => Promise<StepResult>; pollMs?: number; startTimeoutMs?: number; git?: GitRun };
  /** Tests: the conversions' limits (on a busy machine a big one can take longer than 30 s). */
  exporter?: import('../system/export/exporter.ts').ExporterOptions;
  /** Tests: the local connectors' waits (a start on a busy machine can take more than 10 s), or a catalogue and its store. */
  connectors?: Omit<Partial<import('../core/connectors.ts').ConnectorsOptions>, 'access'>;
  /** Published versions: tests replace the look at GitHub; the address and the keys stay the code's. */
  release?: {
    /** Tests: taking a version, and the hand-over to the helper. */
    install?: (bytes: Buffer, sig: Buffer) => Promise<{ version: string; path: string }>;
    handOver?: (p: { from: string; to: string }) => Promise<{ ok: boolean; detail: string }>;
    /** Tests: the helper's start, with the plan it gets (the hand-over itself runs as in the app). */
    launchHelper?: (plan: SwitchPlan) => Promise<{ ok: true; pid: number } | { ok: false; detail: string }>;
    look?: (signal: AbortSignal) => Promise<ReleaseLook>;
    /** Tests: whether the code carries trusted keys (default: RELEASE_KEYS is not empty, or `look` is given). */
    signed?: boolean;
    /** Tests: the check of the downloaded version that runs, and when it runs (default: 3 minutes after the start). */
    verifyRunning?: () => Promise<InstalledCheck>;
    verifyAfterMs?: number;
  };
  /** Tests: the terminals' shell recorded instead of started, and other limits. Default: node-pty, TERMINAL_LIMITS. */
  terminal?: { spawn?: typeof spawnPty; limits?: Partial<TerminalLimits> };
  /** Folder trust, for tests: called between the start's check and its second read, right before the spawn. */
  folderTrust?: { beforeRecheck?: () => Promise<void> };
  /**
   * The four answers: who acts, where their data lives, how a
   * process starts as them, and where an action is audited. Default: this machine's one person, in
   * BATTUTA_HOME. With another one, the data root replaces BATTUTA_HOME and the audit is told.
   */
  tenancy?: Tenancy;
  /** Estado's other Battutas on this computer (tests: never the real `ps`). */
  otherInstances?: () => Promise<OtherInstancesView>;
  /** Tests: the OS notification runs even with the fake engine (the tenancy's launcher records it). */
  nativeNotifications?: boolean;
  /**
   * «Entrar en este equipo»: tests pass a recorded dialog and who opened the connection, never
   * the system's. Without it, the fake engine (tests, the demo) turns the button off.
   */
  localSignIn?: { available: boolean; owner: (req: import('node:http').IncomingMessage) => Promise<PeerOwner>; dialog: (digits: string, signal: AbortSignal) => Promise<DialogAnswer> };
  /** Tests: how sessions.json is written (made to fail) and how soon it is tried again. */
  sessionsStore?: { writeJson?: (file: string, data: unknown) => Promise<void>; saveRetryMs?: number[] };
}
