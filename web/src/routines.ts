import { signal, computed } from '@preact/signals';
import { isOn, officeKey } from './modules.ts';
import { api, ApiError } from './api.ts';
import { showToast } from './toast.ts';
import { askConfirm } from './confirm.ts';
import { elapsed } from './format.ts';
import { appState } from './store.ts';
import { flushRoutineTextSaves } from './routine-text-saves.ts';
import { nextRun, parseCron } from '../../src/shared/cron.ts';
import { CLAUDE, parseRef } from '../../src/shared/models.ts';
import { ASSISTANT_NAMES, savedAssistant, type AssistantId } from '../../src/shared/assistants.ts';
import { allProviders, providersLoaded, servesOf } from './models.ts';
import type { RoutinesView, RoutineView, ScheduledView, SessionSummary, RunView, RunGoingView } from '../../src/shared/api.ts';
import type { T, Lang, Key } from '../../src/shared/i18n/t.ts';
import type { CloudRoutineView } from './api.ts';
import { t } from './store.ts';

/**
 * «Al terminar» in words. A proposal that does not say takes what a new routine gets, «si deja algo
 * nuevo»; a new version of a routine keeps what that routine had (`was`).
 */
export const notifyKey = (n: RoutineView['notify'] | undefined, was?: RoutineView['notify']): Key => {
  const v = n ?? was ?? 'files';
  return v === 'always' ? 'routines.notifyAlways' : v === 'problems' ? 'routines.notifyProblems' : 'routines.notifyFiles';
};

/** Where a cloud routine is edited and its runs are: claude.ai (Battuta never holds a token for it). */
export const CLOUD_ROUTINES_URL = 'https://claude.ai/code/routines';

/** The class filter of Rutinas; the list and the calendar share it. */
export type RoutineFilter = 'all' | 'scheduled' | 'session' | 'local' | 'cloud';
export const routineFilter = signal<RoutineFilter>('all');
/** What one filter shows of a list: the one rule the list and each filter's count go by (each entry has one class). */
export function byFilter<E extends { cls: string }>(list: E[], f: RoutineFilter): E[] {
  return f === 'all' ? list : list.filter((e) => e.cls === f);
}
/** The folder an entry belongs to; the cloud ones do not say it. */
export function entryProject(e: Entry): string {
  if (e.cls === 'local') return e.routine.projectPath;
  if (e.cls === 'cloud') return '';
  if (e.cls === 'scheduled') return e.session?.projectPath ?? '';
  return e.session.projectPath;
}

/**
 * A run opened from the calendar: the routine's detail shows it on top, as it is, also
 * when it is older than the last 20 its list has. Cleared when another row is picked.
 */
export const focusedRun = signal<{ routineId: string; run: RunView } | null>(null);

/** Rutinas (spec 6), pushed by the server with the `routines` event. */
export const routinesView = signal<RoutinesView>({ routines: [], scheduled: [], proposals: [], attention: [] });
/** Whether the routines have been read at least once (a screen opened by its address knows before saying «not found»). */
export const routinesLoaded = signal(false);

/** Repositories whose worktree routines need their person's trust: Te toca shows them. */
export const repoTrustPending = signal<import('../../src/shared/api.ts').RepoTrustPendingView[]>([]);
export async function loadRepoTrustPending(): Promise<void> {
  repoTrustPending.value = await api.repoTrustPending().catch(() => repoTrustPending.value);
}

export async function loadRoutines(): Promise<void> {
  routinesView.value = await api.routines();
  routinesLoaded.value = true;
  void loadRepoTrustPending();
}

/** Runs in Te toca with no session of their own (scripts, AI runs that could not start). */
// A recipe's run that could not start has its own card (recipes.ts).
export const scriptRunCards = computed(() => routinesView.value.attention.filter((r) => !r.sessionId && !r.error?.startsWith('recipe-')));
/**
 * The waits each Automatizar list owns, for its tab's number: a run counts for the list of its
 * routine's kind. A run whose routine is gone is not known to be a flow, so it stays in Rutinas.
 */
export const attentionCounts = computed(() => {
  const flows = new Set(routinesView.value.routines.filter((r) => r.kind === 'flow').map((r) => r.id));
  let routines = 0;
  let flow = 0;
  for (const run of routinesView.value.attention) {
    if (flows.has(run.routineId)) flow++;
    else routines++;
  }
  return { routines, flows: flow };
});
/** Scheduled messages that could not be sent after a few tries: they wait in Te toca. */
export const MAX_ATTEMPTS = 3;
export const failedScheduled = computed(() => routinesView.value.scheduled.filter((s) => s.attempts >= MAX_ATTEMPTS));

