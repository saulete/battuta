import { useEffect, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { api } from '../api.ts';
import { showToast } from '../toast.ts';
import { Button, Switch } from '../design/primitives.tsx';
import { Chip } from './connectors-chip.tsx';
import { connectorName, connectorTrouble, connectorsTick, sortConnectors, troubleText } from '../connectors.ts';
import type { ConnectorView, ConnectorsView } from '../../../src/shared/connectors.ts';
import { ProjectAlwaysChip } from './connector-rules.tsx';

/**
 * The project's own switches: one row per connector the person has, on or off in this folder. It is
 * the same list as Ajustes › Conectores, read with the project's path; a project definition has no
 * switch (it runs only after its exact content is approved). A connector with tools allowed always
 * here says how many: the project's page is where the person is when a session runs them without
 * asking.
 */
export function ConnectorsProjectPanel({ project }: { project: string }) {
  const tr = t.value;
  const [view, setView] = useState<ConnectorsView | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const tick = connectorsTick.value;

  useEffect(() => {
    let live = true;
    setFailed(false);
    api.connectors.view(project).then(
      (v) => { if (live) setView(v); },
      () => { if (live) { setView(null); setFailed(true); } },
    );
    return () => { live = false; };
  }, [project, tick]);

  if (!view) return (
    <p class="ds-meta bt-project-empty-pad">
      {failed ? <>{tr('connectors.failed')} <Button variant="link" type="button" onClick={() => { setFailed(false); api.connectors.view(project).then(setView, () => setFailed(true)); }}>{tr('connectors.retry')}</Button></> : tr('connectors.loading')}
    </p>
  );
  const list = view.connectors.filter((c) => c.source !== 'project');
  if (list.length === 0) return <p class="ds-meta bt-project-empty-pad">{tr('connectors.projectPanelEmpty')}</p>;
  const flip = async (c: ConnectorView) => {
    if (busy) return;
    setBusy(c.name);
    try { setView(await api.connectors.project(c.name, project, c.onInProject !== true)); }
    catch { showToast(tr('connectors.failed')); }
    finally { setBusy(null); }
  };
  return (
    <>
      {sortConnectors(list, view).map((c) => (
        <div class="cn-project-row" key={c.name}>
          <span class="cn-project-name">{connectorName(c, view)}</span>
          <span class="cn-project-flags">{c.needsSignIn && <Chip tone="attn">{tr('connectors.needsSignIn')}</Chip>}
            {(() => { const trouble = connectorTrouble(c); return trouble ? <Chip tone={trouble === 'needs-key' || trouble === 'needs-sign-in' ? 'attn' : 'bad'}>{troubleText(trouble).title}</Chip> : null; })()}
            {c.update && <Chip tone="accent">{tr('connectors.updateChip', { version: c.update.version })}</Chip>}
            <ProjectAlwaysChip tools={c.tools} project={project} />
            <Switch
              checked={c.onInProject === true}
              aria-label={tr('connectors.switchProject', { name: connectorName(c, view) })}
              disabled={busy !== null}
              onChange={() => void flip(c)}
            /></span>
        </div>
      ))}
    </>
  );
}
