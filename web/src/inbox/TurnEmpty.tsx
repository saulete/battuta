import type { VNode } from 'preact';
import { Button } from '../design/primitives.tsx';
import { isOn } from '../modules.ts';
import { openNewSession } from '../new-session.ts';
import { tryRecipe } from '../recipes.ts';
import type { Entry } from '../routines.ts';
import { appState, go, t } from '../store.ts';

/** What comes next, by name: the first entry of the agenda still to run and not paused. */
export function nextUp(list: readonly Entry[], now: number): { name: string; at: number } | null {
  const next = list
    .filter((e): e is Entry & { next: number } => e.next !== null && e.next > now && !e.paused)
    .sort((a, b) => a.next - b.next)[0];
  if (!next) return null;
  const name =
    next.cls === 'local'
      ? next.routine.name
      : next.cls === 'cloud'
        ? next.cloud.name
        : next.cls === 'scheduled'
          ? `«${next.scheduled.text}»`
          : next.cron.prompt.length > 48
            ? `${next.cron.prompt.slice(0, 47)}…`
            : next.cron.prompt;
  return { name, at: next.next };
}

/**
 * Te toca with nothing waiting or to see (spec 5.4): a calm line, what is working and what comes
 * next, and where to go from here.
 */
export function TurnEmpty({ working, next, project }: { working: number; next: { name: string; at: number } | null; project?: string }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  if (project) {
    return (
      <div class="bt-turn-empty">
        <p class="bt-turn-empty-title">{tr('yourTurn.emptyProject', { name: project })}</p>
      </div>
    );
  }
  const line = [
    working ? tr(working === 1 ? 'yourTurn.emptyWorkingOne' : 'yourTurn.emptyWorkingN', { n: working }) : '',
    next
      ? tr('yourTurn.emptyNext', { name: next.name, time: new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(next.at) })
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div class="bt-turn-empty">
      <p class="bt-turn-empty-title">{tr('inbox.turnEmpty')}</p>
      {line ? <p class="ds-meta">{line}</p> : null}
      <div class="bt-turn-actions">
        {working > 0 ? (
          <Button variant="secondary" size="sm" onClick={() => go('sessions')}>
            {tr('yourTurn.seeWorking')}
          </Button>
        ) : null}
        {/* What comes next lives in Automatizar › Rutinas, the one list of what is scheduled. */}
        {next && isOn('routines') ? (
          <Button variant="secondary" size="sm" onClick={() => go('routines')}>
            {tr('inbox.openAllRoutines')}
          </Button>
        ) : null}
        {isOn('recipes') ? (
          <Button variant="secondary" size="sm" onClick={tryRecipe}>
            {tr('recipes.tryOne')}
          </Button>
        ) : null}
        <Button variant="primary" size="sm" icon="plus" ai onClick={openNewSession}>
          {tr('rail.newSession')}
        </Button>
      </div>
    </div>
  );
}
