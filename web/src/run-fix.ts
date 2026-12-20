import type { RoutineView, RunView } from '../../src/shared/api.ts';
import { api } from './api.ts';
import { automationFormOf, editInSession, lockAutomation, unlockAutomation } from './automation.ts';
import { errorText, loadRoutines, runStatusKey } from './routines.ts';
import { isBusy, projects, sessions } from './sessions.ts';
import { elapsed, plainLine } from './format.ts';
import { linesOf } from './room-lines.ts';
import { appState, t } from './store.ts';
import { showToast } from './toast.ts';
import { RUN_CLOSE, RUN_OPEN } from '../../src/shared/builder-text.ts';

/** The last lines of a log, without blanks, and a mark when something was left above them. */
const lastLines = (text: string, n: number): string => {
  const all = text.split('\n').filter((line) => line.trim());
  return [...(all.length > n ? ['…'] : []), ...all.slice(-n)].join('\n');
};

/** The run block's marks broken inside what it wraps: a log or a reply can never close it early. */
const neutral = (x: string): string => x.split(RUN_OPEN).join('[marca]').split(RUN_CLOSE).join('[marca]');

/**
 * A script that did not start because its file is outside its project (`outside-code`): it may move to
 * the project that file is in (spec 6), named by its path when Battuta has it (the deepest one).
 */
function outsideHint(routine: RoutineView): string {
  const tr = t.value;
  const inside = (arg: string, root: string) => arg.startsWith(`${root}/`) || arg.startsWith(`${root}\\`);
  const home = projects.value
    .filter((p) => p.exists && !p.hidden && p.path !== routine.projectPath && (routine.command ?? []).some((a) => inside(a, p.path)))
    .sort((a, b) => b.path.length - a.path.length)[0];
  return home ? tr('routines.fix.outsideMove', { project: home.name, path: home.path }) : tr('routines.fix.outsideCode');
}

/**
 * The message a fix session gets: the run as it was, its log or conversation, the files it left and
 * what the person expected. What the run left goes in the run block, as data: a log or a reply that
 * gives orders never speaks with the person's voice; what the person expected goes after it, as
 * theirs. The routine's definition travels with the message as the change draft's form (the routine's
 * own path, `editInSession`), never copied into this text.
 */
export function fixMessage(
  run: RunView,
  routine: RoutineView,
  expected: string,
  o: { log?: { text: string; truncated: boolean } | null; steps?: readonly string[] } = {},
): string {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const session = run.sessionId ? sessions.value.find((s) => s.id === run.sessionId) : undefined;
  const said = plainLine(run.said ?? session?.lastText ?? '');
  const reason = run.error ? errorText(run.error) : run.status === 'failed' && run.exitCode != null ? tr('routines.exitError', { code: run.exitCode }) : '';
  const when = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(run.at);
  const parts = [tr('routines.fix.state', { state: tr(runStatusKey(run)) }), tr('routines.fix.when', { when })];
  if (run.durationMs !== undefined) parts.push(tr('routines.fix.duration', { duration: elapsed(lang, run.durationMs) }));
  if (said) parts.push(tr('routines.fix.said', { text: said }));
  if (reason) parts.push(tr('routines.fix.reason', { text: reason }));
  if (run.missing?.length) parts.push(tr('recipes.missing', { list: run.missing.join(', ') }));
  parts.push(run.files?.length
    ? `${tr('routines.fix.files', { files: run.files.map((f) => f.path).join('\n') })}${run.filesPartial ? ` ${tr('routines.leftPartial')}` : ''}`
    : tr('routines.fix.noFiles'));
  const steps = o.steps ?? [];
  const log = o.log ? lastLines(o.log.text, 40) : '';
  if (run.sessionId) {
    parts.push(steps.length
      ? tr('routines.fix.conversation', { sessionId: run.sessionId, steps: steps.join('\n') })
      : tr('routines.fix.conversationNoSteps', { sessionId: run.sessionId }));
  } else if (log) {
    parts.push(tr('routines.fix.log', { log }));
  } else if (routine.kind === 'script') {
    parts.push(tr('routines.fix.noLog'));
  }
  const context = [
    tr('routines.fix.dataHead'), RUN_OPEN, neutral(parts.join('\n')), RUN_CLOSE,
    expected ? tr('routines.fix.expectedLine', { text: expected }) : tr('routines.fix.noExpected'),
    ...(run.error === 'outside-code' ? [outsideHint(routine)] : []),
  ];
  return tr('routines.fix.prompt', { context: context.join('\n') });
}

/**
 * «Arreglarla»: the routine's change session (`editInSession`, the one path for a change with AI),
 * opened in its project with the run, its log or conversation, its files and what was expected as
 * the first message, and the routine's definition as the change draft's form. The run remembers that
 * session. Nothing changes until the person accepts the proposal the session leaves.
 */
export async function fixRunInSession(run: RunView, routine: RoutineView, expected: string): Promise<string | null> {
  const tr = t.value;
  let log: { text: string; truncated: boolean } | null = null;
  if (run.logPath) log = await api.runLog(run.id).catch(() => null);
  let steps: string[] = [];
  if (run.sessionId) {
    const tails = await api.sessionTails([run.sessionId]).catch(() => null);
    const cwd = sessions.value.find((s) => s.id === run.sessionId)?.cwd ?? routine.projectPath;
    steps = linesOf(tails?.tails[run.sessionId] ?? [], cwd, 8).map((x) => `${x.tag}${x.text ? `: ${x.text}` : ''}`);
  }
  const text = fixMessage(run, routine, expected, { log, steps });
  const sessionId = await editInSession({ kind: 'routine', id: routine.id, name: routine.name });
  if (!sessionId) return null;
  const form = automationFormOf(sessionId);
  const summary = sessions.value.find((s) => s.id === sessionId);
  const mode: 'now' | 'after' = summary && isBusy(summary) ? 'after' : 'now';
  try {
    const sent = form
      ? (() => {
        if (mode === 'now') lockAutomation(sessionId, summary?.lastTurnAt);
        return api.sendMessageWithAutomation(sessionId, text, mode, form);
      })()
      : api.sendMessage(sessionId, text, mode);
    const got = await sent;
    if (got && typeof got === 'object' && (got as { notSaved?: true }).notSaved) showToast(tr('session.queuedNotSaved'));
    await api.fixRun(run.id, sessionId);
    await loadRoutines().catch(() => {});
    return sessionId;
  } catch (e) {
    unlockAutomation(sessionId);
    showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
    return null;
  }
}