/** Why a scheduled message cannot be cancelled, edited or sent now: already going out, or it failed. */
export const scheduledRefused = (e: unknown) => showToast(e instanceof ApiError && e.message === 'sending' ? t.value('routines.alreadySending') : t.value('files.failed', { detail: '' }));

/** Why a scheduled message failed, in words: a stop halfway says so instead of its code. */
export const sendErrorText = (e: string | undefined) => (e === 'interrupted' ? t.value('routines.sendInterrupted') : e === 'timeout' ? t.value('routines.sendTimeout') : e ?? '');

/** Cancelar, with Deshacer; one already going out is refused and the page says so (spec 8). */
export async function cancelScheduled(id: string): Promise<void> {
  try { await api.cancelScheduled(id); } catch (e) { scheduledRefused(e); return; }
  showToast(t.value('routines.cancelled'), async () => { await api.restoreScheduled(id); });
}

/** «Enviar ahora»: never twice. */
export const sendScheduledNow = (id: string) => api.sendScheduled(id).catch(scheduledRefused);

/**
 * «Lanzar ahora» (spec 6). With a run still going, the server says since when and the
 * page asks before a second one at the same time; in main more strongly (both would use one folder).
 */
export async function launchRoutine(r: RoutineView, started: Key = 'routines.started', force = false): Promise<void> {
  const tr = t.value;
  try {
    // The text of Ajustes that still waits for its pause goes first: the run reads the server's routine.
    await flushRoutineTextSaves(r.id);
    await api.runRoutine(r.id, force);
    showToast(tr(started));
  } catch (e) {
    const going = e instanceof ApiError && e.status === 409 && e.message === 'running' ? (e.body as RunGoingView | null) : null;
    if (going && !force) {
      const ago = elapsed(appState.value?.lang ?? 'es', Math.max(0, Date.now() - going.at));
      const main = r.where !== 'worktree';
      // Resolved only once the question is answered and, with a yes, the second run launched: the
      // button stays off all that time.
      await new Promise<void>((done) => {
        askConfirm({
          title: tr('routines.goingTitle', { ago }), body: tr(main ? (isOn('worktrees') ? 'routines.goingMain' : 'routines.goingFolder') : 'routines.goingWorktree'), action: tr('routines.goingAction'), danger: main,
          onYes: () => launchRoutine(r, started, true).finally(done), onNo: done,
        });
      });
      return;
    }
    showToast(e instanceof ApiError && e.message === 'stopping' ? tr('session.stoppingNew') : tr('files.failed', { detail: '' }));
  }
}

/** A run macOS kept out of a folder (EPERM, «operation not permitted»): what to allow is said, as in Estado. */
export const macFolderBlocked = (error: string | undefined): boolean =>
  appState.value?.capabilities?.platform === 'darwin' && !!error && /\bEPERM\b|operation not permitted/i.test(error);

/** Why a run failed without a chat or a log to say it. */
// module_disabled: a run «in a new worktree» with Worktrees off.
export const errorText = (e: string) => t.value(e === 'interrupted' ? 'routines.errInterrupted' : e === 'assistant-off' ? 'routines.errAssistantOff' : e === 'assistant-not-ready' ? 'routines.errAssistantNotReady' : e === 'assistant-model' ? 'routines.errModelUnfit' : e === 'model-gone' ? 'routines.errModelGone' : e === 'ended' ? 'routines.errEnded' : e === 'module_disabled' ? officeKey('routines.errWorktreesOff', 'routines.errWorktreesOffOffice') : e === 'repo-untrusted' ? 'routines.errRepoUntrusted'
  // A script whose code changed since it was approved, one from before not approved yet, too much code to watch, a file too big, a forbidden place or a file outside.
  : e === 'code-changed' ? 'routines.errCodeChanged' : e === 'code-unapproved' ? 'routines.errCodeUnapproved' : e === 'too-much-code' ? 'routines.errTooMuchCode'
  : e === 'too-big' ? 'routines.errCodeTooBig' : e === 'forbidden' ? 'routines.errCodeForbidden' : e === 'outside-code' ? 'routines.errCodeOutside'
  // A recipe's run that did not start.
  : e === 'recipe-missing' ? 'recipes.run.missingShort' : e === 'recipe-unknown' ? 'recipes.run.unknown' : e === 'recipe-off' ? 'recipes.run.off' : e === 'recipe-cannot-launch' ? 'recipes.run.cannot' : e === 'recipe-name-taken' ? 'recipes.run.nameTaken' : e === 'recipe-claude-only' ? 'recipes.run.claudeOnly'
  : 'routines.errOther', { detail: e });

