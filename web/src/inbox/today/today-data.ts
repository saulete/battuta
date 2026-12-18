import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import type { DeliverableRow, ExternalLive, SessionSummary } from '../../../../src/shared/api.ts';
import type { MailThreadRow } from '../../../../src/shared/mail.ts';
import { DEMO_TRIES } from '../../../../src/shared/demo-tries.ts';
import { api } from '../../api.ts';
import { deliverablesQuery, deliverablesTick } from '../../deliverables.ts';
import { mailAccount, mailFilter, mailLive, openMail } from '../../mail.ts';
import { isOn, routinesFor } from '../../modules.ts';
import { entries, routinesView, type Entry } from '../../routines.ts';
import { projects, runningSessions, sessionById, sessions, shownExternal } from '../../sessions.ts';
import { now } from '../../store.ts';
import type { TurnEntry } from '../turn-rows.ts';
import { shownCloud } from '../../usage.ts';

/** What the cover reads from Correo: the important threads still unread and how many accounts it read. */
export interface TodayMail {
  accounts: number;
  unread: number;
  rows: MailThreadRow[];
}

/** Read by the cover and, on a phone, by its summary line; both ask the server on the events that already come. */
export const todayMail = signal<TodayMail | null>(null);
/** What was delivered since yesterday, newest first: the cover's block and the first acta's way out. */
export const todayDelivered = signal<DeliverableRow[]>([]);

/** The latest read of each kind wins: two effects in a hurry never leave an older answer on top. */
let mailRead = 0;
let deliveredRead = 0;

export async function loadTodayMail(): Promise<void> {
  const read = ++mailRead;
  if (!isOn('mail')) { todayMail.value = null; return; }
  try {
    const view = await api.mail.inbox('important', undefined, 200);
    if (read !== mailRead) return;
    // Only the important threads: the tab's number also counts «Por revisar», which is not this block.
    const rows = view.threads.filter((row) => row.unread);
    todayMail.value = { accounts: view.accounts.length, unread: rows.length, rows };
  } catch {
    // The module went off, or the account cannot be read: no block, never an old one.
    if (read === mailRead) todayMail.value = null;
  }
}

export async function loadTodayDelivered(): Promise<void> {
  const read = ++deliveredRead;
  if (!isOn('deliverables')) { todayDelivered.value = []; return; }
  try {
    const view = await api.deliverables(deliverablesQuery('all', null, 'all', 30, true, false, true));
    if (read !== deliveredRead) return;
    const since = startOfYesterday(now.value);
    todayDelivered.value = view.delivered.filter((row) => row.at >= since);
  } catch {
    if (read === deliveredRead) todayDelivered.value = [];
  }
}

export function useTodayMail(): void {
  const mailOn = isOn('mail');
  const mailChange = mailLive.value;
  useEffect(() => { void loadTodayMail(); }, [mailOn, mailChange]);
}

export function useTodayDelivered(): void {
  const deliverablesOn = isOn('deliverables');
  const deliveredChange = deliverablesTick.value;
  useEffect(() => { void loadTodayDelivered(); }, [deliverablesOn, deliveredChange]);
}

/** The cover's two reads; the phone's line only needs the mail one. */
export function useTodayData(): void {
  useTodayMail();
  useTodayDelivered();
}

export const startOfYesterday = (at: number): number => {
  const d = new Date(at);
  d.setDate(d.getDate() - 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const startOfTheDayAfterTomorrow = (at: number): number => {
  const d = new Date(at);
  d.setDate(d.getDate() + 2);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

export interface WorkingNow {
  sessions: SessionSummary[];
  outside: ExternalLive[];
  count: number;
}

/** What works now: Battuta's sessions and the outside ones that are busy, as Sesiones counts them. */
export function workingNow(): WorkingNow {
  const mine = runningSessions();
  const outside = shownExternal.value.filter((x) => x.status === 'busy' && !(x.entrypoint ?? '').startsWith('sdk-'));
  return { sessions: mine, outside, count: mine.length + outside.length };
}

/** Routines and scheduled messages that come today or tomorrow, soonest first (at most three). */
export function nextTodayTomorrow(): Entry[] {
  if (!isOn('routines')) return [];
  const at = now.value;
  const end = startOfTheDayAfterTomorrow(at);
  return entries(routinesFor(routinesView.value), sessions.value, at, shownCloud.value.routines)
    .filter((entry) => !entry.paused && entry.next !== null && entry.next >= at && entry.next < end)
    .sort((a, b) => (a.next ?? 0) - (b.next ?? 0))
    .slice(0, 3);
}

const MINUTES_RECIPE = DEMO_TRIES.find((x) => x.id === 'minutes')?.recipe?.name ?? null;

/** The demo's minutes: its first session, run from the included recipe in the demo project. */
export function isMinutesSession(s: Pick<SessionSummary, 'recipe' | 'projectPath'>): boolean {
  if (!MINUTES_RECIPE || s.recipe?.name !== MINUTES_RECIPE) return false;
  return projects.value.some((p) => p.demo === true && p.path === s.projectPath);
}

export interface FirstActa {
  deliverable: DeliverableRow;
}

type TurnRows = {
  waitingEntries: TurnEntry[];
  seeEntriesList: TurnEntry[];
  laterEntriesList: TurnEntry[];
  notices: TurnEntry[];
  delegated: readonly unknown[];
};

/**
 * «Tu primera acta está lista»: the only thing there is the demo's minutes session, finished, and the
 * document it delivered. The session may still be unseen (its row in «Para ver») or already seen:
 * whoever waited in it until the end has seen it, and the acta is still the whole day. Anything else
 * (another turn, a working session, mail, something scheduled for today or tomorrow) makes it an
 * ordinary day and the cover says so.
 */
export function firstActaOf(rows: TurnRows, delivered: DeliverableRow[], mail: TodayMail | null, working: number, next: Entry[]): FirstActa | null {
  if (rows.waitingEntries.length || rows.laterEntriesList.length || rows.delegated.length) return null;
  if (working || next.length) return null;
  if (mail && mail.unread > 0) return null;
  if (delivered.length !== 1) return null;
  const deliverable = delivered[0]!;
  const sessionId = deliverable.sessionId ?? deliverable.versions?.find((v) => v.sessionId)?.sessionId;
  if (!sessionId) return null;
  const session = sessionById(sessionId);
  if (!session || !isMinutesSession(session)) return null;
  if (session.lastTurnOk === false) return null;
  if (session.state === 'running' || session.state === 'starting' || session.state === 'requires_action') return null;
  // Its own row in «Para ver» is fine; a second thing to see is not the first acta any more.
  if (rows.seeEntriesList.length > 1) return null;
  const entry = rows.seeEntriesList[0];
  if (entry && (entry.target.kind !== 'session' || entry.target.sessionId !== session.id)) return null;
  return { deliverable };
}

/** Correo's Important tab, from a line of the cover. */
export function openImportantMail(): void {
  mailFilter.value = 'important';
  mailAccount.value = '';
  openMail();
}
