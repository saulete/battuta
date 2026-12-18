import { t, go } from '../../../store.ts';
import { sessions } from '../../../sessions.ts';
import { readinessFixText, readinessText, routineReadiness } from '../../../routines.ts';
import { reviewFolder } from '../../../folder-trust.ts';
import { Button, PaperSheet } from '../../../design/primitives.tsx';
import type { RoutineView } from '../../../../../src/shared/api.ts';
import { useRoutineSave } from './save.ts';
import { WhatSection } from './what.tsx';
import { WhenSection } from './when.tsx';
import { RunSection } from './run-section.tsx';
import { PendingBanner } from './pending.tsx';
import { FlowSettings } from './flow.tsx';
import './settings.css';

/**
 * The Ajustes tab of a routine: what it does, when and how it runs, read and changed in the same
 * place. A flow's steps are in «Qué hace», so its Ajustes start with when it runs. A field saved by itself says so with «Deshacer»; a change with AI that is half done stays
 * above, and the fields it can change wait, so neither writes over the other.
 */
export function RoutineSettings({ r }: { r: RoutineView }) {
  const tr = t.value;
  const save = useRoutineSave(r);
  const locked = !!r.editing;
  const ready = routineReadiness(r);
  const last = [...r.runs].sort((a, b) => b.at - a.at)[0];
  const lastSession = last?.sessionId ? sessions.value.find((s) => s.id === last.sessionId) : undefined;
  return (
    <PaperSheet class="rt-settings-desk">
      <div class="rt-settings">
        {r.editing && <PendingBanner r={r} />}
        {ready && (
          <p class="rt-settings-note bad-text rt-blocked-detail">
            {readinessText(ready)} <span class="meta">{readinessFixText(ready.reason)}</span>{' '}
            {ready.reason !== 'choose-model' && ready.reason !== 'model-unfit' && <Button variant="link" type="button" onClick={() => go('settings', 'providers')}>{tr('startup.act.providers')}</Button>}
          </p>
        )}
        {lastSession?.withoutSettings && (
          <p class="rt-settings-note meta">
            {tr('folderTrust.routineMark')}{' '}
            <Button variant="link" type="button" onClick={() => void reviewFolder(r.projectPath)}>{tr('folderTrust.routineMarkReview')}</Button>
          </p>
        )}
        {r.kind === 'flow' ? (
          <>
            <WhenSection r={r} save={save} locked={locked} />
            <RunSection r={r} save={save} locked={locked} />
            <FlowSettings r={r} />
          </>
        ) : (
          <>
            <WhatSection r={r} save={save} locked={locked} />
            <WhenSection r={r} save={save} locked={locked} />
            <RunSection r={r} save={save} locked={locked} />
          </>
        )}
      </div>
    </PaperSheet>
  );
}