/**
 * Why an AI routine will not start now, worked out in the page from what it already knows:
 * the assistant's switch, the assistants that can work now (`appState.ready`) and the providers it
 * has. A routine in pause is not judged: it would not start by choice.
 *
 * The six `routine-*.ts` files in src/core are not moved in this change: `routine-run.ts` gains
 * the run guard and the rest stay; their move to src/core/routines/ is pending, not done
 * here to keep this change small.
 */
export type RoutineReadinessReason = 'assistant-off' | 'assistant-not-ready' | 'no-model' | 'choose-model' | 'model-unfit';
export interface RoutineReadiness {
  reason: RoutineReadinessReason;
  assistant: AssistantId;
  /** The model it names, when the model is the reason. */
  model?: string;
}

const REASON_KEY: Record<RoutineReadinessReason, Key> = {
  'assistant-off': 'routines.reason.assistantOff',
  'assistant-not-ready': 'routines.reason.assistantNotReady',
  'no-model': 'routines.reason.noModel',
  'choose-model': 'routines.reason.chooseModel',
  'model-unfit': 'routines.reason.modelUnfit',
};
const FIX_KEY: Record<RoutineReadinessReason, Key> = {
  'assistant-off': 'routines.blockedFixOff',
  'assistant-not-ready': 'routines.blockedFixNotReady',
  'no-model': 'routines.blockedFixNoModel',
  'choose-model': 'routines.blockedFixChooseModel',
  'model-unfit': 'routines.blockedFixModel',
};

/** A provider that serves OpenCode and can be used now (no key needed, or it has one). */
const opencodeProvider = (): boolean => allProviders.value.some((p) => servesOf(p).includes('opencode') && (!p.needsKey || !!p.keyHint));
const providersKnown = (): boolean => providersLoaded.value || allProviders.value.length > 0;

/** Whether the named provider serves the assistant and can be used; Claude's own and OpenCode's free ones count. */
function providerServes(provider: string, assistant: AssistantId): boolean {
  if (provider === CLAUDE) return assistant === 'claude-code';
  if (provider === 'opencode') return assistant === 'opencode';
  const p = allProviders.value.find((x) => x.id === provider);
  return !!p && servesOf(p).includes(assistant) && (!p.needsKey || !!p.keyHint);
}

/** Whether the model the routine names — or its absence — fits the assistant. */
function modelFit(model: string | undefined, assistant: AssistantId): 'ok' | 'no-model' | 'choose-model' | 'model-unfit' {
  if (!model) {
    if (assistant === 'opencode') {
      if (appState.value?.opencode?.freeModels) return 'ok';
      if (!providersKnown()) return 'ok';
      // A provider that serves it but no model chosen: the missing thing is the model, not the provider.
      return opencodeProvider() ? 'choose-model' : 'no-model';
    }
    return 'ok';
  }
  const { provider } = parseRef(model);
  if (!providersKnown() && provider !== CLAUDE && provider !== 'opencode') return 'ok';
  return providerServes(provider, assistant) ? 'ok' : 'model-unfit';
}

export function routineReadiness(r: Pick<RoutineView, 'kind' | 'paused' | 'assistant' | 'model'>): RoutineReadiness | null {
  if (r.kind !== 'ai' || r.paused) return null;
  const assistant = savedAssistant(r.assistant);
  const state = appState.value;
  const on = assistant === 'opencode' ? !!state?.opencode?.on : state?.claudeCode?.on !== false;
  if (!on) return { reason: 'assistant-off', assistant };
  const fit = modelFit(r.model, assistant);
  if (fit !== 'ok') return { reason: fit, assistant, ...(r.model ? { model: r.model } : {}) };
  if (state?.ready && !state.ready.includes(assistant)) return { reason: 'assistant-not-ready', assistant };
  return null;
}

/** The reason alone, then the whole line the row and the Vista show, and how to fix it. */
export function readinessReasonText(b: RoutineReadiness): string {
  const tr = t.value;
  const assistant = ASSISTANT_NAMES[b.assistant] ?? b.assistant;
  if (b.reason === 'assistant-off') return tr('routines.blockedAssistantOff', { assistant });
  if (b.reason === 'assistant-not-ready') return tr('routines.blockedAssistantNotReady', { assistant });
  if (b.reason === 'no-model') return tr('routines.blockedNoModel', { assistant });
  if (b.reason === 'choose-model') return tr('routines.blockedChooseModel', { assistant });
  return tr('routines.blockedModel', { assistant, model: b.model ?? '' });
}
export const readinessText = (b: RoutineReadiness): string => t.value('routines.wontStartReason', { reason: readinessReasonText(b) });
export const readinessFixText = (reason: RoutineReadinessReason): string => t.value(FIX_KEY[reason]);
/** For Estado, one line per reason: the reason without the assistant's name. */
export const readinessGroupText = (reason: RoutineReadinessReason): string => t.value(REASON_KEY[reason]);

