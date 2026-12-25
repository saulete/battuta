import { t, appState } from '../../store.ts';
import { cronText, dayTime, entryTitle, groups, nextIgnoringPause, runStatusKey, when, routineReadiness, readinessText, type Entry } from '../../routines.ts';
import { projectName, sessions } from '../../sessions.ts';
import { flowWaitingGroups } from '../../flows-cards.ts';
import { ListRow, TypeLabel } from '../../design/primitives.tsx';
import { DesignIcon, type IconName } from '../../design/Icon.tsx';
import type { CloudRoutineView } from '../../api.ts';
import type { RunView } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';

/**
 * Rutinas' row, and the day groups it lives in: the whole name at the top, in up to two lines, and
 * one small line below with its kind, when it runs, its project and its last runs. It only chooses;
 * the detail has the actions.
 */

const lang = () => appState.value?.lang ?? 'es';
const dayStart = (at: number) => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); };
const cloudWhen = (c: CloudRoutineView) => (c.schedule ? cronText(c.schedule, t.value) : c.runOnceAt ? t.value('cloud.once', { when: when(lang(), c.runOnceAt) }) : '—');
/** A local routine's run of today, if it already ran (it belongs to «Hoy» even if its next is tomorrow). */
const ranToday = (e: Entry, now: number) => (e.cls === 'local' && !e.paused ? [...e.routine.runs].reverse().find((r) => r.status !== 'skipped' && r.at >= dayStart(now) && r.at <= now) ?? null : null);

/** «Hoy» also holds what already ran today, at the hour it ran (the mockup's day view). */
export function dayGroups(list: Entry[], now: number): ReturnType<typeof groups> {
  const end = dayStart(now) + 864e5;
  const done = list.filter((e) => ranToday(e, now) && !(e.next !== null && e.next < end));
  const gs = groups(list.filter((e) => !done.includes(e)), now);
  if (!done.length) return gs;
  const today = gs.find((g) => g.key === 'today');
  const items = [...done, ...(today?.items ?? [])].sort((a, b) => (entryTime(a, now) ?? Infinity) - (entryTime(b, now) ?? Infinity));
  return [{ key: 'today', items }, ...gs.filter((g) => g.key !== 'today')];
}

/** The hour a row shows: today's run if it already ran, the next run, or for a paused one the hour it would run. */
function entryTime(e: Entry, now: number): number | null {
  const ran = ranToday(e, now);
  if (ran && !(e.next !== null && e.next < dayStart(now) + 864e5)) return ran.at;
  if (!e.paused) return e.next;
  if (e.cls === 'local') return e.routine.upcoming ?? null;
  if (e.cls === 'cloud') return nextIgnoringPause(e.cloud.schedule, now);
  return null;
}

/** The kind of an entry, as an icon and the name it is read by (its label and its tooltip). */
function entryKind(e: Entry): { icon: IconName; label: Key } {
  if (e.cls === 'local') {
    if (e.routine.recipe !== undefined) return { icon: 'recipes', label: 'recipes.run.recipe' };
    if (e.routine.kind === 'flow') return { icon: 'list', label: 'routines.cls.flow' };
    return e.routine.kind === 'ai' ? { icon: 'sparkles', label: 'routines.cls.ai' } : { icon: 'terminal', label: 'routines.cls.script' };
  }
  if (e.cls === 'scheduled') return { icon: 'send', label: 'routines.cls.scheduled' };
  if (e.cls === 'cloud') return { icon: 'cloud', label: 'cloud.cls' };
  return { icon: 'clock', label: 'routines.cls.session' };
}

/** When it runs, in words; «en pausa» instead of the hour it would run, which is in its detail. */
function entryWhen(e: Entry): string {
  const tr = t.value;
  if (e.cls === 'local') return e.paused ? tr('routines.groupName.paused') : cronText(e.routine.schedule, tr);
  if (e.cls === 'scheduled') return tr('routines.onceAt', { when: dayTime(lang(), e.scheduled.at) });
  if (e.cls === 'cloud') return e.paused ? tr('routines.groupName.paused') : cloudWhen(e.cloud);
  return cronText(e.cron.schedule, tr);
}

/** The project it belongs to; the cloud ones do not say it. */
function entryProject(e: Entry): string {
  if (e.cls === 'local') return projectName(e.routine.projectPath);
  if (e.cls === 'cloud') return '';
  return e.session ? projectName(e.session.projectPath) : '';
}

const GLYPH: Record<RunView['status'], string> = { ok: '✓', failed: '✕', asked: '!', running: '', skipped: '' };

/** The last runs as small round marks with a sign (shape, not only colour), newest first. */
function Marks({ runs }: { runs: RunView[] }) {
  const tr = t.value;
  // Newest first, like the list of runs below; a skipped row did not run.
  const last = runs.filter((r) => r.status !== 'skipped').sort((a, b) => b.at - a.at).slice(0, 5);
  if (!last.length) return null;
  return (
    <span class="rt-marks" role="img" aria-label={tr('routines.lastRuns', { list: last.map((r) => tr(runStatusKey(r)).toLowerCase()).join(', ') })}>
      {last.map((r) => <span key={r.id} class={`rt-mark run-${r.status}`} title={tr(runStatusKey(r))} aria-hidden="true">{GLYPH[r.status]}</span>)}
    </span>
  );
}

/** A row only chooses: the whole name, then its kind, when it runs, its project and its last runs. */
export function RoutineRow({ e, now, selected, onPick }: { e: Entry; now: number; selected: boolean; onPick: () => void }) {
  // The reason is visible text, also on a phone and with the keyboard: never only in a tooltip.
  const ready = e.cls === 'local' ? routineReadiness(e.routine) : null;
  // Its last run's session says whether it started without the folder's settings (spec 6).
  const lastRun = e.cls === 'local' ? [...e.routine.runs].sort((a, b) => b.at - a.at)[0] : undefined;
  const lastSession = lastRun?.sessionId ? sessions.value.find((s) => s.id === lastRun.sessionId) : undefined;
  const trust = lastSession?.withoutSettings ? t.value('folderTrust.routineMark') : '';
  // Cases waiting for this flow, the same count «Te toca» keeps: the row says it without opening anything.
  const waiting = e.cls === 'local' && e.routine.kind === 'flow' ? flowWaitingGroups.value.find((g) => g.routine === e.routine.id)?.count ?? 0 : 0;
  const kind = entryKind(e);
  const kindName = t.value(kind.label);
  const when = entryWhen(e);
  const project = entryProject(e);
  return (
    <ListRow
      class="rt-item"
      wrapTitle
      selected={selected}
      onClick={onPick}
      title={entryTitle(e)}
      subtitle={(
        <span class="rt-item-lines">
          <span class="rt-item-line">
            <span class="rt-item-kind" role="img" aria-label={kindName} title={kindName}><DesignIcon name={kind.icon} size={12} /></span>
            <span class="rt-item-facts">{project ? `${when} · ${project}` : when}</span>
            {e.cls === 'local' && <Marks runs={e.routine.runs} />}
          </span>
          {(trust || ready || waiting > 0) && (
            <span class="rt-item-notes">
              {trust && <span class="rt-item-note bad-text">{trust}</span>}
              {ready && <span class="rt-item-note bad-text"><TypeLabel tone="red">{t.value('routines.wontStart')}</TypeLabel> {readinessText(ready)}</span>}
              {waiting > 0 && <span class="rt-item-note"><TypeLabel tone="amber">{t.value('flows.cards.rowWaiting', { n: waiting })}</TypeLabel></span>}
            </span>
          )}
        </span>
      )}
    />
  );
}
