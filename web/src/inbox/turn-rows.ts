import type { DeliverableRow, RunView, SessionSummary } from '../../../src/shared/api.ts';
import { taskProposalProject, taskProposalTitle } from '../../../src/shared/tasks.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { attention, delegatedList } from '../attention.ts';
import { routineNameOf } from '../builder/address.ts';
import { askPhrase } from '../components/AskCard.tsx';
import { rowName } from '../deliverables.ts';
import { pendingDeliverables } from '../deliverables-turn.ts';
import { ago } from '../format.ts';
import { limitHoldsClaude } from '../usage.ts';
import { releaseCardNow } from '../release.ts';
import { routinesView } from '../routines.ts';
import {
  isTrialSession,
  parkedWorktrees,
  projectName,
  sessions,
  turnOf,
  type Card,
} from '../sessions.ts';
import { appState, now, t } from '../store.ts';
import { byRoutine, type ShownDoc, type TurnAction, type TurnModel, type WaitingItem } from '../turn-blocks.ts';
import { isObsolete } from '../../../src/shared/proposal-staleness.ts';
import { staleWords, turnProposalStaleness } from '../turn-proposals.ts';
import type { YourTurnDetailItem } from './YourTurnDetail.tsx';
import { officeKey } from '../modules.ts';
import { copyName } from '../worktree-facts.ts';

export interface TurnEntry {
  key: string;
  block: 'waiting' | 'see' | 'later' | 'extra';
  title: string;
  subtitle: string;
  meta: string;
  dotTone: 'amber' | 'accent' | 'green' | 'red' | 'neutral';
  /** What the person does with it, the label on the right (spec 6); none for the rows that are not work. */
  action?: TurnAction | 'look';
  unread?: boolean;
  askCard?: Extract<Card, { kind: 'ask' }>;
  target:
    | { kind: 'session'; sessionId: string; askId?: string }
    | { kind: 'outside'; outsideId: string }
    | { kind: 'flow-cards'; cards: import('../../../src/shared/api.ts').FlowCardView[] }
    | { kind: 'mail-send'; ask: import('../../../src/shared/mail-routine-send.ts').MailRoutineAskView }
    | { kind: 'app'; row: import('../app-kit/list.ts').AppTurnRow }
    | { kind: 'detail'; detail: YourTurnDetailItem };
}

/** The colour of each action's label: answering stands out, a failure is red, a decision amber, a result green; what is only read is grey. */
export const ACTION_TONE = { answer: 'accent', fix: 'red', decide: 'amber', readOnly: 'muted', look: 'green' } as const;

/** How many rows «Para ver» and «Para luego» show before «Ver N más» (spec 6). */
export const SHOWN_ROWS = 10;

export const stoppedKindKey = (s: SessionSummary, expired: boolean): Key => {
  if (expired) return 'yourTurn.expired';
  const run = s.origin === 'routine';
  if (s.lastTurnDenied) return run ? 'card.kind.runDenied' : 'card.kind.denied';
  if (s.lastTurnRefused) return run ? 'card.kind.runRefused' : 'card.kind.refused';
  if (s.lastTurnOk === false) return run ? 'card.kind.runFailed' : 'card.kind.failed';
  return run ? 'card.kind.runDone' : 'card.kind.done';
};

/**
 * Te toca's rows, built once per render (spec 6): the three blocks and the notices, from the
 * session and routine views the page already has. The numbers are the model's.
 */
