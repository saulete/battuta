import type { ProviderView, StartupCode, StartupView, StartupWarning } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';
import { redactDetail } from '../../src/shared/startup.ts';
import { providersInUse } from '../../src/shared/models.ts';
import { api } from './api.ts';
import { appState, go, t } from './store.ts';
import { sessions } from './sessions.ts';
import { allProviders, defaults, assistantsOfModel } from './models.ts';
import { showToast } from './toast.ts';
import { INSTALL_PAGES } from './status-actions.ts';
import { tryOpencodeOpen } from './components/TryOpencode.tsx';
import { isOn } from './modules.ts';

const STATE_KEY: Record<StartupCode, Key> = {
  'engine-missing': 'startup.state.engineMissing',
  'engine-downloading': 'startup.state.engineDownloading',
  'engine-download-failed': 'startup.state.engineDownloadFailed',
  'engine-broken': 'startup.state.engineBroken',
  'engine-old': 'startup.state.engineOld',
  'no-credentials': 'startup.state.noCredentials',
  'other-engine': 'startup.state.otherEngine',
  'server-login': 'startup.state.serverLogin',
  'key-env-only': 'startup.state.keyEnvOnly',
  'ready-account': 'startup.readyAccount',
  'ready-key': 'startup.readyKey',
  'ready-provider': 'startup.readyProvider',
  'claude-key': 'startup.state.claudeKey',
  'provider-key': 'startup.state.providerKey',
  'provider-unreachable': 'startup.state.providerUnreachable',
  'model-unavailable': 'startup.state.modelUnavailable',
  'limit': 'startup.state.limit',
  'provider-limit': 'startup.state.providerLimit',
  'turn-failed': 'startup.state.turnFailed',
  generic: 'startup.state.generic',
};

const CHIP_KEY: Record<StartupCode, Key> = {
  'engine-missing': 'startup.chip.engineMissing',
  'engine-downloading': 'startup.chip.engineDownloading',
  'engine-download-failed': 'startup.chip.engineDownloadFailed',
  'engine-broken': 'startup.chip.engineBroken',
  'engine-old': 'startup.chip.engineOld',
  'no-credentials': 'startup.chip.noCredentials',
  'other-engine': 'startup.chip.otherEngine',
  'server-login': 'startup.chip.serverLogin',
  'key-env-only': 'startup.chip.keyEnvOnly',
  'ready-account': 'startup.chip.noCredentials',
  'ready-key': 'startup.chip.noCredentials',
  'ready-provider': 'startup.chip.noCredentials',
  'claude-key': 'startup.chip.claudeKey',
  'provider-key': 'startup.chip.providerKey',
  'provider-unreachable': 'startup.chip.providerUnreachable',
  'model-unavailable': 'startup.chip.modelUnavailable',
  'limit': 'startup.chip.limit',
  'provider-limit': 'startup.chip.providerLimit',
  'turn-failed': 'startup.chip.turnFailed',
  generic: 'startup.chip.generic',
};

export interface StartupLine { key: Key; vars?: Record<string, string> }

const BLOCKING = new Set<StartupCode>(['engine-missing', 'engine-broken', 'engine-downloading', 'engine-download-failed', 'no-credentials', 'other-engine', 'server-login', 'key-env-only', 'claude-key', 'provider-key', 'provider-unreachable', 'model-unavailable', 'turn-failed', 'generic']);
export const isBlocking = (code: StartupCode): boolean => BLOCKING.has(code);

/** A provider whose last check did not go well. */
export const providerFails = (p: ProviderView): boolean => !!p.health && p.health.state !== 'ok' && p.health.state !== 'reachable';

/** The providers in use: the default model's and those of the open sessions. */
export const usedProviders = (): Set<string> =>
  providersInUse(usedDefault(), sessions.value.filter((s) => s.status === 'open').map((s) => s.modelRef));

/**
 * The providers that count as a warning (spec 6), the ones Estado puts up with what fails: in use,
 * with no key, refused or silent twice in a row. The others that do not answer stay in their block,
 * which says that they do not count.
 */
export function failingProviders(): ProviderView[] {
  const used = usedProviders();
  return allProviders.value.filter((p) => used.has(p.id) && providerFails(p) && (p.health!.counts || p.health!.state === 'no-key'));
}

