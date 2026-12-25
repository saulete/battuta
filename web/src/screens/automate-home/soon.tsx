import type { VNode } from 'preact';
import type { RunView } from '../../../../src/shared/api.ts';
import { Button, ListRow } from '../../design/primitives.tsx';
import { isOn } from '../../modules.ts';
import { entries, entryProject, entryTitle, errorText, rowTime, routinesView, type Entry } from '../../routines.ts';
import { projectName, projectPathOf, sessions } from '../../sessions.ts';
import { appState, go, routeQuery, t } from '../../store.ts';
import { shownCloud } from '../../usage.ts';
import { HomeGroup } from './group.tsx';

/** How many of each the home shows: a look, not the list. */
const SHOWN = 3;

/** Everything that runs by itself, flows too; only one project's with it in the address, as the lists. */
function scoped(now: number): Entry[] {
  const project = projectPathOf(routeQuery.value.get('project'));
  const all = entries(routinesView.value, sessions.value, now, shownCloud.value.routines);
  return project ? all.filter((e) => entryProject(e) === project) : all;
}

const isFlow = (e: Entry) => e.cls === 'local' && e.routine.kind === 'flow';
const open = (e: Entry) => go(isFlow(e) ? 'flows' : 'routines', e.key, undefined, { project: routeQuery.value.get('project') });
const placeOf = (e: Entry): string => { const p = entryProject(e); return p ? projectName(p) : ''; };

/** The last time a routine of this computer really ran, when that run failed; a paused one is let be. */
function failedRun(e: Entry): RunView | null {
  if (e.cls !== 'local' || e.paused) return null;
  const last = e.routine.runs.filter((r) => r.status !== 'skipped').sort((a, b) => b.at - a.at)[0];
  return last?.status === 'failed' ? last : null;
}

/** The way to the calendar, beside what runs next; not with a project chosen (it is a view of everything). */
function CalendarLink(): VNode | null {
  if (!isOn('calendar') || routeQuery.value.get('project')) return null;
  return <Button variant="link" size="sm" onClick={() => go('routines', 'calendar')}>{t.value('routines.seeCalendar')}</Button>;
}

/** «Lo próximo»: what runs next, the nearest first. */
export function NextRuns(): VNode | null {
  const now = Date.now();
  const next = scoped(now).filter((e) => !e.paused && e.next !== null).sort((a, b) => a.next! - b.next!);
  if (!next.length) return null;
  const lang = appState.value?.lang ?? 'es';
  return (
    <HomeGroup id="ah-next" name="automate.home.next" count={next.length} end={<CalendarLink />}>
      {next.slice(0, SHOWN).map((e) => <ListRow key={e.key} class="ah-row" title={entryTitle(e)} subtitle={placeOf(e)} meta={rowTime(lang, e.next, now)} onClick={() => open(e)} />)}
    </HomeGroup>
  );
}

/** «Falló la última vez»: the ones whose last run failed, the latest first, with why. */
export function FailedRuns(): VNode | null {
  const now = Date.now();
  const failed = scoped(now)
    .flatMap((e) => { const run = failedRun(e); return run ? [{ e, run }] : []; })
    .sort((a, b) => b.run.at - a.run.at);
  if (!failed.length) return null;
  const lang = appState.value?.lang ?? 'es';
  return (
    <HomeGroup id="ah-failed" name="automate.home.failed" count={failed.length}>
      {failed.slice(0, SHOWN).map(({ e, run }) => (
        <ListRow
          key={e.key}
          class="ah-row"
          title={entryTitle(e)}
          subtitle={<span class="bad-text">{run.error ? errorText(run.error) : t.value('routines.run.failed')}</span>}
          meta={rowTime(lang, run.at, now)}
          onClick={() => open(e)}
        />
      ))}
    </HomeGroup>
  );
}
