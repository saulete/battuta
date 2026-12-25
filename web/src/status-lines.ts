import { appState, t } from './store.ts';
import { sizeLabel } from './panels/FileViews.tsx';
import { isOn, visibleChecks, withoutTerminal } from './modules.ts';
import { readinessFixText, readinessGroupText, routineReadiness, routinesView, type RoutineReadinessReason } from './routines.ts';
import { appsLines } from './screens/status-apps.ts';
import { checkAction, isRequired, type StatusAction, type Where } from './status-actions.ts';
import { otherInstallsLine } from '../../src/shared/claude-installs.ts';
import { GIT_MAC_TOOLS, type AppState, type BackupView, type CheckView, type RoutineView, type SaveFailure } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

/**
 * Estado's lines that come from the page's own state, and the group each one goes in. The one source
 * of «Por resolver» and of the number of warnings (`warnings.ts`): what is shown there is what counts.
 */

/** `tech`: the variable or file behind a plain line, said again in «Detalles técnicos». `each`: a long detail, one by one. */
export interface Line { key: string; name: string; detail: string; tone: 'ok' | 'warn' | 'off'; fix?: string; action?: StatusAction | null; tech?: string; each?: string[]; /** Nothing fails, but it is worth doing: seen as much as a failure, never counted as one. */ advised?: boolean }

export interface StatusGroups { attention: Line[]; recommended: Line[]; noted: Line[]; optional: Line[]; fine: Line[] }

/** Other Battutas running are not a failure of this one: they go with what the person may do. */
const NOT_A_FAILURE = new Set(['others']);

/**
 * What fails, what is worth doing, what is fine but says something to know (what a message costs, a
 * file left unread: never folded), what can be turned on, and what is fine.
 */
export function groupLines(lines: readonly Line[]): StatusGroups {
  const out: StatusGroups = { attention: [], recommended: [], noted: [], optional: [], fine: [] };
  for (const l of lines) {
    if (l.advised) out.recommended.push(l);
    else if (l.tone === 'warn' && !NOT_A_FAILURE.has(l.key)) out.attention.push(l);
    else if (l.tone === 'warn' || (l.tone === 'off' && (l.action || l.fix || l.tech))) out.optional.push(l);
    else if (l.tone === 'ok' && l.fix) out.noted.push(l);
    else out.fine.push(l);
  }
  return out;
}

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

/** Estado's line while sessions.json cannot be written: since when, and what to do by its reason. */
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
 * names (the first five, then «y N más»).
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

/**
 * Lines that are for whoever helps, not for knowing whether it works: folded, unless they warn. The
 * keys line folds only when it is fine: «solo las de las variables de entorno» asks to act.
 */
const TECH = new Set(['node', 'claude', 'git', 'secrets', 'data']);
export const techLine = (l: { key: string; tone: string }): boolean => TECH.has(l.key) && l.tone !== 'warn' && (l.key !== 'secrets' || l.tone === 'ok');

/** No backup was ever made and none is on its way: Estado recommends one, but nothing fails, so it never counts. */
const backupMissing = (b: BackupView): boolean => !b.last && !b.running && !(b.daily && b.folder && b.passwordSaved);

/** Where Battuta runs, for the button of each check. */
export const whereOf = (s: AppState): Where => ({ server: !!s.capabilities?.server, gitAuthorCommand: t.value('status.gitAuthorCommand') });

/** The lines read from the page's state alone, in Estado's order. */
export function stateLines(s: AppState): Line[] {
  const tr = t.value;
  const where = whereOf(s);
  // Claude Code turned off: its rows go (the program, the Library in it).
  const claudeOff = s.claudeCode?.on === false;
  // Not installed while another assistant can work: something to add, not a failure (the start-up line says the same).
  const claudeSpare = !!s.startup && s.blocked === false;
  return [
    ...blockedRoutinesLines(isOn('routines') ? routinesView.value.routines : []),
    // A check of a module that is off is not shown; Terminal off, a command is copied instead of typed.
    ...visibleChecks(s.checks).filter((c) => !(claudeOff && c.id === 'claude')).map((c): Line => {
      // The variables-only store (BATTUTA_SECRETS=env): nothing to install, it is so on purpose.
      if (c.id === 'secrets' && !c.ok && c.detail === 'env') return { key: c.id, name: tr('status.secrets'), detail: tr('status.secretsEnvOnly'), tone: 'off', tech: tr('status.secretsEnvOnlyTech') };
      // Battuta's encrypted file (a container): what it is, or why its master key cannot be used.
      if (c.id === 'secrets') { const line = secretsLine(c); if (line) return { key: c.id, name: tr('status.secrets'), ...line }; }
      const required = isRequired(c, isOn('vcs')) && !(c.id === 'claude' && claudeSpare);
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
      if (!b.last) return { key: 'backup', name: tr('status.backup'), detail: tr('status.backupNone'), action, ...(backupMissing(b) ? { tone: 'warn', advised: true, fix: tr('status.backupNoneFix') } : { tone: 'off' }) };
      if (!b.last.ok) return { key: 'backup', name: tr('status.backup'), detail: tr('status.backupFailed', { when: when(b.last.at) }), tone: 'warn', fix: tr('status.backupFailedFix'), action };
      return { key: 'backup', name: tr('status.backup'), detail: tr('status.backupLast', { when: when(b.last.at), size: sizeLabel(b.last.size ?? 0) }), tone: 'ok', action };
    })(s.backup)] : []),
    // Project folders the system does not let Battuta read: which, and how to allow it.
    ...(s.unreadable?.folders.length ? [{ key: 'unreadable', name: tr('status.unreadable'), detail: s.unreadable.folders.map((f) => f.path).join(' · '), tone: 'warn', fix: tr(s.unreadable.mac ? 'status.unreadableFixMac' : 'status.unreadableFix') } as Line] : []),
    // The apps of this installation, and each one that asks for whoever administers it.
    ...appsLines(s.apps, s.lang === 'en' ? 'en' : 'es', tr),
  ];
}

/** What «Por resolver» shows: the number of warnings is its length and the failing providers'. */
export const failingLines = (s: AppState): Line[] => groupLines(stateLines(s).filter((l) => !techLine(l))).attention;