/** A provider's start-up status, from its config alone: no network, no probe. */
export const providerReady = (p: ProviderView): boolean => !p.needsKey || !!p.keyHint;

/** The one sentence for a code, the same key in Estado, the chat and the session chip. */
export function startupLine(view: StartupView | null, code: StartupCode, vars?: Record<string, string>): StartupLine {
  const line = (key: Key, v?: Record<string, string>): StartupLine => ({ key, ...(v ? { vars: v } : {}) });
  const effective = vars ?? view?.vars;
  if (code === 'ready-account') {
    if (view?.auth.provider && view.auth.provider !== 'firstParty') return line('startup.readyCloud', { provider: view.auth.provider });
    if (view?.auth.method === 'key') return line('startup.readyKey');
    return line('startup.readyAccount');
  }
  if (code === 'ready-provider') return line('startup.readyProvider', effective ?? (view?.provider ? { name: view.provider.name } : undefined));
  if (code === 'ready-key') return line('startup.readyKey');
  // A runtime reason carries its own name; without one, the sentence cannot name a provider (a
  // network failure on a Claude session is not OpenRouter's fault).
  if (code === 'provider-unreachable') {
    return effective?.name ? line('startup.state.providerUnreachable', effective) : line('startup.state.providerUnreachableNoName');
  }
  if (code === 'engine-broken') return line(view?.engine.forced ? 'startup.state.engineBrokenForced' : 'startup.state.engineBroken', vars);
  if (code === 'model-unavailable') {
    return line(effective?.model ? 'startup.state.modelUnavailable' : 'startup.state.modelUnavailableNone', effective ?? (view?.provider ? { name: view.provider.name } : undefined));
  }
  return line(STATE_KEY[code], effective);
}

/**
 * A warning's line, the same for everyone: what to do, without version numbers. `detail` is the
 * technical line (the versions), shown as the line's tooltip.
 */
export function warningLine(w: StartupWarning): StartupLine & { detail?: StartupLine } {
  if (w.code === 'engine-old') {
    return {
      key: w.usingCopy ? 'startup.state.engineOldCopyPlain' : 'startup.state.engineOldPlain',
      detail: { key: w.usingCopy ? 'startup.state.engineOldCopy' : 'startup.state.engineOld', vars: w.vars },
    };
  }
  if (w.code === 'engine-broken') return { key: 'startup.state.engineBroken' };
  if (w.code === 'bundled') return { key: 'startup.bundled' };
  if (w.code === 'unknown-auth') return { key: 'startup.unknownAuth' };
  return { key: 'startup.state.limit' };
}

export const chipKey = (code: StartupCode): Key => CHIP_KEY[code] ?? 'startup.chip.generic';

/** Why the key test failed, in the words of the key and not of a provider. */
export function keyWhy(code: string | undefined): string {
  const tr = t.value;
  if (code === 'no-key') return tr('settings.entryNoKey');
  if (code === 'secrets') return tr('settings.entrySecrets');
  if (code === 'rejected') return tr('settings.entryKeyRejected');
  return tr('settings.entryKeyUnreachable');
}

export type StartupAction =
  | { kind: 'link'; label: Key; href: string }
  | { kind: 'recheck'; label: Key }
  | { kind: 'terminal'; label: Key; command: string }
  | { kind: 'copy'; label: Key; text: string }
  | { kind: 'settings'; label: Key; section: 'providers' | 'models' | 'providersMore'; /** Ajustes opens on this way in once. */ entry?: 'key' }
  | { kind: 'usage'; label: Key }
  | { kind: 'retry'; label: Key }
  | { kind: 'use-env-key'; label: Key }
  | { kind: 'use-account'; label: Key }
  /** «Probar sin cuenta ni clave»: OpenCode with its free models, in a dialog. */
  | { kind: 'try'; label: Key };

/** Claude Code cannot open sessions in these states: trying OpenCode is offered beside its own ways in. */
const TRY_CODES = new Set<StartupCode>(['engine-missing', 'engine-broken', 'engine-download-failed', 'no-credentials', 'other-engine', 'server-login', 'key-env-only', 'claude-key']);

