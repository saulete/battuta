import { useEffect, useRef, useState } from 'preact/hooks';
import { t, go, routeQuery } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { Button, Checkbox, SegmentedControl } from '../design/primitives.tsx';
import { Chip } from './connectors-chip.tsx';
import { CatalogGrid } from './connector-catalog-grid.tsx';
import type { Act, ActTask } from './connector-actions.ts';
import { technicalOn } from '../modules.ts';
import { commandLine, connectorError, connectorName, connectorTrouble, connectorWhat, connectorsTick, enclosureWhy, hasFieldErrors, sortConnectors, troubleAction, troubleText } from '../connectors.ts';
import type {
  ConnectorImportCandidate as ImportCandidate, ConnectorImportPreview as ImportPreview, ConnectorImportSource as ImportSource,
  ConnectorView, ConnectorsView,
} from '../../../src/shared/connectors.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { Detail } from './connector-detail.tsx';
import { AddPane } from './connector-add.tsx';

/**
 * Ajustes › Conectores: the person's list, what each one needs, and its detail (one connector's mode,
 * tools and «Permitir siempre» rules, account and keys, «Encerrada», where it is on, «Quitar
 * conector»). «Añadir conector» offers the catalogue and, where the technical screen, a local command
 * or an address; «Traer de otros asistentes» copies only the chosen definitions and never writes the
 * other assistant's file. No value is ever shown.
 *
 * The simple screen (no development tools: Terminal and Control de versiones off) keeps commands,
 * addresses and key fields out of sight: the catalogue, the account and the permissions, with plain
 * names. The project's switch is where the work happens, on the project's page
 * (ConnectorsProjectPanel, connector-project-panel.tsx).
 */

interface SignIn { (): Promise<void> }
type RowRun = () => unknown;
interface RowAction { key: string; label: string; run: RowRun }

const isConnectorsView = (v: unknown): v is ConnectorsView =>
  !!v && typeof v === 'object' && Array.isArray((v as { connectors?: unknown }).connectors);
const isWrappedView = (v: unknown): v is { view: ConnectorsView; error?: string } =>
  !!v && typeof v === 'object' && 'view' in v && isConnectorsView((v as { view?: unknown }).view);

/**
 * The simple screen, for the person without development tools: no commands, addresses or key fields
 * in sight. It follows the modules of the technical category (Terminal, Control de versiones,
 * Worktrees), never the starting point's name: with any of them on, the technical details show.
 */
const simpleScreen = (): boolean => !technicalOn();

function problemText(problem: NonNullable<ImportCandidate['problem']>): string {
  const tr = t.value;
  const keys: Record<NonNullable<ImportCandidate['problem']>, Key> = {
    'key-argument': 'connectors.why.keyArgument',
    'key-url': 'connectors.why.keyUrl',
    'unsafe-url': 'connectors.why.badUrl',
    'no-command': 'connectors.why.badCommand',
    both: 'connectors.problem.both',
    disabled: 'connectors.problem.disabled',
    'env-reference': 'connectors.problem.env-reference',
  };
  return tr(keys[problem]);
}

