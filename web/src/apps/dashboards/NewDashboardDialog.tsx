import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { api } from '../../api.ts';
import { Button, Dialog, Field, Input, Select } from '../../design/primitives.tsx';
import { projects } from '../../sessions.ts';
import { t } from '../../store.ts';
import { launchFailed, launchSession } from './launch.ts';
import { isOn } from '../../modules.ts';
import { DASHBOARD_SERVICE_MAX, DASHBOARD_WANT_MAX, type DashboardSource } from '../../../../src/shared/api.ts';

/** «Aún no lo sé»: the session asks where the data comes from (or which file, which service). */
const UNKNOWN = '';
/** Where the data comes from, in the person's words: a file of the project, a connected service, a web or API. */
type SourceKind = '' | 'sheet' | 'connector' | 'web';

/**
 * «Nuevo panel» (spec 6): the least to start with — the project (the one on screen, if any), where
 * its data comes from when the person knows it, in plain words (a file of the project, one of their
 * connected services, a web or API), and what they want to see — then a session whose first message
 * Battuta writes, the same for every assistant. How a source is read (a tool, a key, a program) is the
 * session's to find and explain step by step. A folder that needs trust asks first.
 */
export function NewDashboardDialog({ projectPath, onClose }: { projectPath?: string | null; onClose: () => void }): VNode {
  const tr = t.value;
  const choices = projects.value.filter((p) => !p.hidden && p.exists);
  const [project, setProject] = useState(projectPath && choices.some((p) => p.path === projectPath) ? projectPath : choices[0]?.path ?? '');
  const [sheets, setSheets] = useState<string[] | null>(null);
  const [kind, setKind] = useState<SourceKind>(UNKNOWN);
  const [file, setFile] = useState(UNKNOWN);
  const [services, setServices] = useState<{ name: string; label: string }[] | null>(null);
  const [connector, setConnector] = useState(UNKNOWN);
  const [service, setService] = useState('');
  const [want, setWant] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The project's spreadsheets, each time the project changes; none found is no failure.
  useEffect(() => {
    setSheets(null);
    setFile(UNKNOWN);
    if (!project) return;
    let live = true;
    void api.dashboardSheets(project).then((r) => { if (live) setSheets(r.sheets); }, () => { if (live) setSheets([]); });
    return () => { live = false; };
  }, [project]);

  // The connectors on in the project, by the name the person gave them, once a connected service is the source.
  useEffect(() => {
    setServices(null);
    setConnector(UNKNOWN);
    if (!project || kind !== 'connector') return;
    let live = true;
    void api.connectors.view(project).then(
      (v) => { if (live) setServices(v.connectors.filter((c) => c.onInProject === true).map((c) => ({ name: c.name, label: c.label ?? c.name }))); },
      () => { if (live) setServices([]); },
    );
    return () => { live = false; };
  }, [project, kind]);

  const source = (): DashboardSource | null => {
    if (kind === 'sheet') return { kind, ...(file ? { file } : {}) };
    if (kind === 'connector') {
      const c = services?.find((x) => x.name === connector);
      return { kind, ...(c ? { connector: c.name, ...(c.label !== c.name ? { name: c.label.slice(0, DASHBOARD_SERVICE_MAX) } : {}) } : {}) };
    }
    if (kind === 'web') return { kind, ...(service.trim() ? { service: service.trim() } : {}) };
    return null;
  };

  const start = async () => {
    if (!project || busy) return;
    setBusy(true);
    setError(null);
    try {
      const from = source();
      const opened = await launchSession((folderTrust) => api.newDashboard({
        project,
        ...(from ? { source: from } : {}),
        ...(want.trim() ? { want: want.trim() } : {}),
        ...(folderTrust ? { folderTrust } : {}),
      }));
      if (opened) onClose();
    } catch (e) {
      setError(launchFailed(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      class="bt-dash-new"
      title={tr('dashboards.new.dialogTitle')}
      describedBy="bt-dash-new-intro"
      onClose={onClose}
      actions={<>
        <Button type="button" onClick={onClose}>{tr('dashboards.new.cancel')}</Button>
        <Button variant="primary" type="button" ai disabled={!project || busy} onClick={() => void start()}>{tr('dashboards.new.start')}</Button>
      </>}
    >
      <p id="bt-dash-new-intro" class="ds-meta">{tr('dashboards.new.dialogIntro')}</p>
      <Field label={tr('dashboards.new.project')}>
        <Select value={project} onChange={(e) => setProject((e.target as HTMLSelectElement).value)}>
          {choices.map((p) => <option key={p.id} value={p.path}>{p.name}</option>)}
        </Select>
      </Field>
      <Field label={tr('dashboards.new.source')}>
        <Select value={kind} onChange={(e) => setKind((e.target as HTMLSelectElement).value as SourceKind)}>
          <option value={UNKNOWN}>{tr('dashboards.new.sourceUnknown')}</option>
          <option value="sheet">{tr('dashboards.new.sourceSheet')}</option>
          {isOn('connectors') ? <option value="connector">{tr('dashboards.new.sourceConnector')}</option> : null}
          <option value="web">{tr('dashboards.new.sourceWeb')}</option>
        </Select>
      </Field>
      {kind === 'sheet' ? (
        <Field
          label={tr('dashboards.new.sheet')}
          hint={sheets === null ? tr('dashboards.new.sheetLoading') : sheets.length === 0 ? tr('dashboards.new.sheetNone') : undefined}
        >
          <Select value={file} disabled={!sheets?.length} onChange={(e) => setFile((e.target as HTMLSelectElement).value)}>
            <option value={UNKNOWN}>{tr('dashboards.new.sheetAny')}</option>
            {(sheets ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
        </Field>
      ) : null}
      {kind === 'connector' ? (
        <Field
          label={tr('dashboards.new.connector')}
          hint={services === null ? tr('dashboards.new.connectorLoading') : services.length === 0 ? tr('dashboards.new.connectorNone') : undefined}
        >
          <Select value={connector} disabled={!services?.length} onChange={(e) => setConnector((e.target as HTMLSelectElement).value)}>
            <option value={UNKNOWN}>{tr('dashboards.new.connectorAny')}</option>
            {(services ?? []).map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}
          </Select>
        </Field>
      ) : null}
      {kind === 'web' ? (
        <Field label={tr('dashboards.new.service')} hint={tr('dashboards.new.serviceHint')}>
          <Input
            name="service"
            value={service}
            maxLength={DASHBOARD_SERVICE_MAX}
            placeholder={tr('dashboards.new.servicePlaceholder')}
            onInput={(e) => setService((e.target as HTMLInputElement).value)}
          />
        </Field>
      ) : null}
      <Field label={tr('dashboards.new.want')}>
        <Input
          value={want}
          maxLength={DASHBOARD_WANT_MAX}
          placeholder={tr('dashboards.new.wantPlaceholder')}
          onInput={(e) => setWant((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void start(); } }}
        />
      </Field>
      {error ? <p class="error" role="alert">{error}</p> : null}
    </Dialog>
  );
}
