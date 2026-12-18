import { signal } from '@preact/signals';
import type { TeamView } from '../../src/shared/team.ts';
import { api } from './api.ts';
import { showToast } from './toast.ts';
import { t } from './store.ts';

/** The team (spec 6, phase 3): the switch of each session and its brakes, followed by the page. */
export const team = signal<TeamView>({ limits: { childrenPerSession: 5, openChildren: 10, depth: 2, messages: 30 }, sessions: {} });

export async function loadTeam(): Promise<void> {
  try { team.value = await api.team(); } catch { /* the page keeps what it has */ }
}

let scheduled: ReturnType<typeof setTimeout> | null = null;
/** A session was made, gone or changed: its switch may be new (a default on, a stop), asked once. */
export function scheduleTeam(): void {
  if (scheduled) return;
  scheduled = setTimeout(() => { scheduled = null; void loadTeam(); }, 250);
}

export const teamOn = (id: string): boolean => team.value.sessions[id]?.enabled ?? false;

/** A coordinator answered for this session, or closed or archived it: Activity has those events. */
export const teamEvents = (id: string): boolean => team.value.sessions[id]?.events === true;

export async function setTeam(id: string, enabled: boolean): Promise<void> {
  try { await api.setTeam(id, enabled); await loadTeam(); } catch { showToast(t.value('team.switchFailed')); }
}

export async function stopTeam(id: string): Promise<number> {
  try {
    const r = await api.stopTeam(id);
    await loadTeam();
    showToast(r.stopped === 1 ? t.value('team.stoppedOne') : t.value('team.stoppedMany', { n: r.stopped }));
    return r.stopped;
  } catch { showToast(t.value('team.stopFailed')); return 0; }
}
