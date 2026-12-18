import type { VNode } from 'preact';
import { appState, t } from '../store.ts';
import { StatusBadge, Switch } from '../design/primitives.tsx';
import { isOn } from '../modules.ts';

/**
 * Ajustes › Módulos, «Aplicaciones» (docs/spec.md, «Aplicaciones»): each app of this installation
 * with its switch, one that did not load (Estado says why), and each app this data folder had that
 * is not installed now. Whoever administers Battuta installs them; here each person only turns them
 * on or off.
 */
export function ModulesApps({ busy, flip }: { busy: boolean; flip: (id: string, on: boolean) => void }): VNode | null {
  const tr = t.value;
  const s = appState.value;
  const v = s?.apps;
  if (!v || (!v.installed.length && !v.missing.length)) return null;
  const lang = s.lang === 'en' ? 'en' : 'es';
  return (
    <div class="md-cat">
      <div class="md-cat-head">
        <h2 class="h2">{tr('modules.appsTitle')}</h2>
        <span class="meta">{tr('modules.appsHint')}</span>
      </div>
      <div class="panel st-list">
        {v.installed.map((a) => (
          <div key={a.id} class="st-row md-row">
            <span class="st-grow md-text">
              <span id={`md-${a.id}`} class="md-name">{a.names[lang]}</span>
              <span class="meta">{a.descriptions?.[lang]}</span>
              {a.state === 'failed' ? <span class="meta md-needs">{tr('modules.appFailed')}</span> : null}
            </span>
            {a.state === 'failed' ? <StatusBadge tone="amber">{tr('modules.appFailedBadge')}</StatusBadge>
              : <Switch checked={isOn(a.id)} aria-labelledby={`md-${a.id}`} disabled={busy} onChange={() => flip(a.id, !isOn(a.id))} />}
          </div>
        ))}
        {v.missing.map((id) => (
          <div key={id} class="st-row md-row">
            <span class="st-grow md-text">
              <span class="md-name">{id}</span>
              <span class="meta">{tr('modules.appMissing')}</span>
            </span>
            <StatusBadge tone="amber">{tr('modules.appMissingBadge')}</StatusBadge>
          </div>
        ))}
      </div>
    </div>
  );
}