/** The saved default model when an assistant that is on uses it; one nobody uses warns of nothing. */
function usedDefault(): string | null {
  const m = defaults.value.model;
  if (!m) return null;
  // «On», as the server counts it: a provider whose key is missing still warns while its assistant is on.
  const on = (a: string) => (a === 'opencode' ? !!appState.value?.opencode?.on : appState.value?.claudeCode?.on !== false);
  return assistantsOfModel(m).some(on) ? m : null;
}

export const ROADMAP_URL = 'https://github.com/saulete/battuta/issues';

/** The command the terminal types (or the page copies) to sign in with the chosen CLI. */
export const loginCommand = (view: StartupView | null): string =>
  view?.engine.path ? `"${view.engine.path}" auth login` : 'claude auth login';

/** A provider's own variable, `BATTUTA_SECRET_PROVIDER_<ID>`. */
export const providerVarName = (id: string): string => `BATTUTA_SECRET_PROVIDER_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

/** The variable a keys-from-variables store reads: a provider's when the state names one, else Claude's. */
export function envVarName(view: StartupView | null): string {
  const id = view?.provider?.id;
  if (id) return providerVarName(id);
  if (view?.claudeAuth === 'key') return 'BATTUTA_SECRET_CLAUDE_KEY';
  return 'BATTUTA_SECRET_PROVIDER_<ID>';
}

/** What each state offers, in order; the component decides which one is a terminal and which a copy. */
export function startupActions(view: StartupView | null, code: StartupCode, where: 'status' | 'chat' | 'session', sessionId?: string): StartupAction[] {
  const out: StartupAction[] = [];
  // Estado's terminal on a server too: the account gives a link and a code there. Only with the
  // Terminal module on (never in Office): else the command to copy.
  const login: StartupAction = where === 'status' && view?.terminal && isOn('terminal')
    ? { kind: 'terminal', label: 'startup.act.login', command: loginCommand(view) }
    : { kind: 'copy', label: 'startup.act.copyLogin', text: loginCommand(view) };
  switch (code) {
    case 'engine-missing':
    case 'engine-broken':
    case 'engine-old':
      out.push({ kind: 'link', label: 'startup.act.install', href: INSTALL_PAGES.claude });
      out.push({ kind: 'recheck', label: 'startup.act.recheck' });
      break;
    // A container's copy: nothing to install by hand; «Comprobar otra vez» tries the download now,
    // with the same words the notice says.
    case 'engine-downloading':
    case 'engine-download-failed':
      out.push({ kind: 'recheck', label: 'startup.act.recheckAgain' });
      break;
    case 'no-credentials':
      out.push(login);
      out.push({ kind: 'settings', label: 'startup.act.key', section: 'providers', entry: 'key' });
      out.push({ kind: 'settings', label: 'startup.act.provider', section: 'providers' });
      out.push({ kind: 'settings', label: 'startup.act.providers', section: 'providers' });
      break;
    case 'other-engine':
      out.push(login);
      out.push({ kind: 'settings', label: 'startup.act.key', section: 'providers', entry: 'key' });
      out.push({ kind: 'settings', label: 'startup.act.provider', section: 'providers' });
      out.push({ kind: 'settings', label: 'startup.act.providers', section: 'providers' });
      out.push({ kind: 'link', label: 'startup.act.roadmap', href: ROADMAP_URL });
      break;
    // On a server the account works from its terminal too: a link and a code to paste back. The
    // three ways, as on a desktop, none first by preference.
    case 'server-login':
      out.push(login);
      out.push({ kind: 'settings', label: 'startup.act.key', section: 'providers', entry: 'key' });
      out.push({ kind: 'settings', label: 'startup.act.providers', section: 'providers' });
      break;
    case 'key-env-only':
      // The way in first (only when the variable is there), then the variable to copy (the Claude key
      // and, if it is a provider's, that one too).
      if (view?.claudeKey) out.push({ kind: 'use-env-key', label: 'startup.guide.useEnvKey' });
      out.push({ kind: 'copy', label: 'startup.act.copyVar', text: 'BATTUTA_SECRET_CLAUDE_KEY' });
      if (view?.provider?.id) out.push({ kind: 'copy', label: 'startup.act.copyVar', text: envVarName(view) });
      out.push({ kind: 'settings', label: 'startup.act.providers', section: 'providers' });
      break;
    case 'claude-key':
      if (view?.auth.known && view.auth.kind !== 'none') out.push({ kind: 'use-account', label: 'startup.act.useAccount' });
      out.push({ kind: 'settings', label: 'startup.act.key', section: 'providers', entry: 'key' });
      out.push({ kind: 'settings', label: 'startup.act.provider', section: 'providers' });
      break;
    case 'provider-key':
      out.push({ kind: 'settings', label: 'startup.act.providers', section: 'providers' });
      if (retryable(sessionId)) out.push({ kind: 'retry', label: 'startup.act.retry' });
      break;
    // Its address is what to look at.
    case 'provider-unreachable':
      out.push({ kind: 'settings', label: 'startup.act.providersMore', section: 'providersMore' });
      if (retryable(sessionId)) out.push({ kind: 'retry', label: 'startup.act.retry' });
      break;
    case 'model-unavailable':
      out.push({ kind: 'settings', label: 'startup.act.models', section: 'models' });
      out.push({ kind: 'settings', label: 'startup.act.providersMore', section: 'providersMore' });
      break;
    case 'limit':
    case 'provider-limit':
      out.push({ kind: 'usage', label: 'startup.act.usage' });
      out.push({ kind: 'settings', label: 'startup.act.providers', section: 'providers' });
      break;
    case 'generic':
    case 'turn-failed':
      if (retryable(sessionId)) out.push({ kind: 'retry', label: 'startup.act.retry' });
      break;
    default:
      break;
  }
  // Claude Code cannot work and OpenCode is not ready yet, where it may be tried: one more way, so
  // whoever said «Ahora no» at the first start finds it again.
  const s = appState.value;
  if (TRY_CODES.has(code) && s?.opencode?.canTry && !s.opencode.ready) out.push({ kind: 'try', label: 'startup.act.try' });
  return out;
}

/**
 * «Reintentar» is offered only where it does something: a session whose start failed (closed) or
 * whose last turn failed. Once retried (or after a later turn), it goes.
 */
function retryable(sessionId?: string): boolean {
  if (!sessionId) return false;
  const s = sessions.value.find((x) => x.id === sessionId);
  return !!s && !s.lastTurnDenied && (s.status !== 'open' || s.lastTurnOk === false);
}

/** Runs an action that does not need the terminal of Estado (that one is the caller's). */
export async function runStartupAction(a: StartupAction, sessionId?: string): Promise<void> {
  if (a.kind === 'link') { window.open(a.href, '_blank', 'noopener,noreferrer'); return; }
  if (a.kind === 'settings') {
    // The way in travels in the address (`#/settings/providers/key`), so a reload or «atrás» keeps it.
    if (a.entry) go('settings', `${a.section}/${a.entry}`);
    else go('settings', a.section);
    return;
  }
  if (a.kind === 'usage') { go('usage'); return; }
  if (a.kind === 'try') { tryOpencodeOpen.value = true; return; }
  if (a.kind === 'copy') {
    try { await navigator.clipboard.writeText(a.text); showToast(t.value('startup.copied')); } catch { showToast(a.text); }
    return;
  }
  if (a.kind === 'use-account') {
    try {
      const r = await api.setClaudeAuth({ mode: 'account' });
      if (appState.value) appState.value = { ...appState.value, startup: r.startup };
    } catch { showToast(t.value('files.failed', { detail: '' })); }
    return;
  }
  if (a.kind === 'use-env-key') {
    try {
      const r = await api.setClaudeAuth({ mode: 'key' });
      if (appState.value) appState.value = { ...appState.value, startup: r.startup };
    } catch { showToast(t.value('files.failed', { detail: '' })); }
    return;
  }
  if (a.kind === 'recheck' || a.kind === 'retry') {
    try {
      // Estado looks again (a key or a provider may have been fixed meanwhile).
      await api.recheck();
      // A retry in a session's notice is the session's, not the app's: the server starts it again
      // after a failed start, or asks it once to go on after a failed turn (the same for any assistant).
      if (a.kind === 'retry' && sessionId) await api.retryTurn(sessionId);
    } catch { showToast(t.value('files.failed', { detail: '' })); }
  }
}

export const safeDetail = redactDetail;
