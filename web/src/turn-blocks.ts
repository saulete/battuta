import type { Card } from './sessions.ts';
import { finishedBlock, turnBlockOf } from './session-order.ts';
import type { CapWait } from './coordinator-cap.ts';
import type { FlowWaitingGroup } from './flows-cards.ts';
import type { MailRoutineAskView } from '../../src/shared/mail-routine-send.ts';
import type { AppTurnRow } from './app-kit/list.ts';
import type { TurnProposal } from './turn-proposals.ts';
import { taskInReview, type TaskProposalView, type TaskView } from '../../src/shared/tasks.ts';
import type { DeliverableRow, ExternalLive, RepoTrustPendingView, RunView, ScheduledView, SessionProposalView, SessionSummary } from '../../src/shared/api.ts';

/**
 * Te toca's three blocks (spec 6), by urgency, not by kind:
 * - `waiting`, «Te esperan»: something is stopped and only the person unblocks it (a permission, a
 *   question, a plan, a turn that failed or was cut, an answer its coordinator did not collect, a
 *   routine that failed or asks).
 * - `see`, «Para ver»: a result ready, that blocks nothing (a turn that ended well, what a routine left).
 * - `later`, «Para luego»: what the person set aside from «Para ver»; it leaves only with «Ya está».
 */
export type Block = 'waiting' | 'see' | 'later';

/** A session's card: a turn that ended well is to see; everything else waits for the person (session-order.ts). */
export const cardBlock = (c: Card, expired: boolean): Exclude<Block, 'later'> =>
  c.kind === 'stopped' ? finishedBlock(c.session, expired) : 'waiting';

/**
 * A chat opened from Te toca and left without writing goes to «Para luego» only when its card was in
 * «Para ver»: a turn that ended well, not one its coordinator failed to collect (`expired`). What
 * waits in «Te esperan» (a question, a cut or failed turn) stays there.
 */
export const setAsideOnLeave = (s: Pick<SessionSummary, 'status' | 'unseen' | 'asks' | 'interrupted' | 'lastTurnOk'>, expired: boolean): boolean =>
  turnBlockOf(s, expired) === 'see';

/**
 * The chats opened from a row of Te toca (spec 6): only these go to «Para luego» when left without
 * an answer. Looking at a finished turn from anywhere else (Sesiones, a project) is seeing it: setting
 * aside is a gesture of the Bandeja, never a side effect of looking.
 */
const fromTurn = new Set<string>();
export const openedFromTurn = (sessionId: string): void => { fromTurn.add(sessionId); };
/** Whether this chat was opened from Te toca, once: asking forgets it. */
export const takeOpenedFromTurn = (sessionId: string): boolean => fromTurn.delete(sessionId);

/** A routine's run that has no session card (a script, or one that could not start). */
export const runBlock = (run: Pick<RunView, 'status' | 'later'>): Block =>
  run.later ? 'later' : run.status === 'ok' ? 'see' : 'waiting';

/**
 * Something a session showed that belongs in «Para ver» (a new deliverable): `sessionId` is the
 * session that showed it, null for what a script left.
 */
export interface Shown { key: string; sessionId: string | null; at: number }

export interface SeeEntry<S extends Shown = Shown> {
  key: string;
  /** The newest moment of what it holds: the order of «Para ver». */
  at: number;
  card?: Extract<Card, { kind: 'stopped' }>;
  /** A routine's newest run; `others`, its older runs in the same row. */
  run?: RunView;
  others?: RunView[];
  /** What its session showed, inside its card; alone, an entry of its own. */
  shown: S[];
}

/**
 * The runs of each routine as one row (spec 6): its newest run and the older ones behind it, newest
 * routine first. An hourly routine is one row with «×24», never 24 rows. `split` keeps apart what
 * asks for a different action.
 */