export function buildTurnRows(path: string | null = null): {
  model: TurnModel<ShownDoc>;
  waitingEntries: TurnEntry[];
  seeEntriesList: TurnEntry[];
  laterEntriesList: TurnEntry[];
  notices: TurnEntry[];
  delegated: ReturnType<typeof delegatedList>;
  laterSessions: SessionSummary[];
  laterRuns: RunView[];
  laterDocs: DeliverableRow[];
} {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';

  // Build hybrid `Te toca` entries
  const allSessions = sessions.value;
  const scoped = path !== null;
  const inside = (projectPath: string | null | undefined) => !scoped || projectPath === path;
  const delegation = attention(allSessions, now.value);
  const delegated = delegatedList(delegation).filter(({ s }) => inside(s.projectPath));
  const routineOf = (run: RunView) => routinesView.value.routines.find((x) => x.id === run.routineId);

  // Te toca, built once with its numbers (spec 6): the rows here, the numbers everywhere else.
  const model: TurnModel<ShownDoc> = turnOf(path);

  /** «· ×5» after a routine's row that holds older runs of it. */
  const timesOf = (others: readonly unknown[]) => (others.length ? ` · ${tr('yourTurn.routineTimes', { n: others.length + 1 })}` : '');

  const waitingRow = (w: WaitingItem): TurnEntry => {
    // Bold says one thing: a session is stopped until the person answers it.
    const base = { key: w.key, block: 'waiting' as const, meta: ago(lang, w.at, now.value), action: w.action, unread: w.action === 'answer' };
    switch (w.kind) {
      case 'card': {
        const c = w.card;
        const s = c.session;
        const trial = isTrialSession(s);
        const kindLabel =
          c.kind === 'ask'
            ? tr(`ask.kind.${c.ask.ask}`)
            : c.kind === 'cut'
              ? tr('card.kind.cut')
              : tr(stoppedKindKey(s, w.expired));
        return {
          ...base,
          title: trial ? routineNameOf(s) : s.name,
          subtitle: `${projectName(s.projectPath)} · ${kindLabel}${s.withoutSettings ? ` · ${tr('folderTrust.routineMark')}` : ''}`,
          dotTone: c.kind === 'stopped' && s.lastTurnOk === false ? 'red' : 'amber',
          ...(c.kind === 'ask' && !trial ? { askCard: c } : {}),
          target: trial && c.kind === 'ask'
            ? { kind: 'detail', detail: { kind: 'trial-ask', card: c } }
            : { kind: 'session', sessionId: s.id, ...(c.kind === 'ask' ? { askId: c.ask.id } : {}) },
        };
      }
      case 'script-run': {
        const run = w.run;
        const r = routineOf(run);
        return {
          ...base,
          title: r?.name ?? '—',
          subtitle: `${r ? projectName(r.projectPath) : '—'} · ${tr(run.status === 'skipped' ? 'card.kind.runSkipped' : run.status === 'asked' ? 'card.kind.runAsked' : 'card.kind.runFailed')}${timesOf(w.others)}`,
          dotTone: run.status === 'failed' ? 'red' : 'amber',
          target: { kind: 'detail', detail: { kind: 'script-run', run, others: w.others } },
        };
      }
      case 'recipe-run': {
        const r = routineOf(w.run);
        return {
          ...base,
          title: r?.name ?? '—',
          subtitle: `${r ? projectName(r.projectPath) : '—'} · ${tr('card.kind.recipeNotStarted')}`,
          dotTone: 'red',
          target: { kind: 'detail', detail: { kind: 'recipe-run', run: w.run } },
        };
      }
      case 'session-proposal': {
        const p = w.proposal;
        return {
          ...base,
          title: p.draft.name ?? '—',
          subtitle: `${projectName(p.projectPath)} · ${tr('card.kind.proposedSession')}`,
          dotTone: 'amber',
          target: { kind: 'detail', detail: { kind: 'session-proposal', proposal: p } },
        };
      }
      case 'turn-proposal': {
        const p = w.proposal;
        const kindKey = { routine: 'card.kind.proposedRoutine', skill: 'card.kind.proposedSkill', recipe: 'card.kind.proposedRecipe' } as const;
        const stale = turnProposalStaleness(p);
        const mark = isObsolete(stale) ? ` · ${tr(staleWords(p, stale))}` : '';
        return {
          ...base,
          title: p.name,
          subtitle: `${p.projectPath ? projectName(p.projectPath) : '—'} · ${tr(kindKey[p.kind])}${mark}`,
          dotTone: 'amber',
          target: { kind: 'detail', detail: { kind: 'turn-proposal', proposal: p } },
        };
      }
      case 'cap': {
        const s = w.wait.s;
        return {
          ...base,
          title: s.name,
          subtitle: `${projectName(s.projectPath)} · ${tr('card.kind.cap')}`,
          dotTone: 'amber',
          target: { kind: 'detail', detail: { kind: 'cap', sessionId: s.id } },
        };
      }
      case 'scheduled': {
        const x = w.scheduled;
        const ses = allSessions.find((s) => s.id === x.sessionId);
        return {
          ...base,
          title: ses?.name ?? x.sessionId.slice(0, 8),
          subtitle: `${ses ? projectName(ses.projectPath) : '—'} · ${tr('routines.cls.scheduled')}`,
          dotTone: 'red',
          target: { kind: 'detail', detail: { kind: 'failed-scheduled', scheduled: x } },
        };
      }
      case 'repo-trust': {
        const p = w.pending;
        return {
          ...base,
          title: projectName(p.projectPath),
          // What happened, in words; the routines it holds back. It has no time: nothing to put in that column.
          subtitle: `${tr(officeKey('git.trust.title', 'git.trust.titleOffice'))} · ${p.routines.map((r) => r.name).join(', ')}`,
          meta: '',
          dotTone: 'amber',
          target: { kind: 'detail', detail: { kind: 'repo-trust', pending: p } },
        };
      }
      case 'task-review': {
        const task = w.task;
        const failed = task.stage === 'running' && !task.delivery && task.session?.lastTurnOk === false;
        return {
          ...base,
          title: task.text,
          subtitle: `${task.project ? projectName(task.project) : tr('tasks.personal')} · ${tr(failed ? 'tasks.turnFailed' : task.stage === 'review' ? 'tasks.inReview' : 'tasks.undelivered')}`,
          dotTone: 'amber',
          target: { kind: 'detail', detail: { kind: 'task-review', task } },
        };
      }
      case 'task-proposal': {
        const p = w.proposal;
        return {
          ...base,
          title: taskProposalTitle(p),
          subtitle: `${projectName(taskProposalProject(p))} · ${tr(p.mode === 'create' ? 'card.kind.proposedTask' : p.mode === 'update' ? 'card.kind.proposedTaskUpdate' : 'card.kind.proposedTaskRemove')}`,
          dotTone: 'amber',
          target: { kind: 'detail', detail: { kind: 'task-proposal', proposal: p } },
        };
      }
      case 'flow-cards': {
        const f = w.flow;
        const noun = f.noun ?? { one: tr('flows.cards.oneFallback'), many: tr('flows.cards.manyFallback') };
        return {
          ...base,
          title: f.name || tr('flows.cards.untitled'),
          subtitle: tr(f.count === 1 ? 'flows.cards.waitOne' : 'flows.cards.waitMany', {
            n: f.count,
            noun: f.count === 1 ? noun.one : noun.many,
          }),
          // The sentence is the point of the row; the time would cut it in the list's width.
          meta: '',
          dotTone: 'amber',
          target: { kind: 'flow-cards', cards: f.cards },
        };
      }
      case 'mail-send': {
        const a = w.ask;
        return {
          ...base,
          title: a.subject || tr('mailRoutine.noSubject'),
          subtitle: `${tr('mailRoutine.turnKind', { name: a.routineName })} · ${tr(`mailRoutine.reason.${a.reason}`)}`,
          dotTone: 'amber',
          target: { kind: 'mail-send', ask: a },
        };
      }
      case 'app':
        return { ...base, title: w.row.title, subtitle: w.row.subtitle, dotTone: 'amber', target: { kind: 'app', row: w.row } };
      case 'ide': {
        const x = w.external;
        return {
          key: w.key,
          block: 'waiting',
          action: w.action,
          title: x.name ?? x.id.slice(0, 8),
          // What it asks, in a sentence, and that it is answered in the IDE; never a path of the
          // system: relative to its folder, or the file's name (its detail says it whole), as Hoy.
          subtitle: x.pending
            ? `${tr(officeKey('card.kind.ide', 'card.kind.ideOffice'))} · ${askPhrase({ ask: 'permission', toolName: x.pending.name, input: x.pending.input, toolCall: x.pending.toolCall }, x.cwd, { fileName: true })}`
            : tr(officeKey('outside.askedInIde', 'outside.askedInIdeOffice')),
          meta: '',
          dotTone: 'neutral',
          target: { kind: 'outside', outsideId: x.id },
        };
      }
    }
  };
  const waitingEntries: TurnEntry[] = model.waiting.map(waitingRow);

  const docs = pendingDeliverables.value;
  const seeRaw = model.see;
  // A new version of Battuta is no work: it waits in «Avisos», at the foot, never in «Para ver» (spec 6).
  const rel = releaseCardNow.value;
  const releaseEntry: TurnEntry | null = !scoped && rel
    ? {
        key: `release-${rel.version}`,
        block: 'extra',
        title: tr('releaseCard.title', { version: rel.version }),
        subtitle: tr('releaseCard.kind'),
        meta: '',
        dotTone: 'accent',
        target: { kind: 'detail', detail: { kind: 'release', card: rel } },
      }
    : null;
  const seeEntriesList: TurnEntry[] = [
    ...seeRaw.map((e): TurnEntry => {
      if (e.card) {
        const s = e.card.session;
        // What it showed, named in its row (spec 6): one row per session, never a second «Entregó».
        const files = e.shown.map((x) => rowName(x.row));
        const left = files.length === 0 ? '' : ` · ${files.length === 1 ? tr('yourTurn.leftFile', { name: files[0]! }) : tr('yourTurn.leftFiles', { name: files[0]!, n: files.length - 1 })}`;
        return {
          key: e.key,
          block: 'see',
          title: s.name,
          subtitle: `${projectName(s.projectPath)} · ${tr(stoppedKindKey(s, false))}${left}`,
          meta: ago(lang, e.at, now.value),
          dotTone: 'green',
          action: 'look',
          target: { kind: 'session', sessionId: s.id },
        };
      }
      if (e.run) {
        const r = routineOf(e.run);
        return {
          key: e.key,
          block: 'see',
          title: r?.name ?? '—',
          subtitle: `${r ? projectName(r.projectPath) : '—'} · ${tr('card.kind.runDone')}${timesOf(e.others ?? [])}`,
          meta: ago(lang, e.at, now.value),
          dotTone: 'green',
          action: 'look',
          target: { kind: 'detail', detail: { kind: 'script-run', run: e.run, others: e.others ?? [] } },
        };
      }
      const rows = e.shown.map((x) => x.row);
      const first = rows[0]!;
      const hostSes = first.sessionId ? allSessions.find((x) => x.id === first.sessionId) : undefined;
      const title = hostSes?.name ?? first.sessionName ?? first.routineName ?? rowName(first);
      return {
        key: e.key,
        block: 'see',
        title,
        subtitle: `${projectName(first.projectPath)} · ${tr('card.kind.shown')}`,
        meta: ago(lang, e.at, now.value),
        dotTone: 'green',
        action: 'look',
        target: { kind: 'detail', detail: { kind: 'shown-deliverables', rows } },
      };
    }),
  ];

  // `Para luego`: unanswered chats, deferred runs, deferred deliverables
  const laterSessions = allSessions.filter(
    (s) =>
      inside(s.projectPath) &&
      s.unansweredSince !== null &&
      !delegation.delegated.has(s.id) &&
      !delegation.collected.has(s.id),
  );
  const laterRuns = (routinesView.value.later ?? []).filter((run) => inside(routineOf(run)?.projectPath));
  const laterDocs = docs.filter((r) => r.state === 'later' && inside(r.projectPath));
  const laterChatIds = new Set(laterSessions.map((s) => s.id));
  const laterDocsAlone = new Map<string, DeliverableRow[]>();
  for (const r of laterDocs) {
    if (r.sessionId && laterChatIds.has(r.sessionId)) continue;
    const k = r.sessionId ?? r.id;
    laterDocsAlone.set(k, [...(laterDocsAlone.get(k) ?? []), r]);
  }
  const laterEntriesList: TurnEntry[] = [
    ...laterSessions.map((s) => ({
      at: s.unansweredSince!,
      entry: {
        key: `later-${s.id}`,
        block: 'later' as const,
        title: s.name,
        subtitle: `${projectName(s.projectPath)} · ${tr('card.kind.unanswered')}`,
        meta: ago(lang, s.lastTurnAt ?? s.unansweredSince!, now.value),
        dotTone: 'neutral' as const,
        action: 'look' as const,
        target: { kind: 'session' as const, sessionId: s.id },
      },
    })),
    // A routine set aside many times is one row too, as in «Para ver».
    ...byRoutine(laterRuns).map(({ run, others }) => {
      const r = routineOf(run);
      return {
        at: run.at,
        entry: {
          key: `later-${run.id}`,
          block: 'later' as const,
          title: r?.name ?? '—',
          subtitle: `${r ? projectName(r.projectPath) : '—'} · ${tr('card.kind.runDone')}${timesOf(others)}`,
          meta: ago(lang, run.at, now.value),
          dotTone: 'neutral' as const,
          action: 'look' as const,
          target: { kind: 'detail' as const, detail: { kind: 'script-run' as const, run, others, later: true } },
        },
      };
    }),
    ...[...laterDocsAlone].map(([k, rows]) => {
      const first = rows[0]!;
      const host = first.sessionId ? allSessions.find((x) => x.id === first.sessionId) : undefined;
      return {
        at: Math.max(...rows.map((r) => r.at)),
        entry: {
          key: `later-shown-${k}`,
          block: 'later' as const,
          title: host?.name ?? first.sessionName ?? first.routineName ?? rowName(first),
          subtitle: `${projectName(first.projectPath)} · ${tr('card.kind.shown')}`,
          meta: ago(lang, Math.max(...rows.map((r) => r.at)), now.value),
          dotTone: 'neutral' as const,
          action: 'look' as const,
          target: { kind: 'detail' as const, detail: { kind: 'shown-deliverables' as const, rows, later: true } },
        },
      };
    }),
  ]
    .sort((a, b) => b.at - a.at)
    .map((x) => x.entry);

  const parked = parkedWorktrees.value;
  const parkedEntry: TurnEntry | null =
    !scoped && parked.length > 0
      ? {
          key: 'parked-worktrees',
          block: 'extra',
          title: tr(parked.length === 1 ? officeKey('yourTurn.parkedOne', 'yourTurn.parkedOneOffice') : officeKey('yourTurn.parkedN', 'yourTurn.parkedNOffice'), {
            n: parked.length,
          }),
          subtitle:
            parked.length === 1
              ? (parked[0]!.branch ? copyName(parked[0]!) : projectName(parked[0]!.repo))
              : tr(officeKey('inbox.parkedWorktreesTitle', 'inbox.parkedWorktreesTitleOffice')),
          meta: '',
          dotTone: 'neutral',
          target: {
            kind: 'detail',
            detail: { kind: 'parked-worktrees', worktrees: parked },
          },
        }
      : null;

  const showNotifyOffer = !scoped && appState.value?.notifications === 'ask' && !limitHoldsClaude.value;
  const notifyEntry: TurnEntry | null = showNotifyOffer
    ? {
        key: 'notify-offer',
        block: 'extra',
        title: tr('inbox.notifyOfferTitle'),
        subtitle: tr('yourTurn.notifyOffer'),
        meta: '',
        dotTone: 'accent',
        target: { kind: 'detail', detail: { kind: 'notify-offer' } },
      }
    : null;

  const notices = [releaseEntry, parkedEntry, notifyEntry].filter((x): x is TurnEntry => x !== null);

  return {
    model,
    waitingEntries,
    seeEntriesList,
    laterEntriesList,
    notices,
    delegated,
    laterSessions,
    laterRuns,
    laterDocs,
  };
}
