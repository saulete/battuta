import { useEffect, useRef, useState } from 'preact/hooks';
import { appState, t, go, routeId } from '../store.ts';
import { Button, Checkbox, Page, Sheet } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { catalog } from '../catalog.ts';
import { projects } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { TerminalPanel } from '../panels/TerminalPanel.tsx';
import { StartupNotice } from '../components/StartupNotice.tsx';
import { GithubAuthorButton, askGithubAuthor, authorCommand, type Author } from '../components/GithubAuthor.tsx';
import { loginCommand, providerReady } from '../startup.ts';
import { warningCount } from '../warnings.ts';
import { allProviders, setProviders, loadModelSettings } from '../models.ts';
import { otherInstallsLine } from '../../../src/shared/claude-installs.ts';
import { checkAction, autostartAction, notifyAction, isRequired, type StatusAction } from '../status-actions.ts';
import { GIT_MAC_TOOLS, type CheckView, type ProviderHealth, type ProviderView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { ASSISTANT_NAMES } from '../../../src/shared/assistants.ts';
import { isOn, visibleChecks, withoutTerminal } from '../modules.ts';
import { routinesView, routineReadiness, readinessGroupText, readinessFixText, type RoutineReadinessReason } from '../routines.ts';
import { historyStatus, useHistoryUsage } from '../panels/HistoryPanel.tsx';
import { sizeLabel } from '../panels/FileViews.tsx';
import { ago } from '../format.ts';
import { PythonStatus } from './StatusPython.tsx';
import { appsLines } from './status-apps.ts';
import type { AppState, AssistantProgramView, DocsStatusView, OtherInstancesView, RoutineView, SaveFailure } from '../../../src/shared/api.ts';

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
/** Estado's line while sessions.json cannot be written: since when, and what to do by its reason. */
/** The data folder's lock was taken from another machine: from which one and when, and what to do. */
export function lockTakenLine(l: NonNullable<AppState['lockTakenFrom']>, lang: string): { detail: string; fix: string } {
  const tr = t.value;
  const when = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(l.at);
  return { detail: tr('status.lockOtherHost', { host: l.host, when }), fix: tr('status.lockOtherHostFix') };
}

/**
 * The worktree cleanup in a test mode nobody chose (an installation from before): offered the
 * real mode, with Ajustes › Limpieza; null when there is nothing to offer.
 */
export function cleanupOfferLine(offer: boolean | undefined): Line | null {
  if (!offer) return null;
  const tr = t.value;
  return { key: 'cleanup', name: tr('status.cleanupOffer'), detail: tr('status.cleanupOfferTest'), tone: 'off', fix: tr('status.cleanupOfferFix'), action: { kind: 'settings', label: 'rail.settings', section: 'cleanup' } };
}

export function sessionsNotSavedLine(f: SaveFailure, lang: string): { detail: string; fix: string } {
  const tr = t.value;
  const reason = f.code === 'ENOSPC' ? 'status.sessionsNotSavedFull' : ['EACCES', 'EPERM', 'EROFS'].includes(f.code) ? 'status.sessionsNotSavedDenied' : 'status.sessionsNotSavedOther';
  return {
    detail: tr('status.sessionsNotSaved', { when: new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(f.at) }),
    fix: tr(reason),
  };
}

/** Estado's line for the records kept aside in sessions.json and routines.json: how many of each. */
export function dataAsideLine(a: NonNullable<AppState['dataAside']>): { detail: string; fix: string } {
  const tr = t.value;
  const parts = [a.sessions ? tr('status.dataAsideSessions', { n: a.sessions }) : '', a.routines ? tr('status.dataAsideRoutines', { n: a.routines }) : ''];
  return { detail: parts.filter(Boolean).join(' · '), fix: tr('status.dataAsideFix') };
}

const REASON_ORDER: RoutineReadinessReason[] = ['assistant-off', 'assistant-not-ready', 'no-model', 'choose-model', 'model-unfit'];

/**
 * Estado's lines for the routines that will not start: one per reason, with how many and their
 * names (the first five, then «y N más»). They are information, not a warning of Estado.
 */
export function blockedRoutinesLines(list: RoutineView[]): Line[] {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const groups = new Map<RoutineReadinessReason, RoutineView[]>();
  for (const r of list) {
    const ready = routineReadiness(r);
    if (!ready) continue;
    const group = groups.get(ready.reason);
    if (group) group.push(r); else groups.set(ready.reason, [r]);
  }
  return REASON_ORDER.filter((reason) => groups.has(reason)).map((reason) => {
    const routines = groups.get(reason)!;
    const shown = routines.slice(0, 5).map((r) => `«${r.name}»`);
    const names = routines.length > 5 ? `${shown.join(', ')} ${tr('status.routinesMore', { n: routines.length - 5 })}` : new Intl.ListFormat(lang, { type: 'conjunction' }).format(shown);
    const settings = reason === 'assistant-off' || reason === 'assistant-not-ready' || reason === 'no-model';
    return {
      key: `routines-${reason}`,
      name: readinessGroupText(reason),
      detail: tr(routines.length === 1 ? 'status.routinesOne' : 'status.routinesMany', { n: routines.length, names }),
      fix: readinessFixText(reason),
      tone: 'warn' as const,
      action: settings ? { kind: 'settings' as const, label: 'startup.act.providers' as const, section: 'providers' } : { kind: 'routines' as const, label: 'status.actRoutines' as const },
    };
  });
}

/**
 * Estado's title: ready with no warning; «casi lista» only while no session can start (`blocked`);
 * with warnings that leave it working, it says it works (the line under it counts them).
 */
export function statusTitle(s: AppState, warnings: number): Key {
  if (!warnings) return 'status.ready';
  return s.blocked ? 'status.almostReady' : 'status.working';
}

export function otherInstancesLine(v: OtherInstancesView | null, lang: string, now = Date.now()): { detail: string; tone: 'ok' | 'warn' | 'off'; fix?: string } | null {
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
  return { detail: each.join(' · '), tone: 'warn', fix: tr(v.items.length === 1 ? 'status.othersFixOne' : 'status.othersFix', { n: v.items.length }) };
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
  const [checking, setChecking] = useState(false);
  const check = (force: boolean) => {
    if (checking) return;
    setChecking(true);
    void api.checkProviders(force).then((r) => { setProviders(r.providers); }, () => {}).finally(() => setChecking(false));
  };
  const any = allProviders.value.length > 0;
  useEffect(() => { if (any) check(false); }, [any]);
  if (!any) return null;
  return (
    <section class="st-section">
      <span class="lbl">{tr('settings.providersList')}</span>
      <span class="meta ds-meta">{tr('status.providersHint')}</span>
      <div class="panel ds-sheet ds-sheet--flat ds-sheet--unpadded st-list" role="status" aria-live="polite" aria-busy={checking}>
        {allProviders.value.map((p) => {
          const why = healthReason(p);
          const bad = !!p.health && p.health.state !== 'ok' && p.health.state !== 'reachable';
          return (
            <div key={p.id} class="st-row">
              <span class="st-grow">{p.name}{why && <span class="meta ds-meta st-fix">{tr(why.key, why.vars)}</span>}</span>
              <span class="meta ds-meta">{p.health ? tr(HEALTH_STATE[p.health.state]) : tr(providerReady(p) ? 'status.providerReady' : 'status.providerNoKey')}</span>
              {bad && <Button size="sm" class="st-act" type="button" ariaLabel={tr('status.provider.openFor', { name: p.name })} onClick={() => go('settings', 'providers')}>{tr('status.provider.open')}</Button>}
            </div>
          );
        })}
      </div>
      <div class="actions">
        <Button size="sm" type="button" ariaBusy={checking} onClick={() => check(true)}>{tr(checking ? 'startup.checking' : 'status.provider.checkNow')}</Button>
        <Button size="sm" type="button" onClick={() => go('settings', 'providers')}>{tr('startup.act.providers')}</Button>
      </div>
    </section>
  );
}

/**
 * Estado › Almacén de claves for Battuta's encrypted file and a Linux keychain: where the master
 * key comes from, what is left of a rotation, or why nothing can be saved. Null: the general line.
 */
export function secretsLine(c: CheckView): { detail: string; tone: 'ok' | 'warn' | 'off'; tech?: string } | null {
  const tr = t.value;
  const n = Number(c.version ?? 0);
  switch (c.detail) {
    case 'file': return { detail: tr('status.secretsFile'), tone: 'ok' };
    case 'file-variable': return { detail: tr('status.secretsFileVariable'), tone: 'ok' };
    case 'file-no-service': return { detail: tr('status.secretsFileNoService'), tone: 'ok' };
    case 'file-old-done': return { detail: tr('status.secretsOldDone'), tone: 'warn', tech: tr('status.secretsOldDoneTech') };
    case 'file-unreadable': return { detail: tr('status.secretsUnreadable', { n: String(n) }), tone: 'warn', tech: tr('status.secretsUnreadableTech') };
    case 'bad-master-key': return { detail: tr('status.secretsBadMasterKey'), tone: 'warn', tech: tr('status.secretsBadMasterKeyTech') };
    case 'bad-key-file': return { detail: tr('status.secretsBadKeyFile'), tone: 'warn', tech: tr('status.secretsBadKeyFileTech') };
    case 'locked': return { detail: tr('status.secretsLocked'), tone: 'warn' };
    default: return null;
  }
}

const fixKey: Record<CheckView['id'], Key> = { node: 'status.fixNode', claude: 'status.fixClaude', git: 'status.fixGit', gitAuthor: 'status.fixGitAuthor', gh: 'status.fixGh', terminal: 'status.fixTerminal', rclone: 'status.fixRclone', secrets: 'status.fixSecrets' };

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

/**
 * Lines that are for whoever helps, not for knowing whether it works: folded, unless they warn. The
 * keys line folds only when it is fine: «solo las de las variables de entorno» asks to act.
 */
const TECH = new Set(['node', 'claude', 'git', 'secrets', 'data']);
export const techLine = (l: { key: string; tone: string }): boolean => TECH.has(l.key) && l.tone !== 'warn' && (l.key !== 'secrets' || l.tone === 'ok');

/** `tech`: the variable or file behind a plain line, said again in «Detalles técnicos». */
interface Line { key: string; name: string; detail: string; tone: 'ok' | 'warn' | 'off'; fix?: string; action?: StatusAction | null; tech?: string }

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
  const server = !!s?.capabilities?.server;
  const where = { server, gitAuthorCommand: tr('status.gitAuthorCommand') };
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
    const a = withoutTerminal(checkAction(c, where));
    if (a?.kind === 'terminal') setTerm({ key: c.id, command: a.command });
  }, [routeId.value, s?.checks]);
  if (!s) return null;
  const acc = catalog.value.account;
  // Claude Code turned off: its rows go (the program, the Library in it, the account); the
  // line above says it is off and turns it on again.
  const claudeOff = s.claudeCode?.on === false;
  const lines: Line[] = [
    ...blockedRoutinesLines(isOn('routines') ? routinesView.value.routines : []),
    // A check of a module that is off is not shown; Terminal off, a command is copied instead of typed.
    ...visibleChecks(s.checks).filter((c) => !(claudeOff && c.id === 'claude')).map((c): Line => {
      // The variables-only store (BATTUTA_SECRETS=env): nothing to install, it is so on purpose.
      if (c.id === 'secrets' && !c.ok && c.detail === 'env') return { key: c.id, name: tr('status.secrets'), detail: tr('status.secretsEnvOnly'), tone: 'off', tech: tr('status.secretsEnvOnlyTech') };
      // Battuta's encrypted file (a container): what it is, or why its master key cannot be used.
      if (c.id === 'secrets') { const line = secretsLine(c); if (line) return { key: c.id, name: tr('status.secrets'), ...line }; }
      const required = isRequired(c, isOn('vcs'));
      // git on a Mac with only the system's stand-in: Apple's tools bring it.
      const fix = c.id === 'git' && c.detail === GIT_MAC_TOOLS ? tr('status.fixGitMac') : tr(fixKey[c.id], { need: c.detail ?? '' });
      // Claude Code installed more than once: the others, each with its version.
      const others = c.ok && c.others ? otherInstallsLine(c.others, tr) : null;
      return {
        key: c.id, name: tr(`status.${c.id}`),
        detail: c.ok ? (c.version ?? tr('status.ok')) : c.id === 'gh' && c.detail === 'signed-out' ? tr('status.ghSignedOut') : required ? tr('status.missing') : tr('status.optionalMissing'),
        tone: c.ok ? 'ok' : required ? 'warn' : 'off', ...(c.ok ? (others ? { fix: others } : {}) : { fix }),
        action: withoutTerminal(checkAction(c, where)),
      };
    }),
    // The Library's bridge: loaded, blocked by the company, or with the SDK's own claude.
    ...(s.library && isOn('library') && !claudeOff ? [((b): Line => {
      const fix = b.state === 'blocked' ? tr('library.bridge.blocked') : b.state === 'broken' ? tr('library.bridge.broken')
        : b.claude.tooOld ? tr(b.claude.usingBundled ? 'library.bridge.oldClaude' : 'library.bridge.oldForced', { version: b.claude.version ?? '', min: b.claude.min }) : undefined;
      const detail = b.state === 'blocked' ? tr('status.libraryBlocked') : b.state === 'broken' ? tr('status.libraryBroken')
        : b.claude.usingBundled ? tr('status.libraryBundled') : b.state === 'ok' ? tr('status.libraryOk') : tr('status.libraryUnknown');
      const tone = b.state === 'blocked' || b.state === 'broken' || (b.claude.tooOld && !b.claude.usingBundled) ? 'warn' : b.state === 'ok' ? 'ok' : 'off';
      return { key: 'library', name: tr('status.library'), detail, tone, ...(fix ? { fix } : {}) };
    })(s.library)] : []),
    // sessions.json not readable on a recent start: where its copy is, to copy the path.
    ...(s.sessionsDamage ? [((d): Line => ({
      key: 'sessions', name: tr('status.sessionsIndex'), tone: 'warn',
      detail: tr('status.sessionsDamaged', { when: new Intl.DateTimeFormat(s.lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d.at) }),
      fix: tr('status.sessionsDamagedFix', { copy: d.copy }),
    }))(s.sessionsDamage)] : []),
    // Records that do not validate, kept aside in their file as they were: how many, never lost.
    ...(s.dataAside ? [{ key: 'data-aside', name: tr('status.dataAside'), tone: 'warn' as const, ...dataAsideLine(s.dataAside) }] : []),
    // builders.json of a version this Battuta does not read: it stays as it is.
    ...(s.buildersUnread ? [{ key: 'builders', name: tr('status.builders'), tone: 'warn' as const, detail: tr('status.buildersUnread'), fix: tr('status.buildersUnreadFix') }] : []),
    // The worktree cleanup in test mode nobody chose: the real mode offered once.
    ...((l) => (l ? [l] : []))(cleanupOfferLine(s.cleanupOffer)),
    // sessions.json not written: since when and why; Battuta tries again on its own.
    ...(s.sessionsNotSaved ? [{ key: 'sessions-save', name: tr('status.sessionsIndex'), tone: 'warn' as const, ...sessionsNotSavedLine(s.sessionsNotSaved, s.lang) }] : []),
    // The data folder's lock taken from another machine or container.
    ...(s.lockTakenFrom ? [{ key: 'data-lock', name: tr('status.dataFolder'), tone: 'warn' as const, ...lockTakenLine(s.lockTakenFrom, s.lang) }] : []),
    // Copia de seguridad: the last one, or that it failed, with Ajustes › Copia de seguridad.
    ...(s.backup ? [((b): Line => {
      const when = (at: number) => new Intl.DateTimeFormat(s.lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(at);
      const action = { kind: 'settings', label: 'rail.settings', section: 'backup' } as StatusAction;
      if (!b.last) return { key: 'backup', name: tr('status.backup'), detail: tr('status.backupNone'), tone: 'off', action };
      if (!b.last.ok) return { key: 'backup', name: tr('status.backup'), detail: tr('status.backupFailed', { when: when(b.last.at) }), tone: 'warn', fix: tr('status.backupFailedFix'), action };
      return { key: 'backup', name: tr('status.backup'), detail: tr('status.backupLast', { when: when(b.last.at), size: sizeLabel(b.last.size ?? 0) }), tone: 'ok', action };
    })(s.backup)] : []),
    // Historial: what it takes, the biggest folders, and Ajustes › Historial.
    ...(hist ? [{ key: 'history', name: tr('status.history'), ...historyStatus(hist), tone: 'ok', action: { kind: 'settings', label: 'rail.settings', section: 'history' } } as Line] : []),
    // Documental: the size of its index and the time of its last pass.
    ...(docs ? [{ key: 'documents', name: tr('status.documents'), ...docsStatus(docs, s.lang), tone: 'ok' } as Line] : []),
    // Entregables: what the copies of what the sessions showed take (nothing expires; the user deletes).
    ...(kept ? [{ key: 'deliverables', name: tr('status.deliverables'), ...deliverablesStatus(kept), tone: 'ok' } as Line] : []),
    // Other Battutas on this computer: only said here; closing them is another change.
    ...((o) => (o ? [{ key: 'others', name: tr('status.others'), ...o } as Line] : []))(otherInstancesLine(others, s.lang)),
    // Project folders the system does not let Battuta read: which, and how to allow it.
    ...(s.unreadable?.folders.length ? [{ key: 'unreadable', name: tr('status.unreadable'), detail: s.unreadable.folders.map((f) => f.path).join(' · '), tone: 'warn', fix: tr(s.unreadable.mac ? 'status.unreadableFixMac' : 'status.unreadableFix') } as Line] : []),
    // The apps of this installation, and each one that asks for whoever administers it.
    ...appsLines(s.apps, s.lang === 'en' ? 'en' : 'es', tr),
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
        : acc || (s.startup?.auth.known && s.startup.auth.kind !== 'none') ? 'ok' : 'off', ...(acc?.apiKeySource ? { fix: tr('status.apiKey', { source: acc.apiKeySource }) } : {}),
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
  const list = [...projects.value].sort((a, b) => Number(a.hidden) - Number(b.hidden) || b.lastActivity - a.lastActivity);
  const toggle = async (id: string, hidden: boolean) => { try { await api.updateProject(id, { hidden }); } catch { showToast(tr('files.failed', { detail: '' })); } };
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
  const row = (l: Line) => (
    <div key={l.key} class="st-row">
      <span class={`dot ${l.tone === 'ok' ? 'dot-ok' : l.tone === 'warn' ? 'dot-yours' : 'dot-idle'}`} aria-hidden="true" />
      <span class="st-grow">{l.name}{l.fix && <span class="meta ds-meta st-fix">{l.fix}</span>}</span>
      <span class={`meta ds-meta${l.key === 'data' ? ' mono ds-mono' : ''}`}>{l.detail}</span>
      {l.action && (l.action.kind === 'link'
        ? <a class="ds-btn ds-btn--primary ds-btn--sm st-act" href={l.action.href} target="_blank" rel="noopener noreferrer">{tr(l.action.label)}</a>
        : <Button variant="primary" size="sm" class="st-act" type="button" ariaExpanded={l.action.kind === 'terminal' ? term?.key === l.key : undefined} onClick={() => void run(l, l.action!)}>{tr(l.action.label)}</Button>)}
      {/* No author on this computer: the same command, with the GitHub user and its private address. */}
      {l.key === 'gitAuthor' && (l.action?.kind === 'terminal' || l.action?.kind === 'copy') && <GithubAuthorButton onAuthor={(a) => void useAuthor(a)} />}
    </div>
  );
  // The technical lines, and the variable or file behind a plain line above (the key store's).
  const techRows: Line[] = [...lines.filter(techLine), ...lines.filter((l) => l.tech && !techLine(l)).map((l): Line => ({ key: `${l.key}-tech`, name: l.name, detail: l.tech!, tone: 'off' }))];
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
      <div class="panel ds-sheet ds-sheet--flat ds-sheet--unpadded st-list">
        {lines.filter((l) => !techLine(l)).map(row)}
      </div>
      {/* The versions and the start-up command, folded: Estado answers «does it work?»; these are for whoever helps. */}
      {techRows.length > 0 && (
        <Sheet class="st-tech" elevated={false} title={tr('status.techDetails')} fold={{ open: techOpen, onToggle: () => setTechOpen((o) => !o) }}>
          <div class="st-list">{techRows.map(row)}</div>
        </Sheet>
      )}
      <ProvidersStatus />
      <OpenCodeStatus />
      <PythonStatus />
      {term && (
        <section class="panel ds-sheet ds-sheet--flat st-term" aria-label={tr('status.terminalTitle')}>
          <div class="st-term-head">
            <span class="st-grow"><strong>{tr('status.terminalTitle')}</strong><span class="meta ds-meta st-fix">{tr('status.terminalHint')}</span></span>
            <Button size="sm" type="button" onClick={closeTerm}>{tr('status.terminalClose')}</Button>
          </div>
          <TerminalPanel key={`${term.key}:${term.command}`} kind="home" id="me" place="~" prefill={term.command} onExit={recheck} />
        </section>
      )}
      <p class="meta ds-meta">{tr(s.capabilities?.install === 'app' ? 'status.onlyRunningApp' : 'status.onlyRunning')}</p>
      {list.length > 0 && (
        <section class="st-section">
          <span class="lbl">{tr('status.yourProjects')}</span>
          <span class="meta ds-meta">{tr('status.yourProjectsHint')}</span>
          <div class="panel ds-sheet ds-sheet--flat ds-sheet--unpadded st-list">
            {list.map((p) => (
              <label key={p.id} class="st-row st-check">
                <Checkbox checked={!p.hidden} onChange={(e) => void toggle(p.id, !(e.target as HTMLInputElement).checked)} />
                <span class="st-grow st-proj"><span class="mono ds-mono">{p.path}</span><span class="meta ds-meta ds-num">{tr(p.transcripts === 1 ? 'status.projectOne' : 'status.projectN', { name: p.name, n: p.transcripts })}</span></span>
              </label>
            ))}
          </div>
        </section>
      )}
      <div class="actions">
        <Button variant="primary" type="button" onClick={() => go('your-turn')}>{tr('status.start')}</Button>
        <Button type="button" onClick={() => go('projects', 'add')}>{tr('status.addFolder')}</Button>
        <Button variant="ghost" type="button" onClick={() => go('settings')}>{tr('rail.settings')}</Button>
      </div>
    </Page>
  );
}