/** A command as the user should read it before saying yes: arguments with spaces or symbols quoted. */
export const commandLine = (args: string[]) => args.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : JSON.stringify(a))).join(' ');

export const when = (lang: Lang, at: number) => {
  const d = new Date(at);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat(lang, sameDay ? { timeStyle: 'short' } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);
};

const two = (n: number) => String(n).padStart(2, '0');

/** Minutes a zone is ahead of UTC at a moment (Europe/Madrid in winter: 60). */
function zoneOffset(zone: string, at: number): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at);
    const n = (k: string) => Number(parts.find((x) => x.type === k)?.value);
    return Math.round((Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute')) - Math.floor(at / 60_000) * 60_000) / 60_000);
  } catch { return null; }
}

/**
 * The server's time zone when its clock is not this page's, now or at any time this year (mid-January
 * and mid-July: a summer time of one and not the other counts too): the hours a cron says are the
 * server's, and the page says so. Null when they agree, or the server does not say (an older one).
 */
export function serverZone(now = Date.now(), mine = Intl.DateTimeFormat().resolvedOptions().timeZone): string | null {
  const zone = appState.value?.timeZone;
  if (!zone || zone === mine) return null;
  const year = new Date(now).getUTCFullYear();
  const moments = [now, Date.UTC(year, 0, 15, 12), Date.UTC(year, 6, 15, 12)];
  for (const at of moments) {
    const theirs = zoneOffset(zone, at);
    if (theirs === null) return null;
    if (theirs !== zoneOffset(mine, at)) return zone;
  }
  return null;
}

/** A schedule in words, with «hora del servidor (zona)» when the server's clock is not this page's. */
export function scheduleText(expr: string, tr: T): string {
  const zone = serverZone();
  return zone ? `${cronText(expr, tr)} · ${tr('routines.serverTime', { zone })}` : cronText(expr, tr);
}

/**
 * A day-of-week field that is a plain list of days («1», «1,4», «6,7»), in the week's order from
 * Monday (Sunday last, 7 read as 0); null for a range, a step or a day said twice («0,7»).
 */
function dayList(dow: string): number[] | null {
  if (!/^[0-7](,[0-7])*$/.test(dow)) return null;
  const days = dow.split(',').map((d) => +d % 7);
  if (new Set(days).size !== days.length) return null;
  return days.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
}

/** A cron in words for the common shapes; anything else is shown as it is. */
export function cronText(expr: string, tr: T, lang: Lang = appState.value?.lang ?? 'es'): string {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5 || !parseCron(expr)) return tr('routines.cron.raw', { expr });
  const [mi, h, dom, mon, dow] = f as [string, string, string, string, string];
  const num = (s: string) => /^\d+$/.test(s);
  const time = num(mi) && num(h) ? `${two(+h)}:${two(+mi)}` : '';
  if (mon !== '*') return tr('routines.cron.raw', { expr });
  let m: RegExpMatchArray | null;
  if ((m = mi.match(/^\*\/(\d+)$/)) && h === '*' && dom === '*' && dow === '*') return tr('routines.cron.everyMinutes', { n: m[1]! });
  if (num(mi) && h === '*' && dom === '*' && dow === '*') return tr('routines.cron.everyHour', { m: mi });
  if (num(mi) && (m = h.match(/^\*\/(\d+)$/)) && dom === '*' && dow === '*') return +mi === 0 ? tr('routines.cron.everyHours', { n: m[1]! }) : tr('routines.cron.everyHoursAt', { n: m[1]!, m: mi });
  if (!time) return tr('routines.cron.raw', { expr });
  if (dom === '*' && dow === '*') return tr('routines.cron.daily', { time });
  if (dom === '*' && dow === '1-5') return tr('routines.cron.weekdays', { time });
  const days = dayList(dow);
  if (dom === '*' && days) return tr('routines.cron.weekly', { time, day: new Intl.ListFormat(lang, { type: 'conjunction' }).format(days.map((d) => tr(`routines.days.${d}` as Key))) });
  if (num(dom) && dow === '*') return tr('routines.cron.monthly', { time, d: dom });
  return tr('routines.cron.raw', { expr });
}

/**
 * A session's own scheduled task's next run: the server's (its clock, like a routine's). Only when it
 * did not say, or what it said has already passed and no summary came since, is it worked out here.
 */