export function ConnectorsSection() {
  const tr = t.value;
  const [view, setView] = useState<ConnectorsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pane, setPane] = useState<'add' | 'import' | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const busyRef = useRef(false);
  const failedRef = useRef<{ key: string; fn: ActTask; done?: Key } | null>(null);
  const tick = connectorsTick.value;
  const name = routeQuery.value.get('name') ?? '';
  const plain = simpleScreen();

  useEffect(() => {
    let live = true;
    api.connectors.view().then(
      (v) => { if (live) { setView(v); setError(null); } },
      (e) => { if (live) setError(connectorError(e)); },
    );
    return () => { live = false; };
  }, [tick]);

  const load = async (): Promise<void> => {
    try { setView(await api.connectors.view()); setError(null); }
    catch (e) { setError(connectorError(e)); }
  };

  const act: Act = async (key, fn, done) => {
    if (busyRef.current) return { ok: false };
    busyRef.current = true;
    setBusy(key);
    setError(null);
    failedRef.current = null;
    try {
      const result = await fn();
      // A connector that did not answer carries its problem in the view, with its way out: it is said
      // there, in the list and the detail, not in a banner over everything.
      let troubled = false;
      if (isConnectorsView(result)) setView(result);
      else if (isWrappedView(result)) { setView(result.view); troubled = !!result.error; }
      else await load();
      if (done && !troubled) showToast(tr(done));
      return { ok: true, result };
    } catch (e) {
      setError(hasFieldErrors(e) ? null : connectorError(e));
      failedRef.current = { key, fn, ...(done ? { done } : {}) };
      return { ok: false, error: e };
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };
  // «Reintentar» does again what failed (the action, or reading the list), never just hides the message.
  const retry = (): void => {
    const failed = failedRef.current;
    if (failed) void act(failed.key, failed.fn, failed.done);
    else void load();
  };

  const selected = view && name ? view.connectors.find((c) => c.name === name) ?? null : null;
  const open = (c: ConnectorView) => { setLink(null); setError(null); go('settings', 'connectors', undefined, { name: c.name }, { replace: true }); };
  const back = () => { setLink(null); setError(null); go('settings', 'connectors', undefined, {}, { replace: true }); };
  const signIn = async (c: ConnectorView): Promise<void> => {
    const r = await act('signin', () => api.connectors.signIn(c.name));
    const url = (r.result as { url?: string } | undefined)?.url;
    if (!url) return;
    setLink(url);
    globalThis.open?.(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <>
      {!pane && !selected && (
        <div class="cn-head">
          <p class="meta cn-intro">{tr('connectors.intro')}</p>
          <div class="cn-actions">
            {!plain && <Button size="sm" onClick={() => setPane('import')} disabled={busy !== null}>{tr('connectors.bring')}</Button>}
            {!plain && <Button size="sm" onClick={() => setPane('add')} disabled={busy !== null}>{tr('connectors.addOther')}</Button>}
          </div>
        </div>
      )}

      {error && (
        <div class="cn-error" role="alert">
          <span>{error}</span>
          <Button size="sm" disabled={busy !== null} onClick={retry}>{tr('connectors.retry')}</Button>
        </div>
      )}

      {pane === 'add' && !plain ? (
        <AddPane busy={busy} act={act} onClose={() => setPane(null)} />
      ) : pane === 'import' ? (
        <ImportPane busy={busy} setBusy={setBusy} setView={setView} setError={setError} onClose={() => setPane(null)} />
      ) : !view ? (
        <p class="meta" aria-busy="true">{tr('connectors.loading')}</p>
      ) : selected ? (
        <Detail key={selected.name} c={selected} view={view} plain={plain} busy={busy} act={act} onBack={back} link={link} onSignIn={() => signIn(selected)} />
      ) : (
        <>
          {view.local && <p class="meta cn-note">{tr('connectors.why.localUnavailable')}</p>}
          {view.connectors.length > 0 && (
            <div class="cn-list">
              {sortConnectors(view.connectors, view).map((c) => (
                <ConnectorRow key={c.name} c={c} view={view} plain={plain} onOpen={() => open(c)} onSignIn={() => signIn(c)} busy={busy} act={act} />
              ))}
            </div>
          )}
          {view.ignored && view.ignored.length > 0 && (
            <p class="meta cn-note">{tr('connectors.importSkipped', { list: view.ignored.map((x) => `${x.name}: ${x.reason}`).join('; ') })}</p>
          )}
          {view.catalog.length > 0 && (
            <CatalogGrid view={view} busy={busy} act={act} onGeneral={setError} first={view.connectors.length === 0} onOpen={(n) => { setLink(null); setError(null); go('settings', 'connectors', undefined, { name: n }, { replace: true }); }} />
          )}
        </>
      )}
    </>
  );
}

function ConnectorRow({ c, view, plain, onOpen, onSignIn, busy, act }: { c: ConnectorView; view: ConnectorsView; plain: boolean; onOpen: () => void; onSignIn: SignIn; busy: string | null; act: Act }) {
  const tr = t.value;
  const title = connectorName(c, view);
  const what = connectorWhat(c, view);
  const trouble = connectorTrouble(c);
  const way = trouble ? troubleAction(trouble, !plain) : null;
  // The system not covering «Encerrada» wins over a definition saved when it did: the screen says
  // «Sin encerrar» and why, never a green «Encerrada» over a switch that cannot be turned on.
  const enclosed = c.enclosed && view.enclosure.available;
  const noEnclosure = c.kind === 'local' && c.source !== 'project' && !enclosed && !view.enclosure.available;
  const update = () => askConfirm({
    title: tr('connectors.updateTitle', { name: title, version: c.update?.version ?? '' }),
    body: tr('connectors.updateBody'),
    action: tr('connectors.updateAction'),
    onYes: () => void act('update', () => api.connectors.update(c.name), 'connectors.updated'),
  });
  // One way out per row: sign in, the new version, or what its problem asks for (the detail has the rest).
  const opens: Record<'sign-in' | 'key' | 'edit' | 'update', Key> = {
    'sign-in': 'connectors.signIn', key: 'connectors.putKey', update: 'connectors.update',
    edit: c.kind === 'local' ? 'connectors.checkCommand' : 'connectors.checkAddress',
  };
  let action: RowAction | null = null;
  if (c.needsSignIn && c.canSignIn !== false) action = { key: 'signin', label: tr('connectors.signIn'), run: async () => { onOpen(); await onSignIn(); } };
  else if (c.update) action = { key: 'update', label: tr('connectors.update'), run: update };
  else if (way === 'retry') action = { key: 'probe', label: tr('connectors.retry'), run: async () => { await act('probe', () => api.connectors.probe(c.name), 'connectors.probeOk'); } };
  else if (way) action = { key: 'open', label: tr(opens[way]), run: onOpen };
  return (
    <div class={`cn-row${c.needsSignIn || c.update || trouble ? ' needs' : ''}`}>
      <span class="cn-logo" aria-hidden="true">{title.trim().slice(0, 1).toUpperCase() || '·'}</span>
      <button type="button" class="cn-row-open" onClick={onOpen}>
        <span class="cn-name">{title}</span>
        <span class="cn-desc">{what}</span>
        <span class="cn-tags">
          {c.needsSignIn && <Chip tone="attn">{tr('connectors.needsSignIn')}</Chip>}
          {trouble && <Chip tone={trouble === 'needs-sign-in' || trouble === 'needs-key' ? 'attn' : 'bad'}>{troubleText(trouble).title}</Chip>}
          {c.update && <Chip tone="accent">{tr('connectors.updateChip', { version: c.update.version })}</Chip>}
          {c.kind === 'local' && c.source !== 'project' && (enclosed ? <Chip tone="ok">{tr('connectors.enclosed')}</Chip> : <Chip>{tr('connectors.notEnclosed')}</Chip>)}
          {noEnclosure && <span class="cn-reason">{enclosureWhy(view)}</span>}
          {c.version && <Chip>{tr('connectors.version')} {c.version}</Chip>}
          {c.source === 'project' && <Chip>{tr('connectors.sourceProject')}</Chip>}
          {c.tools.length > 0 && <Chip>{tr('connectors.toolsN', { n: c.tools.length })}</Chip>}
        </span>
      </button>
      <div class="cn-row-side">
        {action && (
          <Button size="sm" disabled={busy !== null} ariaLabel={`${action.label}: ${title}`} onClick={() => void action.run()}>
            {busy === 'probe' && action.key === 'probe' ? tr('connectors.probing') : action.label}
          </Button>
        )}
      </div>
    </div>
  );
}

function ImportPane({ busy, setBusy, setView, setError, onClose }: {
  busy: string | null;
  setBusy: (v: string | null) => void;
  setView: (v: ConnectorsView) => void;
  setError: (v: string | null) => void;
  onClose: () => void;
}) {
  const tr = t.value;
  const [source, setSource] = useState<ImportSource>('claude-code');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [skipped, setSkipped] = useState<{ name: string; reason: string }[]>([]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setPreview(null);
    setSkipped([]);
    api.connectors.importPreview(source).then(
      (p) => {
        if (!live) return;
        setPreview(p);
        setChosen(new Set(p.connectors.filter((c) => !c.problem).map((c) => c.name)));
        setLoading(false);
      },
      (e) => { if (live) { setError(connectorError(e)); setLoading(false); } },
    );
    return () => { live = false; };
  }, [source]);

  const toggle = (name: string) => {
    const next = new Set(chosen);
    if (next.has(name)) next.delete(name); else next.add(name);
    setChosen(next);
  };
  const bring = async () => {
    if (!preview || !chosen.size) return;
    setBusy('import');
    setError(null);
    setSkipped([]);
    try {
      const r = await api.connectors.import(source, preview.connectors.filter((c) => chosen.has(c.name)).map((c) => ({ name: c.name, fingerprint: c.fingerprint })));
      setView(r.view);
      showToast(tr('connectors.importDone', { n: r.imported }));
      if (r.skipped.length) setSkipped(r.skipped);
      else onClose();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? tr('connectors.importChanged') : connectorError(e));
    } finally { setBusy(null); }
  };

  return (
    <section class="cn-pane" aria-labelledby="cn-import-title">
      <div class="cn-pane-head">
        <h2 id="cn-import-title" class="cn-subtitle">{tr('connectors.importTitle')}</h2>
        <Button variant="ghost" size="sm" onClick={onClose}>{tr('connectors.importClose')}</Button>
      </div>
      <p class="meta">{tr('connectors.importIntro')}</p>
      <SegmentedControl
        label={tr('connectors.importTitle')}
        size="sm"
        value={source}
        options={[
          { value: 'claude-code', label: tr('connectors.importClaude') },
          { value: 'opencode', label: tr('connectors.importOpencode') },
        ]}
        onChange={setSource}
      />
      {loading ? <p class="meta" aria-busy="true">{tr('connectors.loading')}</p> : preview ? (
        <>
          {preview.file ? <p class="meta cn-note">{tr('connectors.importFile', { file: preview.file })}</p> : <p class="meta">{tr('connectors.importNoFile')}</p>}
          {preview.connectors.length === 0 && preview.file ? <p class="meta">{tr('connectors.importNothing')}</p> : (
            <ul class="cn-import-list">
              {preview.connectors.map((c) => (
                <li key={c.name} class={`cn-import${c.problem ? ' blocked' : ''}`}>
                  <label class="cn-import-main">
                    <Checkbox checked={!c.problem && chosen.has(c.name)} disabled={!!c.problem || busy !== null} onChange={() => toggle(c.name)} aria-label={c.name} />
                    <span>
                      <strong>{c.name}</strong>
                      <span class="cn-import-meta">
                        {c.kind === 'local' ? (c.command ? commandLine(c.command) : tr('connectors.whatLocal')) : c.url ?? tr('connectors.whatRemote')}
                      </span>
                      <span class="cn-import-meta">
                        {c.scope === 'global' ? tr('connectors.importScopeGlobal') : tr('connectors.importScopeProject', { project: c.scope.project })}
                        {c.env.length + c.headers.length > 0 ? ` · ${tr('connectors.importValues', { list: [...c.env, ...c.headers].join(', ') })}` : ''}
                      </span>
                      {c.problem && <span class="cn-import-bad">{tr('connectors.importProblem', { why: problemText(c.problem) })}</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {preview.ignored.length > 0 && (
            <p class="meta cn-note">{tr('connectors.importSkipped', { list: preview.ignored.map((x) => `${x.name}: ${x.reason}`).join('; ') })}</p>
          )}
          {skipped.length > 0 && (
            <p class="meta cn-note" role="status">{tr('connectors.importSkipped', { list: skipped.map((x) => `${x.name}: ${x.reason}`).join('; ') })}</p>
          )}
          <Button variant="primary" size="sm" disabled={busy !== null || chosen.size === 0} onClick={() => void bring()}>{tr('connectors.importPick')}</Button>
        </>
      ) : <p class="meta">{tr('connectors.importNoFile')}</p>}
    </section>
  );
}

/** The project's switches, on the project's page (its own file: this one stays within its size). */
export { ConnectorsProjectPanel } from './connector-project-panel.tsx';
