import { api, ApiError } from './api.ts';
import { toolTitle } from './tool-tag.ts';
import { viewOf } from '../../src/shared/tool-view.ts';
import { parseSse, type SseMessage } from './sse.ts';
import { cloneProgress } from './clone.ts';
import { backoffSeconds } from '../../src/shared/backoff.ts';
import { battutaClosed } from './closed-flag.ts';
import { appState, connection, go, route, routeId, openSession, t, receiveState, repoCreated } from './store.ts';
import { effect } from '@preact/signals';
import type { UiPrefs, CheckView, AppsView, SessionSummary, ProjectView, AppState, ExternalLive, RestartPrepView, RestartResumedView, CloseResumeView } from '../../src/shared/api.ts';
import type { ChatInput } from '../../src/shared/chat.ts';
import { reseedRoom, roomChatEvent } from './room-tails.ts';
import { upsert, applyChatEvent, loadSessions, reloadChats, forgetChatSeqs, loadProjects, loadOutside, projects, projectsLoaded, sessions, externalLive, myAdoptions, parkedWorktrees, generatedTick, outsideChanged, sessionById, forgetSession } from './sessions.ts';
import { applyAutomation, openTrialSession } from './automation.ts';
import { trialCardInSight } from './builder/trial-sight.ts';
import type { AutomationView, SaveFailure } from '../../src/shared/api.ts';
import { showToast, showToastLater } from './toast.ts';
import { pulse, pulseAll } from './session-pulse.ts';
import type { WorktreeView } from './api.ts';
import { routinesView, loadRoutines, loadRepoTrustPending } from './routines.ts';
import { sessionProposals, loadSessionProposals } from './session-proposals.ts';
import { coordinatorCap, loadCoordinatorCap, type CapView } from './coordinator-cap.ts';
import { loadTeam, scheduleTeam, team } from './team.ts';
import type { TeamView } from '../../src/shared/team.ts';
import type { SessionProposalView } from '../../src/shared/api.ts';
import type { RoutinesView } from '../../src/shared/api.ts';
import { limits, cloudView } from './usage.ts';
import { catalog, drafts, dropDraft, loadCatalog } from './catalog.ts';
import { defaults, setProviders, providerModels, loadModelSettings, followOpencode, opencodeLevels } from './models.ts';
import type { Defaults, ProviderView } from '../../src/shared/api.ts';
import type { Catalog } from '../../src/shared/api.ts';
import type { LimitView } from '../../src/shared/usage.ts';
import type { CloudView } from './api.ts';
import { selfUpdate, loadSelfUpdate } from './self-update.ts';
import { backupView, restoreView } from './backup.ts';
import { routinesFor, officeKey } from './modules.ts';
import { deliverablesTick, shownTick } from './deliverables.ts';
import { loadPendingDeliverables, deliverableShown } from './deliverables-turn.ts';
import { libraryTick, commandsTick, loadLibraryProposals } from './library.ts';
import { connectorsTick } from './connectors.ts';
import type { SelfUpdateView, ReleaseView, BackupView, RestoreView } from '../../src/shared/api.ts';
import { release, loadRelease } from './release.ts';
import { loadMailUnread, mailLive, openMail, refreshMailDrafts } from './mail.ts';
import { loadTaskProposals, loadTasksModel, taskProposals, tasksLive } from './tasks.ts';
import { loadFlowCards } from './flows-cards.ts';
import { loadMailRoutineAsks } from './mail-routine-asks.ts';
import { appEvent, loadApps } from './app-kit/plugs.ts';
import type { TaskProposalView } from '../../src/shared/tasks.ts';
import type { MailNoticeBatch } from '../../src/shared/mail.ts';

let boot: string | null = null;
let lastSeq: number | null = null;
let attempt = 0;


/**
 * The waits of a session a notification was already decided for, in any tab of this browser (it
 * was shown, or its session was in front): a tab that was told to reset does not repeat them.
 * Kept in localStorage, the newest 200; without it (private mode), nothing is remembered.
 */