export function byRoutine(runs: RunView[], split: (r: RunView) => string = () => ''): { run: RunView; others: RunView[] }[] {
  const groups = new Map<string, RunView[]>();
  for (const r of runs) {
    const k = `${r.routineId}\u0000${split(r)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()]
    .map((list) => { const [run, ...others] = [...list].sort((a, b) => b.at - a.at); return { run: run!, others }; })
    .sort((a, b) => b.run.at - a.run.at);
}

/**
 * «Para ver», newest first, one entry per session: what a session showed goes inside the card of
 * its finished turn when it has one, never as a second card.
 */
export function seeEntries<S extends Shown>(cards: Extract<Card, { kind: 'stopped' }>[], runs: RunView[], shown: S[] = []): SeeEntry<S>[] {
  const bySession = new Map<string, SeeEntry<S>>();
  const out: SeeEntry<S>[] = [];
  for (const card of cards) { const e: SeeEntry<S> = { key: card.id, at: card.at, card, shown: [] }; bySession.set(card.session.id, e); out.push(e); }
  for (const { run, others } of byRoutine(runs)) out.push({ key: `run-${run.id}`, at: run.at, run, others, shown: [] });
  // What has no turn card goes in one card per session (each alone without a session).
  const alone = new Map<string, SeeEntry<S>>();
  for (const s of shown) {
    const host = s.sessionId ? bySession.get(s.sessionId) ?? alone.get(s.sessionId) : undefined;
    if (host) { host.shown.push(s); host.at = Math.max(host.at, s.at); continue; }
    const e: SeeEntry<S> = { key: `shown-${s.sessionId ?? s.key}`, at: s.at, shown: [s] };
    if (s.sessionId) alone.set(s.sessionId, e);
    out.push(e);
  }
  return out.sort((a, b) => b.at - a.at);
}

/** A delivered file that is new, as «Para ver» holds it: by the session that showed it. */
export interface ShownDoc extends Shown { row: DeliverableRow }
/** What of Te toca's deliverables (`pendingDeliverables`) is new: the shown ones of «Para ver». */
export const newShown = (rows: DeliverableRow[]): ShownDoc[] =>
  rows.filter((r) => r.state === 'new').map((row) => ({ key: row.id, sessionId: row.sessionId, at: row.at, row }));

/**
 * What a row of «Te esperan» asks the person to do, and its order (spec 6): `answer` a session
 * stopped now (a permission, a question, a plan, a cut turn, the cap), `fix` what went wrong (a failed
 * turn or run, an answer not collected, a recipe that did not start, a scheduled message that gave
 * up), `decide` (a proposal, trusting a repository), and `readOnly` (an IDE's, answered there).
 */
export type TurnAction = 'answer' | 'fix' | 'decide' | 'readOnly';
const ACTION_RANK: Record<TurnAction, number> = { answer: 0, fix: 1, decide: 2, readOnly: 3 };

/** One row of «Te esperan», with what it holds. `counted`: false only for what is read here and answered elsewhere. */
export type WaitingItem = { key: string; at: number; counted: boolean; action: TurnAction } & (
  | { kind: 'card'; card: Card; expired: boolean }
  | { kind: 'script-run'; run: RunView; others: RunView[] }
  | { kind: 'recipe-run'; run: RunView }
  | { kind: 'session-proposal'; proposal: SessionProposalView }
  | { kind: 'turn-proposal'; proposal: TurnProposal }
  | { kind: 'cap'; wait: CapWait }
  | { kind: 'scheduled'; scheduled: ScheduledView }
  | { kind: 'repo-trust'; pending: RepoTrustPendingView }
  | { kind: 'ide'; external: ExternalLive }
  | { kind: 'task-review'; task: TaskView }
  | { kind: 'task-proposal'; proposal: TaskProposalView }
  | { kind: 'flow-cards'; flow: FlowWaitingGroup }
  | { kind: 'mail-send'; ask: MailRoutineAskView }
  | { kind: 'app'; row: AppTurnRow }
);

/** What Te toca holds, already scoped (all projects, or one). `scriptRuns` and `recipeRuns` have no session card. */
export interface TurnInput<S extends Shown = Shown> {
  cards: Card[];
  expired: { has: (id: string) => boolean };
  scriptRuns: RunView[];
  recipeRuns: RunView[];
  sessionProposals: SessionProposalView[];
  turnProposals: TurnProposal[];
  caps: CapWait[];
  scheduled: ScheduledView[];
  repoTrust: RepoTrustPendingView[];
  /** Outside sessions that wait in their IDE: shown, never counted (they are answered there). */
  ide: ExternalLive[];
  /** The waiting cards of each flow routine: one row, whatever number of cases it holds. */
  flowCards: FlowWaitingGroup[];
  /** The open tasks: one of them in review is a card; its session's stopped card is not shown twice. */
  tasks: TaskView[];
  /** A task a session proposed, waiting for the person's accept, edit or discard. */
  taskProposals: TaskProposalView[];
  /** A routine's email left as a draft: one row each, sent, edited or discarded by the person. */
  mailSends?: MailRoutineAskView[];
  /** The rows the apps keep (`AppPage.turnRows`): each waits for a decision and counts one. */
  appRows?: AppTurnRow[];
  shown: S[];
}

export interface TurnModel<S extends Shown = Shown> {
  waiting: WaitingItem[];
  see: SeeEntry<S>[];
  /**
   * The numbers (spec 6): `waiting` is what asks the person to act, the number of Te toca, the bell
   * and the tab title; `see` what is ready to look at, its own quiet number. «Para luego» never counts.
   */
  count: { waiting: number; see: number; readOnly: number };
}

/**
 * Te toca, built once (spec 6): the rows of «Te esperan» and «Para ver» and their numbers come from
 * here, so every place that shows a number shows the same one.
 */
export function turnModel<S extends Shown>(x: TurnInput<S>): TurnModel<S> {
  const waiting: WaitingItem[] = [];
  const seeCards: Extract<Card, { kind: 'stopped' }>[] = [];
  // The task owns the card of a finished turn: its session's stopped card is not shown beside it.
  // Its questions and cut turns stay: they are another kind of card and another thing to do.
  const taskSessions = new Set(x.tasks.map((t) => t.sessionId).filter((id): id is string => !!id));
  for (const card of x.cards) {
    if (card.kind === 'stopped' && taskSessions.has(card.session.id)) continue;
    const expired = x.expired.has(card.session.id);
    if (card.kind === 'stopped' && cardBlock(card, expired) === 'see') seeCards.push(card);
    else waiting.push({ kind: 'card', key: card.id, at: card.at, counted: true, action: card.kind === 'stopped' ? 'fix' : 'answer', card, expired });
  }
  const seeRuns = x.scriptRuns.filter((r) => runBlock(r) === 'see');
  // A run that asks is answered; one that failed or was skipped is fixed.
  const runAction = (r: RunView): TurnAction => (r.status === 'asked' ? 'answer' : 'fix');
  for (const { run, others } of byRoutine(x.scriptRuns.filter((r) => runBlock(r) === 'waiting'), runAction)) {
    waiting.push({ kind: 'script-run', key: `run-${run.id}`, at: run.at, counted: true, action: runAction(run), run, others });
  }
  for (const run of x.recipeRuns) if (runBlock(run) !== 'later') waiting.push({ kind: 'recipe-run', key: `recipe-${run.id}`, at: run.at, counted: true, action: 'fix', run });
  for (const proposal of x.sessionProposals) waiting.push({ kind: 'session-proposal', key: `proposal-${proposal.id}`, at: proposal.createdAt, counted: true, action: 'decide', proposal });
  for (const proposal of x.turnProposals) waiting.push({ kind: 'turn-proposal', key: `proposal-${proposal.kind}-${proposal.id}`, at: proposal.createdAt, counted: true, action: 'decide', proposal });
  for (const proposal of x.taskProposals) waiting.push({ kind: 'task-proposal', key: `task-proposal-${proposal.id}`, at: proposal.createdAt, counted: true, action: 'decide', proposal });
  for (const wait of x.caps) waiting.push({ kind: 'cap', key: `cap-${wait.s.id}`, at: wait.s.lastTurnAt ?? wait.s.updatedAt, counted: true, action: 'answer', wait });
  for (const scheduled of x.scheduled) waiting.push({ kind: 'scheduled', key: `sched-${scheduled.id}`, at: scheduled.at, counted: true, action: 'fix', scheduled });
  // Trusting a repository is a decision only the person takes: it waits and counts like the rest.
  for (const pending of x.repoTrust) waiting.push({ kind: 'repo-trust', key: `repo-trust-${pending.projectPath}`, at: 0, counted: true, action: 'decide', pending });
  for (const external of x.ide) waiting.push({ kind: 'ide', key: `ide-${external.id}`, at: 0, counted: false, action: 'readOnly', external });
  // One row per flow routine, whatever number of invoices it holds: the row counts one (spec 6).
  for (const flow of x.flowCards) waiting.push({ kind: 'flow-cards', key: `flow-${flow.routine}`, at: flow.at, counted: true, action: 'decide', flow });
  for (const ask of x.mailSends ?? []) waiting.push({ kind: 'mail-send', key: `mail-send-${ask.id}`, at: ask.at, counted: true, action: 'decide', ask });
  for (const row of x.appRows ?? []) waiting.push({ kind: 'app', key: row.key, at: row.at, counted: true, action: 'decide', row });
  // One card per task in review, never the session's too: the task is the conversation here.
  // A finished turn that failed is the task's card, with the action to fix it: one card, not two.
  for (const task of x.tasks.filter(taskInReview)) {
    const failed = task.stage === 'running' && !task.delivery && task.session?.lastTurnOk === false;
    waiting.push({ kind: 'task-review', key: `task-${task.id}`, at: task.delivery?.at ?? task.placedAt, counted: true, action: failed ? 'fix' : 'decide', task });
  }
  // One order, learnt in a day: what the person does first, then the oldest first (a stable sort).
  waiting.sort((a, b) => ACTION_RANK[a.action] - ACTION_RANK[b.action] || a.at - b.at);
  const see = seeEntries(seeCards, seeRuns, x.shown);
  const counted = waiting.filter((w) => w.counted).length;
  return { waiting, see, count: { waiting: counted, see: see.length, readOnly: waiting.length - counted } };
}

export const EMPTY_TURN: TurnModel<never> = { waiting: [], see: [], count: { waiting: 0, see: 0, readOnly: 0 } };
