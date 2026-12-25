import { useEffect, useRef, useState } from 'preact/hooks';
import { appState, t, go, routeId } from '../store.ts';
import { Button, Page, Sheet } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { catalog } from '../catalog.ts';
import { showToast } from '../toast.ts';
import { TerminalPanel } from '../panels/TerminalPanel.tsx';
import { StartupNotice } from '../components/StartupNotice.tsx';
import { GithubAuthorButton, askGithubAuthor, authorCommand, type Author } from '../components/GithubAuthor.tsx';
import { failingProviders, loginCommand, providerFails, providerReady, usedProviders } from '../startup.ts';
import { warningCount } from '../warnings.ts';
import { allProviders, setProviders, loadModelSettings } from '../models.ts';
import { checkAction, autostartAction, notifyAction, type StatusAction } from '../status-actions.ts';
import type { ProviderHealth, ProviderView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { ASSISTANT_NAMES } from '../../../src/shared/assistants.ts';
import { isOn, withoutTerminal } from '../modules.ts';
import { historyStatus, useHistoryUsage } from '../panels/HistoryPanel.tsx';
import { sizeLabel } from '../panels/FileViews.tsx';
import { ago } from '../format.ts';
import { PythonStatus } from './StatusPython.tsx';
import { groupLines, stateLines, techLine, whereOf, type Line } from '../status-lines.ts';
import { StatusGroup, StatusProjects, StatusRow } from './status-rows.tsx';
import type { AppState, AssistantProgramView, DocsStatusView, OtherInstancesView } from '../../../src/shared/api.ts';

/** Documental's line: what its index takes and when its last pass ended. Null while it is off. */
function useDocsStatus(): DocsStatusView | null {
  const [v, setV] = useState<DocsStatusView | null>(null);
  const on = isOn('documents');
  useEffect(() => {
    if (!on) { setV(null); return; }
    const load = () => void api.documentsStatus().then(setV, () => setV(null));
    load();
    // While Estado is open: a pass that ends shows its time without reloading the page.
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [on]);
  return v;
}

/** Entregables' kept copies (spec 4): what they take. Null while the module is off. */
function useDeliverablesUsage(): { bytes: number; complete: boolean } | null {
  const [v, setV] = useState<{ bytes: number; complete: boolean } | null>(null);
  const on = isOn('deliverables');
  useEffect(() => {
    if (!on) { setV(null); return; }
    void api.deliverablesUsage().then(setV, () => setV(null));
  }, [on]);
  return v;
}

/** Other Battutas running on this computer: looked for when Estado opens. */
function useOtherInstances(): OtherInstancesView | null {
  const [v, setV] = useState<OtherInstancesView | null>(null);
  useEffect(() => { void api.otherInstances().then(setV, () => setV({ state: 'unknown' })); }, []);
  return v;
}

/**
 * Estado's line of other Battutas: none, or each one with since when and, when it is this
 * account's, where it is (the app, a version it downloaded, a copy of the code); another person's only
 * that it runs. Null: not looked for here (the container, several people) or not known yet.
 */
/**
 * Estado's title: ready with no warning; «casi lista» only while no session can start (`blocked`);
 * with warnings that leave it working, it says it works (the line under it counts them).
 */
export function statusTitle(s: AppState, warnings: number): Key {
  if (!warnings) return 'status.ready';
  return s.blocked ? 'status.almostReady' : 'status.working';
}

export function otherInstancesLine(v: OtherInstancesView | null, lang: string, now = Date.now()): { detail: string; tone: 'ok' | 'warn' | 'off'; fix?: string; each?: string[] } | null {
  const tr = t.value;
  if (!v || v.state === 'hidden') return null;
  if (v.state === 'none') return { detail: tr('status.othersNone'), tone: 'ok' };
  if (v.state === 'unknown') return { detail: tr('status.othersUnknown'), tone: 'off' };
  // «, desde el …», with the year when it is not this one's; nothing when the system did not say.
  const since = (at: number | null) => {
    if (at === null) return '';
    const d = Math.min(at, now);
    const year = new Date(d).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' as const } : {};
    return tr('status.othersSince', { when: new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', ...year, hour: '2-digit', minute: '2-digit' }).format(d) });
  };
  const each = v.items.map((i) => (!i.mine ? tr('status.othersOtherAccount', { since: since(i.since) })
    : i.version ? tr('status.othersVersion', { version: i.version, since: since(i.since) })
      : i.folder ? tr('status.othersFolder', { folder: i.folder, since: since(i.since) })
        : tr('status.othersUnknownFolder', { since: since(i.since) })));
  return { detail: each.join(' · '), each, tone: 'warn', fix: tr(v.items.length === 1 ? 'status.othersFixOne' : 'status.othersFix', { n: v.items.length }) };
}

/** Entregables' line: the size of the kept copies, «at least» when the disk was too slow to count it all. */
export function deliverablesStatus(u: { bytes: number; complete: boolean }): { detail: string } {
  return { detail: t.value(u.complete ? 'status.deliverablesDetail' : 'status.deliverablesAtLeast', { size: sizeLabel(u.bytes) }) };
}

export function docsStatus(v: DocsStatusView, lang: 'es' | 'en', now = Date.now()): { detail: string; fix?: string } {
  const tr = t.value;
  if (v.lastPass === null) return { detail: v.running ? tr('status.documentsRunning') : tr('status.documentsNone') };
  const when = v.running ? tr('status.documentsRunning') : ago(lang, v.lastPass, now);
  const detail = tr(v.documents === 1 ? 'status.documentsDetailOne' : 'status.documentsDetail', { size: sizeLabel(v.bytes), n: v.documents, when });
  return { detail, ...(v.skipped ? { fix: tr('status.documentsSkipped', { n: v.skipped }) } : {}) };
}


/** Every configured provider and its status, from the config alone: no probe, no special default. */
/** Each state's word: said in text, never by colour alone. */
const HEALTH_STATE: Record<ProviderHealth['state'], Key> = {
  ok: 'status.provider.ok', reachable: 'status.provider.reachable', 'bad-key': 'status.provider.badKey',
  rejected: 'status.provider.rejected', unreachable: 'status.provider.unreachable', 'no-key': 'status.provider.noKey',
};

/** Why a provider is in that state, from its code and status only: never the provider's own text. */
export function healthReason(p: ProviderView): { key: Key; vars?: Record<string, string> } | null {
  const h = p.health;
  if (!h) return null;
  const status = { status: String(h.status ?? '') };
  if (h.state === 'ok') return { key: 'status.provider.why.ok' };
  if (h.state === 'reachable') return { key: 'status.provider.why.listed' };
  if (h.state === 'no-key') return { key: 'status.provider.why.noKey' };
  if (h.state === 'bad-key') return { key: 'status.provider.why.badKey', vars: status };
  if (h.state === 'rejected') return { key: 'status.provider.why.rejected', vars: status };
  if (h.reason === 'redirect') return { key: 'status.provider.why.redirect', vars: status };
  if (h.reason === 'http') return { key: 'status.provider.why.server', vars: status };
  if (h.reason === 'timeout') return { key: 'status.provider.why.timeout' };
  if (h.reason === 'offline') return { key: 'status.provider.why.offline' };
  if (h.reason === 'refused') return { key: p.preset === 'ollama' ? 'status.provider.why.ollamaOff' : 'status.provider.why.refused' };
  return { key: 'status.provider.why.network' };
}

/**
 * Estado's providers: each one checked when Estado opens (kept five minutes) and with «Comprobar
 * ahora». Free calls only, made by the server: the key never comes to the page.
 */
/**
 * OpenCode's program, while it is on: whether it is downloaded and checked, being
 * downloaded, or why not; «Descargar ahora» instead of waiting for the first session.
 */
const PROGRAM_STATE: Record<Exclude<AssistantProgramView['state'], 'failed'>, Key> = {
  absent: 'status.opencode.absent', downloading: 'status.opencode.downloading', ready: 'status.opencode.ready', unsupported: 'status.opencode.unsupported',
};
const PROGRAM_FAILED: Record<NonNullable<AssistantProgramView['reason']>, Key> = {
  network: 'engine.opencodeDownload.network', damaged: 'engine.opencodeDownload.damaged', disk: 'engine.opencodeDownload.disk', folder: 'engine.opencodeDownload.folder', other: 'engine.opencodeDownload.other',
};

export function OpenCodeStatus() {
  const tr = t.value;
  const [p, setP] = useState<AssistantProgramView | null>(null);
  const on = !!appState.value?.opencode?.on;
  useEffect(() => { if (on) void api.opencodeProgram().then(setP, () => {}); }, [on]);
  // While it downloads, asked again every two seconds.
  useEffect(() => {
    if (p?.state !== 'downloading') return;
    const timer = setInterval(() => { void api.opencodeProgram().then(setP, () => {}); }, 2000);
    return () => clearInterval(timer);
  }, [p?.state]);
  if (!on || !p) return null;
  const state = p.state === 'failed' ? tr('engine.opencodeDownloadFailed', { reason: tr(PROGRAM_FAILED[p.reason ?? 'other']) }) : tr(PROGRAM_STATE[p.state]);
  return (
    <section class="st-section">
      <span class="lbl">{ASSISTANT_NAMES.opencode}</span>
      <div class="panel ds-sheet ds-sheet--flat ds-sheet--unpadded st-list" role="status" aria-live="polite" aria-busy={p.state === 'downloading'}>
        <div class="st-row"><span class="st-grow">{tr('status.opencode.program', { version: p.version })}</span><span class="meta ds-meta ds-num">{state}</span></div>
        {p.caps && <div class="st-row"><span class="st-grow">{tr('status.opencode.sessions')}</span><span class="meta ds-meta ds-num">{tr('status.opencode.counts', { running: p.running ?? 0, total: p.caps.total, mine: p.mine ?? 0, perPerson: p.caps.perPerson })}</span></div>}
        {p.noexec && <div class="st-row"><span class="st-grow">{tr('status.opencode.noexec')}</span></div>}
        {p.openToOthers && <div class="st-row"><span class="st-grow">{tr('status.opencode.openToOthers', { name: p.openToOthers })}</span></div>}
      </div>
      {(p.state === 'absent' || p.state === 'failed') && (
        <div class="actions"><Button size="sm" type="button" onClick={() => void api.downloadOpencode().then(setP, () => {})}>{tr('status.opencode.download')}</Button></div>
      )}
    </section>
  );
}

export function ProvidersStatus() {
  const tr = t.value;
  const [unfolded, setUnfolded] = useState(false);
  const [checking, setChecking] = useState(false);
  const check = (force: boolean) => {
    if (checking) return;
    setChecking(true);
    void api.checkProviders(force).then((r) => { setProviders(r.providers); }, () => {}).finally(() => setChecking(false));
  };
  const list = allProviders.value;
  const any = list.length > 0;
  const used = usedProviders();
  const counted = new Set(failingProviders().map((p) => p.id));
  // One that fails, or with no key yet, stays in sight with its button; all of them fine, folded under their names.
  const asks = list.some((p) => providerFails(p) || (!p.health && !providerReady(p)));
  useEffect(() => { if (any) check(false); }, [any]);
  if (!any) return null;
  return (
    <Sheet class="st-providers" elevated={false} title={tr('settings.providersList')} subtitle={asks ? undefined : list.map((p) => p.name).join(' · ')} fold={asks ? undefined : { open: unfolded, onToggle: () => setUnfolded((o) => !o) }}>
      <span class="meta ds-meta">{tr('status.providersHint')}</span>
      <div class="panel ds-sheet ds-sheet--flat ds-sheet--unpadded st-list" role="status" aria-live="polite" aria-busy={checking}>
        {list.map((p) => {
          const why = healthReason(p);
          // Failing in sight without counting: it says so, or the number and the page would not agree.
          const spared = providerFails(p) && !counted.has(p.id) ? tr(used.has(p.id) ? 'status.provider.notYet' : 'status.provider.notUsed') : null;
          return (
            <div key={p.id} class="st-row">
              <span class="st-grow">{p.name}{why && <span class="meta ds-meta st-fix">{tr(why.key, why.vars)}</span>}{spared && <span class="meta ds-meta st-fix">{spared}</span>}</span>
              <span class="meta ds-meta">{p.health ? tr(HEALTH_STATE[p.health.state]) : tr(providerReady(p) ? 'status.providerReady' : 'status.providerNoKey')}</span>
              {providerFails(p) && <Button variant="primary" size="sm" class="st-act" type="button" ariaLabel={tr('status.provider.openFor', { name: p.name })} onClick={() => go('settings', p.health?.state === 'unreachable' ? 'providersMore' : 'providers')}>{tr('status.provider.open')}</Button>}
            </div>
          );
        })}
      </div>
      <div class="actions">
        <Button size="sm" type="button" ariaBusy={checking} onClick={() => check(true)}>{tr(checking ? 'startup.checking' : 'status.provider.checkNow')}</Button>
        <Button size="sm" type="button" onClick={() => go('settings', 'providers')}>{tr('startup.act.providers')}</Button>
      </div>
    </Sheet>
  );
}

export type General = { /** This person changes the server's own settings (the private networks). */ administers?: boolean; allowPrivateNetworks?: boolean; flowsPrivateNetworks?: boolean; language: 'es' | 'en'; theme: 'system' | 'light' | 'dark'; cloneDir: string; /** The coordinator's cap (spec 6). */ coordinatorCap?: number; dataDir: string; autostart: boolean; /** What «Instalar» types in the terminal; null on a server. */ autostartCommand?: string | null; /** The app run from the disk image or a temporary copy: it cannot start with the session from there. */ autostartBlocked?: 'move-app' | 'open-from-icon' | null };

/** Claude Code turned off: a plain line, and the way to turn it on again here. */
export function ClaudeCodeOffLine() {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const turnOn = async () => {
    setBusy(true);
    try {
      const n = await api.setClaudeCode(true);
      if (appState.value) appState.value = { ...appState.value, claudeCode: n.claudeCode };
    } catch { showToast(tr('files.failed', { detail: '' })); } finally { setBusy(false); }
  };
  const none = appState.value?.blocked === true;
  return (
    <div class="startup-notice status ds-sheet ds-sheet--flat ds-ui" role="status">
      <div class="startup-row">
        <span class={`dot ${none ? 'dot-yours' : 'dot-idle'}`} aria-hidden="true" />
        <span class="startup-text">{tr(none ? 'status.claudeCodeOffNone' : 'status.claudeCodeOff')}</span>
        <span class="startup-actions"><Button size="sm" type="button" disabled={busy} onClick={() => void turnOn()}>{tr('status.claudeCodeTurnOn')}</Button></span>
      </div>
    </div>
  );
}

/** Estado (spec 6): the first start and the usual check, each line with how to fix it. */
export function Status() {
  const s = appState.value;
  const tr = t.value;
  const [g, setG] = useState<General | null>(null);
  /** The notice whose terminal is open below the list, with the command it typed. */
  const [term, setTerm] = useState<{ key: string; command: string } | null>(null);
  const [techOpen, setTechOpen] = useState(false);
  const hist = useHistoryUsage();
  const docs = useDocsStatus();
  const kept = useDeliverablesUsage();
  const others = useOtherInstances();
  const loadGeneral = () => void api.general().then(setG, () => {});
  useEffect(loadGeneral, []);
  // Providers with their status, from the config alone; the connection is tested in Ajustes.
  useEffect(() => { void loadModelSettings().catch(() => {}); }, []);
  // «Iniciar sesión en gh» elsewhere (Añadir › Clonar) comes here as #/status/gh and opens it.
  // The checks may come after the page: the link waits for them, and opens its terminal once (a
  // recheck after closing it does not open it again).
  const handled = useRef<string | null>(null);
  useEffect(() => {
    const r = routeId.value;
    if (!r) { handled.current = null; return; }
    // «Iniciar sesión» of Claude Code's card: its terminal, with the login typed.
    if (r === 'login') {
      if (handled.current === r || !s?.startup) return;
      handled.current = r;
      // Already signed in (a reload, another tab): nothing to type.
      const signedIn = s.startup.auth.known && s.startup.auth.kind !== 'none';
      if (s.startup.terminal && isOn('terminal') && !signedIn) setTerm({ key: 'startup', command: loginCommand(s.startup) });
      return;
    }
    // «Usar mi cuenta de GitHub» of the no-identity notice: the same as its button here.
    if (r === 'github-author') {
      if (handled.current === r) return;
      handled.current = r;
      void askGithubAuthor().then((a) => { if (a) void useAuthor(a); });
      return;
    }
    const c = s?.checks.find((x) => x.id === r);
    if (!c || handled.current === r) return;
    handled.current = r;
    const a = withoutTerminal(checkAction(c, whereOf(s!)));
    if (a?.kind === 'terminal') setTerm({ key: c.id, command: a.command });
  }, [routeId.value, s?.checks]);
  if (!s) return null;
  const acc = catalog.value.account;
  // Claude Code turned off: its rows go (here, the account's); the line above says it is off and turns it on again.
  const claudeOff = s.claudeCode?.on === false;
  // Entering with an API key: each message is billed, and that is said in sight, wherever it is known from.
  const costNote = acc?.apiKeySource ? tr('status.apiKey', { source: acc.apiKeySource })
    : (s.startup?.claudeAuth === 'key' ? s.startup.claudeKey : s.startup?.auth.kind === 'key') ? tr('status.apiKeyPlain') : null;
  const lines: Line[] = [
    ...stateLines(s),
    // Historial: what it takes, the biggest folders, and Ajustes › Historial.
    ...(hist ? [{ key: 'history', name: tr('status.history'), ...historyStatus(hist), tone: 'ok', action: { kind: 'settings', label: 'rail.settings', section: 'history' } } as Line] : []),
    // Documental: the size of its index and the time of its last pass.
    ...(docs ? [{ key: 'documents', name: tr('status.documents'), ...docsStatus(docs, s.lang), tone: 'ok' } as Line] : []),
    // Entregables: what the copies of what the sessions showed take (nothing expires; the user deletes).
    ...(kept ? [{ key: 'deliverables', name: tr('status.deliverables'), ...deliverablesStatus(kept), tone: 'ok' } as Line] : []),
    // Other Battutas on this computer: only said here; closing them is another change.
    ...((o) => (o ? [{ key: 'others', name: tr('status.others'), ...o } as Line] : []))(otherInstancesLine(others, s.lang)),
    ...(claudeOff ? [] : [{
      key: 'account', name: tr('status.account'),
      // How this machine enters: the last session's catalog, or else `auth status` (a company account
      // or a key). Never the name of a plan.
      detail: s.startup?.claudeAuth === 'key'
        ? (s.startup.claudeKey ? tr('status.signedKey') : tr('status.notSigned'))
        : acc
          ? s.startup?.auth.kind === 'cloud' ? tr('status.signedCloud', { provider: acc.apiProvider ?? '—' })
            : s.startup?.auth.kind === 'key' ? tr('status.signedKey')
              : tr('status.signedAccount')
          : s.startup?.auth.kind === 'cloud' ? tr('status.signedCloud', { provider: s.startup.auth.provider ?? '—' })
            : s.startup?.auth.kind === 'key' ? tr('status.signedKey')
              : s.startup?.auth.known && s.startup.auth.kind !== 'none' ? tr('status.signedAccount') : tr('status.notSigned'),
      tone: s.startup?.claudeAuth === 'key'
        ? (s.startup.claudeKey ? 'ok' : 'off')
        : acc || (s.startup?.auth.known && s.startup.auth.kind !== 'none') ? 'ok' : 'off', ...(costNote ? { fix: costNote } : {}),
    } as Line]),
    // The app: no «battuta autostart print» to point at; off its place (the disk image), what to do first.
    ...(g ? [{
      key: 'autostart', name: tr('status.autostart'),
      detail: tr(g.autostart ? 'status.autostartOn' : s.capabilities?.install === 'app' ? 'status.autostartOffApp' : 'status.autostartOff'),
      tone: g.autostart ? 'ok' : 'off', ...(!g.autostart && g.autostartBlocked ? { fix: tr(g.autostartBlocked === 'move-app' ? 'status.autostartMoveApp' : 'status.autostartOpenFromIcon') } : {}),
      action: withoutTerminal(autostartAction(g.autostart, g.autostartCommand ?? null)),
    } as Line] : []),
    { key: 'notify', name: tr('settings.notifications'), detail: tr(s.notifications === 'on' ? 'settings.notifyOn' : s.notifications === 'off' ? 'settings.notifyOff' : 'settings.notifyAsk'), tone: s.notifications === 'on' ? 'ok' : 'off', action: notifyAction(s.notifications) },
    ...(g ? [{ key: 'data', name: tr('status.dataDir'), detail: g.dataDir, tone: 'ok' } as Line] : []),
  ];
  const warnings = warningCount();
  /** After the terminal: the checks and the autostart line are read again. */
  const recheck = () => { void api.recheck().catch(() => {}); loadGeneral(); };
  const closeTerm = () => { setTerm(null); recheck(); };
  /**
   * «Usar mi cuenta de GitHub»: the author's command, typed in Estado's terminal for the person to run
   * (or change first); copied when there is no terminal. Battuta writes nothing itself.
   */
  const useAuthor = async (a: Author) => {
    const command = authorCommand(a);
    if (isOn('terminal')) { setTerm({ key: 'gitAuthor', command }); return; }
    try { await navigator.clipboard.writeText(command); showToast(tr('status.copied')); } catch { showToast(command); }
  };
  const run = async (l: Line, a: StatusAction) => {
    if (a.kind === 'terminal') setTerm({ key: l.key, command: a.command });
    else if (a.kind === 'settings') go('settings', a.section);
    else if (a.kind === 'routines') go('routines');
    else if (a.kind === 'copy') { try { await navigator.clipboard.writeText(a.text); showToast(tr('status.copied')); } catch { showToast(a.text); } }
    else if (a.kind === 'notify') {
      // The same switch as Ajustes › Avisos: the browser asks first, then Battuta turns them on.
      if ('Notification' in window && Notification.permission !== 'granted') await Notification.requestPermission().catch(() => 'denied');
      try { await api.setNotifications('on'); appState.value = { ...s, notifications: 'on' }; } catch { showToast(tr('files.failed', { detail: '' })); }
    }
  };
  const row = (l: Line, marked = false) => (
    <StatusRow key={l.key} line={l} marked={marked} open={term?.key === l.key} onAct={(x, a) => void run(x, a)}>
      {/* No author on this computer: the same command, with the GitHub user and its private address. */}
      {l.key === 'gitAuthor' && (l.action?.kind === 'terminal' || l.action?.kind === 'copy') && <GithubAuthorButton onAuthor={(a) => void useAuthor(a)} />}
    </StatusRow>
  );
  // The technical lines, and the variable or file behind a plain line above (the key store's).
  const techRows: Line[] = [...lines.filter(techLine), ...lines.filter((l) => l.tech && !techLine(l)).map((l): Line => ({ key: `${l.key}-tech`, name: l.name, detail: l.tech!, tone: 'off' }))];
  const groups = groupLines(lines.filter((l) => !techLine(l)));
  // A provider in use that fails goes up with what fails, and counts; one that does not count stays in sight below, and
  // all of them fine are one more thing at the end.
  const providersAt = failingProviders().length ? 'first' : allProviders.value.some(providerFails) ? 'middle' : 'last';
  const providersBlock = <ProvidersStatus key="providers" />;
  return (
    <Page
      class="st-status-page ds-ui"
      width="wide"
      title={tr(statusTitle(s, warnings))}
      subtitle={warnings ? tr(warnings === 1 ? 'status.warningsOne' : 'status.warningsN', { n: warnings }) : tr('status.allGood')}
    >
      {s.claudeCode?.on === false ? <ClaudeCodeOffLine /> : s.startup && (
        <StartupNotice view={s.startup} code={s.startup.code} vars={s.startup.vars} where="status"
          onTerminal={(command) => setTerm({ key: 'startup', command })} />
      )}
      <StatusGroup key="attention" cls="st-attention" title={tr('status.groupAttention')} lines={groups.attention} row={(l) => row(l, true)} />
      {providersAt === 'first' && providersBlock}
      <StatusGroup key="recommended" cls="st-recommended" title={tr('status.groupRecommended')} lines={groups.recommended} row={(l) => row(l, true)} />
      <StatusGroup key="noted" cls="st-noted" title={tr('status.groupNoted')} lines={groups.noted} row={(l) => row(l)} />
      {providersAt === 'middle' && providersBlock}
      <StatusGroup key="optional" cls="st-optional" title={tr('status.groupOptional')} lines={groups.optional} row={(l) => row(l)} />
      {term && (
        <section class="panel ds-sheet ds-sheet--flat st-term" aria-label={tr('status.terminalTitle')}>
          <div class="st-term-head">
            <span class="st-grow"><strong>{tr('status.terminalTitle')}</strong><span class="meta ds-meta st-fix">{tr('status.terminalHint')}</span></span>
            <Button size="sm" type="button" onClick={closeTerm}>{tr('status.terminalClose')}</Button>
          </div>
          <TerminalPanel key={`${term.key}:${term.command}`} kind="home" id="me" place="~" prefill={term.command} onExit={recheck} />
        </section>
      )}
      <StatusGroup key="fine" cls="st-fine" title={tr('status.groupFine', { n: groups.fine.length })} lines={groups.fine} fold row={(l) => row(l)} />
      {providersAt === 'last' && providersBlock}
      <OpenCodeStatus />
      <PythonStatus />
      {/* The versions and the start-up command, folded: Estado answers «does it work?»; these are for whoever helps. */}
      {techRows.length > 0 && (
        <Sheet class="st-tech" elevated={false} title={tr('status.techDetails')} fold={{ open: techOpen, onToggle: () => setTechOpen((o) => !o) }}>
          <div class="st-list">{techRows.map((l) => row(l))}</div>
        </Sheet>
      )}
      <p class="meta ds-meta">{tr(s.capabilities?.install === 'app' ? 'status.onlyRunningApp' : 'status.onlyRunning')}</p>
      <StatusProjects />
      <div class="actions">
        <Button variant="primary" type="button" onClick={() => go('your-turn')}>{tr('status.start')}</Button>
        <Button type="button" onClick={() => go('projects', 'add')}>{tr('status.addFolder')}</Button>
        <Button variant="ghost" type="button" onClick={() => go('settings')}>{tr('rail.settings')}</Button>
      </div>
    </Page>
  );
}