function sessionCronNext(c: SessionSummary['crons'][number], now: number): number | null {
  if (c.next !== undefined && (c.next === null || c.next >= now - 60_000)) return c.next;
  return parseCron(c.schedule) ? nextRun(c.schedule, now) : null;
}

/** One row of the Rutinas list, whatever its class. */
export type Entry =
  | { key: string; cls: 'local'; next: number | null; paused: boolean; routine: RoutineView }
  | { key: string; cls: 'scheduled'; next: number; paused: false; scheduled: ScheduledView; session: SessionSummary | undefined }
  | { key: string; cls: 'session'; next: number | null; paused: false; cron: SessionSummary['crons'][number]; session: SessionSummary }
  | { key: string; cls: 'cloud'; next: number | null; paused: boolean; cloud: CloudRoutineView };

export function entryTitle(e: Entry): string {
  if (e.cls === 'local') return e.routine.name;
  if (e.cls === 'scheduled') return `«${e.scheduled.text}»`;
  if (e.cls === 'cloud') return e.cloud.name || e.cloud.id;
  // A /loop or CronCreate prompt: its first words name it («vigilar-dependencias: …»).
  return e.cron.prompt.split(/[:\n]/)[0]!;
}

export function entries(v: RoutinesView, list: SessionSummary[], now = Date.now(), cloud: CloudRoutineView[] = []): Entry[] {
  return [
    ...cloud.map((c): Entry => ({ key: `n-${c.id}`, cls: 'cloud', next: c.enabled ? c.next : null, paused: !c.enabled, cloud: c })),
    ...v.routines.map((r): Entry => ({ key: `r-${r.id}`, cls: 'local', next: r.next, paused: r.paused, routine: r })),
    ...v.scheduled.map((s): Entry => ({ key: `s-${s.id}`, cls: 'scheduled', next: s.at, paused: false, scheduled: s, session: list.find((x) => x.id === s.sessionId) })),
    ...list.filter((s) => s.status === 'open').flatMap((s) => s.crons.map((c): Entry => ({ key: `c-${s.id}-${c.id}`, cls: 'session', next: sessionCronNext(c, now), paused: false, cron: c, session: s }))),
  ];
}

/** «Próximas»: today, this week, later; paused apart. */
export function groups(list: Entry[], now = Date.now()): { key: 'today' | 'week' | 'later' | 'paused'; items: Entry[] }[] {
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  const week = now + 7 * 864e5;
  const sorted = [...list].sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity));
  const out = [
    { key: 'today' as const, items: sorted.filter((e) => !e.paused && e.next !== null && e.next <= end.getTime()) },
    { key: 'week' as const, items: sorted.filter((e) => !e.paused && e.next !== null && e.next > end.getTime() && e.next <= week) },
    { key: 'later' as const, items: sorted.filter((e) => !e.paused && (e.next === null || e.next > week)) },
    { key: 'paused' as const, items: sorted.filter((e) => e.paused) },
  ];
  return out.filter((g) => g.items.length);
}

export const runStatusKey = (r: RunView): Key => `routines.run.${r.status}`;

/** The local midnight of a moment: the key a run's day is grouped by. */
export const startOfDay = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); };

/**
 * A moment by its day and time, as the mockup writes it: «hoy 7:00», «ayer 7:00», «mañana 9:00» and
 * «vie 7:00» within a week; the date beyond. `upper` capitalises the first letter (a row's start).
 */
export function dayTime(lang: Lang, at: number, now = Date.now(), upper = false): string {
  const time = new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(at);
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 864e5);
  const day = Math.abs(days) <= 1
    ? new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(days, 'day')
    : Math.abs(days) < 7
      ? new Intl.DateTimeFormat(lang, { weekday: 'short' }).format(at).replace(/\.$/, '')
      : new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(at).replace(/\.$/, '');
  const s = `${day} ${time}`;
  return upper ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** The hour a routine runs, for its row: «07:00» today, «mañana 9:00», «dom 22:00» (also when paused). */
export function rowTime(lang: Lang, at: number | null, now = Date.now()): string {
  if (at === null) return '—';
  if (startOfDay(at) === startOfDay(now)) return new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(at);
  return dayTime(lang, at, now);
}

/**
 * When it would run next if it were not paused, worked out in this page: only for cloud routines now
 * (a local one's comes from the server, `upcoming`, on the clock it runs by).
 */
export const nextIgnoringPause = (schedule: string | null | undefined, now = Date.now()): number | null => (schedule && parseCron(schedule) ? nextRun(schedule, now) : null);