const NOTIFIED_KEY = 'battuta.notified';
const NOTIFIED_MAX = 200;
function notifiedList(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(NOTIFIED_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}
function markNotified(...ids: string[]): void {
  if (!ids.length) return;
  const add = new Set(ids);
  try { localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...notifiedList().filter((x) => !add.has(x)), ...add].slice(-NOTIFIED_MAX))); } catch { /* private mode */ }
}
/** Whether this browser keeps what markNotified writes (not in some private modes). */
function remembers(): boolean {
  try { localStorage.setItem(`${NOTIFIED_KEY}.probe`, '1'); localStorage.removeItem(`${NOTIFIED_KEY}.probe`); return true; } catch { return false; }
}

/** How long a trial's card may take to come into view before its notice is decided. */
export const TRIAL_SIGHT_MS = 700;

/**
 * A browser notification for something that waits (spec 6): never for the session in front,
 * one per wait (tag), and clicking it opens that session. Nothing is approved from it.
 */
function notify(n: { sessionId: string; askId: string; title: string; body: string; routineId?: string; runId?: string }, waited = false): void {
  const s = appState.value;
  if (!s || s.notifications !== 'on' || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (n.routineId && n.runId) { notifyRun({ ...n, routineId: n.routineId, runId: n.runId }); return; }
  const outside = n.askId.startsWith('outside-');
  const turn = n.askId.startsWith('turn-');
  const ses = sessionById(n.sessionId);
  // A draft's trial is in front only when its card is in sight: the session whose draft it runs is
  // open and its card is on screen (another tab of the panel, a narrow screen on Chat, or the card
  // scrolled away is not in front, so the notice goes).
  const draftOf = ses?.automation?.role === 'trial' ? ses.automation.sessionId : null;
  // Its card may be on its way into view (TrialCard scrolls to it when the permission arrives): the
  // answer is read once that scroll had time to end.
  if (draftOf && !waited && !document.hidden && route.value === 'session' && routeId.value === draftOf) {
    setTimeout(() => notify(n, true), TRIAL_SIGHT_MS);
    return;
  }
  const inFront = !document.hidden
    && (((route.value === 'session' || route.value === 'outside') && routeId.value === n.sessionId)
      || (!!draftOf && route.value === 'session' && routeId.value === draftOf && trialCardInSight(n.sessionId)));
  if (!inFront) {
    if (turn) { if (ses && !ses.unseen) return; }
    else if (!outside && ses?.asks.some((a) => a.id === n.askId) === false) return;
  }
  if (!outside && !turn) markNotified(n.askId);
  if (inFront) return;
  const note = new Notification(n.title, { body: n.body, tag: n.askId });
  // A trial opens the session whose draft it runs, on its tab (E7).
  note.onclick = () => { window.focus(); if (draftOf) openTrialSession(ses!); else openSession(n.sessionId, { outside }); note.close(); };
}

/**
 * A routine's run the clock started that failed (core/routine-notices.ts): once per run in this
 * browser, whatever tab or replay brings it again (markNotified); not while its routine is in front.
 * Clicking it opens that run on its routine's runs.
 */
function notifyRun(n: { askId: string; title: string; body: string; routineId: string; runId: string }): void {
  if (notifiedList().includes(n.askId)) return;
  markNotified(n.askId);
  if (!document.hidden && route.value === 'routines' && routeId.value === `r-${n.routineId}`) return;
  const note = new Notification(n.title, { body: n.body, tag: n.askId });
  note.onclick = () => { window.focus(); go('routines', `r-${n.routineId}`, undefined, { tab: 'runs', run: n.runId }); note.close(); };
}

/**
 * After any other reading of the whole state (the tab opening, a restart, a reconnection): what it
 * shows waiting was told elsewhere (by the server while no tab listened, or by the tabs that did),
 * so a later reset does not tell it again. A reset on reconnecting (before the hello) is one of these.
 */
const markKnown = (): void => markNotified(...knownAsks());

/** The waits this tab knows of, from its sessions. */
const knownAsks = (): Set<string> => new Set(sessions.value.flatMap((x) => x.asks.map((a) => a.id)));
/** This connection's hello came: a reset from now on is one of a tab that fell behind while connected. */
let live = false;

/**
 * After a reset on a live stream: the tab fell behind while connected, so it lost notify
 * events, and the server, with a tab open, showed none of its own. Once the state is read again,
 * each pending wait no tab of this browser had a notification for (markNotified) gets one, through
 * notify (so not for the session in front). By what was notified, not by what the tab knew: a
 * session event may have gone out and its notify been the one dropped. Only
 * without localStorage, the waits the tab knew before the reset (`known`) count as told.
 */
function notifyMissed(known: Set<string>): void {
  const tr = t.value;
  const remembered = remembers();
  const told = new Set(notifiedList());
  for (const x of sessions.value) {
    for (const a of x.asks) {
      if (remembered ? told.has(a.id) : known.has(a.id)) continue;
      const body = tr(a.ask === 'question' ? 'notify.question' : a.ask === 'plan' ? 'notify.plan' : 'notify.permission', { tool: toolTitle(a.toolName, viewOf({ name: a.toolName, toolCall: a.toolCall }).title) });
      notify({ sessionId: x.id, askId: a.id, title: x.name, body });
    }
  }
}

/**
 * The notice of new mail, with the same system as a session's wait: the person's switch and the
 * browser's permission, never the thread's body, and a click opens that thread. A burst is one
 * notice; with the mail screen in front, nothing covers it.
 */
function notifyMail(b: MailNoticeBatch): void {
  const s = appState.value;
  if (!s || s.notifications !== 'on' || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (!document.hidden && route.value === 'mail') return;
  const tr = t.value;
  const title = b.count === 1
    ? b.from || b.subject
    : tr(b.kind === 'important' ? 'mail.noticeManyImportant' : 'mail.noticeManyNew', { n: b.count });
  const body = b.count === 1 ? (b.from ? b.subject : '') : [b.from, b.subject].filter(Boolean).join(' — ');
  const note = new Notification(title, { body, tag: `mail-${b.account}` });
  note.onclick = () => { window.focus(); openMail(b.message); note.close(); };
}

/** `live`: it came on the stream after the hello, not replayed nor applied after reading the whole state. */
function apply(type: string, data: unknown, seq = 0, live = false): void {
  const s = appState.value;
  if (!s) return;
  if (type === 'notify') notify(data as { sessionId: string; askId: string; title: string; body: string; routineId?: string; runId?: string });
  else if (type === 'settings') {
    appState.value = { ...s, ...(data as Partial<AppState>) };
    // OpenCode turned on or off: the providers that serve it come again.
    if ((data as Partial<AppState>).opencode) followOpencode(s.opencode?.on, (data as Partial<AppState>).opencode?.on);
    // A module turned on or off: Rutinas' own part comes back or goes.
    if ((data as Partial<AppState>).modules) { void loadRoutines().catch(() => {}); void loadPendingDeliverables(); void loadLibraryProposals(); loadApps(); }
  }
  else if (type === 'session') {
    const next = data as SessionSummary;
    // Entregables says each file's session by name: read again when a name changes or a session appears, not on every state.
    const before = sessionById(next.id);
    // Also one that comes back (restored from the trash, adopted with «Seguir en Battuta»).
    if (!before || before.name !== next.name) deliverablesTick.value++;
    upsert(next);
    scheduleTeam();
    pulse(next.id);
  }
  else if (type === 'projects') { projects.value = data as ProjectView[]; projectsLoaded.value = true; void loadOutside(); }
  else if (type === 'repo-created') repoCreated.value++;
  else if (type === 'clone-progress') cloneProgress.value = [...cloneProgress.value.slice(-20), (data as { line: string }).line];
  else if (type === 'worktrees-parked') parkedWorktrees.value = data as WorktreeView[];
  else if (type === 'worktree-trashed') { const w = data as { repo: string; path: string }; showToastLater(t.value(officeKey('worktree.trashedToast', 'worktree.trashedToastOffice')), async () => { await api.worktree('untrash', w.repo, w.path); }); }
  // The templates only come with GET /api/routines: the event keeps the ones the page has. An event
  // carries no one's `editing` (it reaches every tab): this page keeps what it read, and reads the list
  // again so a draft opening or closing is what its owner sees.
  else if (type === 'routines') {
    const v = data as RoutinesView;
    const prev = routinesView.value;
    const editing = new Map(prev.routines.map((r) => [r.id, r.editing]));
    routinesView.value = routinesFor({ ...v, routines: v.routines.map((r) => ({ ...r, editing: editing.get(r.id) ?? null })), templates: v.templates ?? prev.templates });
    deliverablesTick.value++;
    void loadRepoTrustPending();
    void loadRoutines().catch(() => {});
  }
  else if (type === 'limits') limits.value = data as LimitView[];
  else if (type === 'generated') { const id = (data as { sessionId: string }).sessionId; generatedTick.value = { ...generatedTick.value, [id]: (generatedTick.value[id] ?? 0) + 1 }; deliverablesTick.value++; }
  else if (type === 'deliverables') { deliverablesTick.value++; shownTick.value++; void loadPendingDeliverables(); deliverableShown(data, live); }
  else if (type === 'library') libraryTick.value++;
  else if (type === 'mail' || type === 'mail-notice') { void loadMailUnread(); mailLive.value++; }
  else if (type === 'mail-notices') { void loadMailUnread(); mailLive.value++; notifyMail(data as MailNoticeBatch); }
  else if (type === 'mail-move-failed') {
    const one = data as { person?: string; moved?: number; failed?: number; error?: string };
    const mine = !one.person || !appState.value?.person || one.person === appState.value.person;
    if (live && mine) {
      const moved = one.moved ?? 0;
      if (moved > 0) showToast(t.value('mail.moveServerPartial', { moved, failed: one.failed ?? 0 }), undefined, { alert: true });
      else showToast(t.value(one.error === 'needs-approval' ? 'mail.moveServerNeedsApproval' : 'mail.moveServerFailed'), undefined, { alert: true });
    }
    void loadMailUnread();
    mailLive.value++;
  }
  // A draft changed (also sent or discarded elsewhere): a routine's send waiting in «Te toca» may be gone.
  else if (type === 'mail-draft') { refreshMailDrafts(); void loadMailRoutineAsks(); }
  else if (type === 'mail-routine-asks') void loadMailRoutineAsks();
  // An app's own event (`app.<id>`): that app reads it.
  else if (appEvent(type, data)) { /* the app's */ }
  else if (type === 'tasks') { tasksLive.value++; void loadTasksModel(); }
  // A flow left a case in «Te toca», the person decided it, or a routine's cards closed or opened.
  else if (type === 'flow-cards') void loadFlowCards();
  else if (type === 'task-proposals') taskProposals.value = data as TaskProposalView[];
  else if (type === 'commands') commandsTick.value++;
  // A connector was added, changed or removed, or an account came back: the screens showing them
  // ask again, with the project each one is looking at (the event carries only the global view).
  else if (type === 'connectors' || type === 'connector-account') connectorsTick.value++;
  else if (type === 'session-proposals') sessionProposals.value = data as SessionProposalView[];
  else if (type === 'coordination') coordinatorCap.value = data as CapView;
  else if (type === 'team') team.value = data as TeamView;
  else if (type === 'catalog') catalog.value = data as Omit<Catalog, 'commands'>;
  else if (type === 'drafts') drafts.value = data as Record<string, string>;
  else if (type === 'defaults') defaults.value = data as Defaults;
  else if (type === 'providers') {
    setProviders(data as ProviderView[]);
    // A changed provider (key, models typed by hand) lists its models again when next asked.
    providerModels.value = {};
  }
  // The effort levels OpenCode gave for a model a session chose.
  else if (type === 'opencode-levels') opencodeLevels.value = data as typeof opencodeLevels.value;
  else if (type === 'cloud-routines') cloudView.value = data as CloudView;
  else if (type === 'external-live') { externalLive.value = data as ExternalLive[]; void loadOutside(); }
  else if (type === 'external-changed') { outsideChanged.value++; void loadOutside(); }
  else if (type === 'adopted') {
    const a = data as { id: string; request?: string };
    void loadSessions();
    if (a.request && myAdoptions.has(a.request)) { myAdoptions.delete(a.request); openSession(a.id); }
  }
  else if (type === 'automation') {
    const a = data as { sessionId: string; view: AutomationView };
    applyAutomation(a.view);
  }
  else if (type === 'session-removed') {
    forgetSession((data as { id: string }).id);
    scheduleTeam();
    // Deleted or let go, maybe from another tab: a save still pending must not bring its draft back.
    dropDraft((data as { id: string }).id);
    // Its files now open from the project, or it went to the terminal: Entregables reads again.
    deliverablesTick.value++;
    // Let go with «Llevar a la terminal» or «Devolver al IDE»: it is an outside one now.
    void loadOutside();
  }
  else if (type === 'chat') {
    const c = data as { sessionId: string; event: ChatInput };
    applyChatEvent(c.sessionId, c.event, seq);
    // Sesiones' control room follows its tiles' sessions (issue 189); a no-op when it is not on screen.
    roomChatEvent(c.sessionId, c.event, seq);
    pulse(c.sessionId);
  }
  // Over what the page has: a block the sender left out (an older server) is kept, not dropped.
  else if (type === 'ui') appState.value = { ...s, ui: { ...s.ui, ...(data as UiPrefs) } };
  else if (type === 'checks') appState.value = { ...s, checks: data as CheckView[] };
  // An app installed, updated or removed from Ajustes › Módulos, here or in another tab.
  else if (type === 'apps') appState.value = { ...s, apps: data as AppsView };
  else if (type === 'self-update') selfUpdate.value = data as SelfUpdateView;
  // Copia de seguridad: the list of copies stays until the page asks for it again.
  else if (type === 'restore') restoreView.value = data as RestoreView;
  else if (type === 'backup') { backupView.value = { ...(data as BackupView), copies: backupView.value?.copies }; appState.value = { ...s, backup: data as BackupView }; }
  else if (type === 'release') release.value = data as ReleaseView;
  // A prepared restart (spec 5): the bar shows it while it lasts.
  else if (type === 'restart-prep') appState.value = { ...s, restartPrep: (data as RestartPrepView).phase === 'idle' ? null : data as RestartPrepView };
  // Folder trust: the update's one-time list, answered here or in another tab.
  else if (type === 'folder-trust') appState.value = { ...s, folderTrustReview: (data as { review?: string[] }).review ?? [] };
  // sessions.json not written: Estado says it until a try lands.
  else if (type === 'sessions-save') appState.value = { ...s, sessionsNotSaved: (data as { failure: SaveFailure | null }).failure };
  else if (type === 'restart-resumed') appState.value = { ...s, restartResumed: data as RestartResumedView | null };
  else if (type === 'close-resume') appState.value = { ...s, closeResume: data as CloseResumeView | null };
  // «Actualizar» rebuilt the page: like a new state with another page, the tab offers to reload.
  else if (type === 'page') receiveState({ ...s, page: (data as { page: string | null }).page });
}

/**
 * Reloads the whole state. Events that arrive meanwhile are kept and applied afterwards if they are
 * newer than the state.
 */
let refreshing: { seq: number; type: string; data: unknown }[] | null = null;
/** One refresh at a time: two at once shared `refreshing`, and one nulled it under the other. */
let refreshingPromise: Promise<void> | null = null;
function refresh(): Promise<void> {
  if (refreshingPromise) return refreshingPromise;
  refreshingPromise = doRefresh().finally(() => { refreshingPromise = null; });
  return refreshingPromise;
}
async function doRefresh(): Promise<void> {
  refreshing = [];
  try {
    const s = await api.state();
    // Another server: its event numbers start again, the chats' old ones must not hide them.
    if (s.boot !== boot) forgetChatSeqs();
    receiveState(s);
    // What came while the state was asked is older than the lists asked next: applied now, so
    // the lists go over it, never it over them. What comes while they load is applied after them.
    let seen = s.seq;
    for (const e of refreshing.splice(0)) if (e.seq > s.seq) { apply(e.type, e.data, e.seq); seen = e.seq; }
    // One list that fails keeps what it showed: it must not drop the events that wait nor the
    // chats on screen, which come next.
    const lists = await Promise.allSettled([loadSessions(), loadProjects(), loadRoutines(), loadSessionProposals(), loadLibraryProposals(), loadCoordinatorCap(), loadTeam(), loadTasksModel(), loadTaskProposals(), loadFlowCards(), loadMailRoutineAsks(), api.usage('today').then((u) => { limits.value = u.limits; }), api.cloud().then((c) => { cloudView.value = c; }), loadCatalog(), loadModelSettings(), loadSelfUpdate(), loadRelease(), loadPendingDeliverables()]);
    for (const r of lists) if (r.status === 'rejected') console.warn('a list was not read again:', r.reason);
    // Only the chats on screen now, whatever the address; the others when opened.
    await reloadChats();
    // The control room's tails too: asked again, with the floors their answer gives.
    reseedRoom();
    boot = s.boot;
    lastSeq = seen;
    for (const e of refreshing) if (e.seq > seen) { apply(e.type, e.data, e.seq); lastSeq = e.seq; }
    // What follows a session (Actividad) may have missed events: it asks again for what changed.
    pulseAll();
  } finally {
    refreshing = null;
  }
}

/**
 * One event of the stream. One that cannot be read or applied never ends the stream: that
 * would reconnect, get the same event again and loop for ever. It is said in the console, the stream
 * goes past it, and the whole state is asked again, since what it carried is not on the page.
 */
function handle(m: SseMessage): void {
  try {
    handleOne(m);
  } catch (e) {
    console.error(`event ${m.event} (${m.id || 'no id'}) left out:`, e);
    const seq = Number(m.id);
    if (Number.isInteger(seq) && (lastSeq === null || seq > lastSeq)) lastSeq = seq;
    if (!refreshing) void refresh().then(markKnown, (err: unknown) => console.error('refresh after a bad event:', err));
  }
}

function handleOne(m: SseMessage): void {
  if (m.event === 'hello') {
    const hello = JSON.parse(m.data) as { seq: number; boot: string };
    live = true;
    if (boot !== hello.boot) void refresh().then(markKnown);
    return;
  }
  if (m.event === 'reset') {
    if (!live) { void refresh().then(markKnown); return; }
    const known = knownAsks();
    void refresh().then(() => notifyMissed(known));
    return;
  }
  const seq = Number(m.id);
  const data = JSON.parse(m.data);
  if (refreshing) { refreshing.push({ seq, type: m.event, data }); return; }
  if (Number.isInteger(seq)) lastSeq = seq;
  // Replayed after a reconnect comes before the hello: `live` is false until then.
  apply(m.event, data, seq, live);
}

/** One stream per tab; reconnects with back-off and catches up from the last seen event. */
export async function connect(): Promise<void> {
  // Closed from a page: no stream any more; the closed page looks for Battuta by itself.
  if (battutaClosed.value) return;
  const ac = new AbortController();
  stream = ac;
  live = false;
  try {
    const res = await api.events(boot, lastSeq, ac.signal);
    attempt = 0;
    const wasLost = connection.value.kind === 'lost';
    connection.value = { kind: 'open' };
    if (wasLost) void refresh().then(markKnown);
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const parsed = parseSse(buffer + value);
      buffer = parsed.rest;
      parsed.messages.forEach(handle);
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return; // signed out: the app shows the locked view
  }
  if (battutaClosed.value) return;
  const wait = backoffSeconds(attempt++);
  let left = wait;
  connection.value = { kind: 'lost', retryIn: left };
  waitTick = setInterval(() => {
    left -= 1;
    if (left <= 0) retryNow();
    else connection.value = { kind: 'lost', retryIn: left };
  }, 1000);
}

let waitTick: ReturnType<typeof setInterval> | null = null;
let stream: AbortController | null = null;
effect(() => {
  if (!battutaClosed.value) return;
  stream?.abort();
  if (waitTick) { clearInterval(waitTick); waitTick = null; }
});
/** «Reintentar»: ends the back-off wait and connects at once. */
export function retryNow(): void {
  if (!waitTick) return;
  clearInterval(waitTick);
  waitTick = null;
  void connect();
}
