import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { go, t } from '../store.ts';
import { api } from '../api.ts';
import { showToast } from '../toast.ts';
import { Button, Sheet, Switch } from '../design/primitives.tsx';
import { Chip } from './connectors-chip.tsx';
import { connectorName, connectorTrouble, connectorsTick, sortConnectors, troubleText } from '../connectors.ts';
import type { ConnectorView, ConnectorsView } from '../../../src/shared/connectors.ts';
import { ProjectAlwaysChip } from './connector-rules.tsx';

interface ProjectConnectors {
  /** The person's connectors as this project has them; null until read. */
  view: ConnectorsView | null;
  failed: boolean;
  set: (v: ConnectorsView) => void;
  retry: () => void;
}

/** The connectors the person has: a project definition has no switch (it runs only after its exact content is approved). */
const own = (view: ConnectorsView): ConnectorView[] => view.connectors.filter((c) => c.source !== 'project');

/** The same list as Ajustes › Conectores, read with the project's path; nothing is asked while `off`. */
function useProjectConnectors(project: string, off = false): ProjectConnectors {
  const [view, setView] = useState<ConnectorsView | null>(null);
  const [failed, setFailed] = useState(false);
  const [again, setAgain] = useState(0);
  const tick = connectorsTick.value;
  useEffect(() => {
    if (off) return;
    let live = true;
    setFailed(false);
    api.connectors.view(project).then(
      (v) => { if (live) setView(v); },
      () => { if (live) { setView(null); setFailed(true); } },
    );
    return () => { live = false; };
  }, [project, tick, again, off]);
  return { view, failed, set: setView, retry: () => setAgain((n) => n + 1) };
}

/**
 * «Conectores» on a project's summary: the switches of the person's connectors here, and the way to
 * all of them. With none yet there is no card, only the way to add the first.
 */
export function ConnectorsSheet({ project, fold }: { project: string; fold: { open: boolean; onToggle: () => void } }): VNode | null {
  const tr = t.value;
  const c = useProjectConnectors(project, !fold.open);
  if (fold.open && !c.failed) {
    if (!c.view) return null;
    if (own(c.view).length === 0) return <Button variant="ghost" size="sm" icon="plus" onClick={() => go('settings', 'connectors')}>{tr('connectors.projectAdd')}</Button>;
  }
  return (
    <Sheet
      title={tr('projects.panels.connectors')}
      fold={fold}
      actions={<Button variant="ghost" size="sm" onClick={() => go('settings', 'connectors')}>{tr('connectors.projectPanelAll')}</Button>}
      elevated={false}
      padded={false}
    >
      {fold.open ? <ConnectorRows project={project} connectors={c} /> : null}
    </Sheet>
  );
}

/** The switches alone, without their card. */
export function ConnectorsProjectPanel({ project }: { project: string }): VNode {
  return <ConnectorRows project={project} connectors={useProjectConnectors(project)} />;
}

/**
 * One row per connector the person has, on or off in this folder. A connector with tools allowed
 * always here says how many: the project's page is where the person is when a session runs them
 * without asking.
 */
function ConnectorRows({ project, connectors: { view, failed, set, retry } }: { project: string; connectors: ProjectConnectors }): VNode {
  const tr = t.value;
  const [busy, setBusy] = useState<string | null>(null);
  if (!view) return (
    <p class="ds-meta bt-project-empty-pad">
      {failed ? <>{tr('connectors.failed')} <Button variant="link" type="button" onClick={retry}>{tr('connectors.retry')}</Button></> : tr('connectors.loading')}
    </p>
  );
  const flip = async (c: ConnectorView) => {
    if (busy) return;
    setBusy(c.name);
    try { set(await api.connectors.project(c.name, project, c.onInProject !== true)); }
    catch { showToast(tr('connectors.failed')); }
    finally { setBusy(null); }
  };
  return (
    <>
      {sortConnectors(own(view), view).map((c) => (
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
