import { useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { rowTime } from '../routines.ts';
import { rowName } from '../deliverables.ts';
import { DesignIcon } from '../design/Icon.tsx';
import type { DeliverableRow } from '../../../src/shared/api.ts';

const lang = () => appState.value?.lang ?? 'es';

/**
 * A document's versions, folded under it in the reader: the latest first and named so, each a
 * button that opens its own copy, the one on screen marked (`currentId`); one without a copy of its
 * own cannot be opened. `open` and `onToggle`: unfolded from outside too («Versiones (N)»).
 */
export function DeliverableVersions({ row, name, now, currentId, open, onToggle, onPick }: {
  row: DeliverableRow; name: string; now: number; currentId?: string;
  open?: boolean; onToggle?: (open: boolean) => void; onPick: (v: DeliverableRow) => void;
}) {
  const tr = t.value;
  const [mine, setMine] = useState(false);
  const shown = open ?? mine;
  const toggle = () => { if (onToggle) onToggle(!shown); else setMine(!shown); };
  const every = [row, ...(row.versions ?? [])];
  const id = `dl-versions-${row.id}`;
  return (
    <div class="dl-versions">
      <Button variant="link" class="dl-versions-toggle" type="button" ariaExpanded={shown} ariaControls={id} onClick={toggle}>
        <DesignIcon name={shown ? 'chevron-down' : 'chevron-right'} size={13} />
        {tr('deliverables.versionsAll', { n: every.length })}
      </Button>
      <ul id={id} class="dl-versions-list" hidden={!shown} aria-label={tr('deliverables.versionsAllLabel', { name })}>
        {every.map((v, n) => {
          // Only its own copy: an earlier showing never opens what the file is today.
          const own = v.open?.kind === 'deliverable';
          return (
            <li key={v.id} class="dl-version">
              <button type="button" class="dl-version-open" disabled={!own} aria-current={v.id === currentId ? 'true' : undefined}
                onClick={() => onPick(v)}>
                <span class="mono rt-card-time">{rowTime(lang(), v.at, now)}</span>
                {n === 0 && <span class="cat dl-latest">{tr('deliverables.versionLatest')}</span>}
                {/* Another path of its family by name (step 5): its name. */}
                {v.path !== row.path && <span class="dl-version-caption">{rowName(v)}</span>}
                {v.auto && <span class="cat dl-auto">{tr('deliverables.versionAuto')}</span>}
                {!own && <span class="cat dl-notkept">{tr('deliverables.versionNoCopy')}</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
