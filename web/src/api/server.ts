import type { AppsView, ReleaseView, RestartPrepView, SelfUpdateView, SelfUpdateWait } from '../../../src/shared/api.ts';
import type { ChatItem } from '../../../src/shared/chat.ts';
import { startRegistration } from '@simplewebauthn/browser';
import { post, request } from './http.ts';

/** What installing, updating or removing an app answers: its id, and how the page restarts Battuta (null: the person does). */
export interface AppInstallAnswer { id: string; names?: { es: string; en: string }; restart: 'relaunch' | 'server-restart' | null; apps: AppsView }
export interface PasskeyView { id: string; name: string; createdAt: number; lastUsedAt: number | null }
export interface ServerPackagesStatus { at: number; requested: string[]; installed: string[]; failed: string[]; invalid: string[] }
export interface ServerView { container: boolean; publicOrigin: string | null; packages: string[]; status: ServerPackagesStatus | null; busy: boolean; waitingFor: SelfUpdateWait[]; gitAuthor: { name: string; email: string } | null }

export const serverApi = {
  async server(): Promise<ServerView> { return (await request('/api/server')).json(); },
  /** The tails of the sessions on Sesiones' tiles (issue 189), and the event number after which the live events follow. */
  async sessionTails(ids: readonly string[]): Promise<{ seq: number; seqs?: Record<string, number>; tails: Record<string, ChatItem[]> }> { return (await request(`/api/session-tails?ids=${encodeURIComponent(ids.join(','))}`)).json(); },
  /** The tails of a few live outside sessions, read from the end of their transcripts. */
  async externalTails(ids: readonly string[]): Promise<{ tails: Record<string, ChatItem[]> }> { return (await request(`/api/external-tails?ids=${encodeURIComponent(ids.join(','))}`)).json(); },
  saveSystemPackages: (packages: string[]) => post<ServerView>('/api/server/packages', { packages }),
  restartServer: (force = false) => post('/api/server/restart', { force }),
  /** A page error, already scrubbed, for the server's log (spec 4). */
  clientError: (report: import('../../../src/shared/client-error.ts').ClientErrorReport) => post('/api/client-errors', report),
  /** The prepared restart (spec 5): start it, restart now, wait more, cancel. */
  prepareRestart: (kind: 'relaunch' | 'update' | 'server-restart' | 'close') => post('/api/restart/prepare', { kind }),
  async restartView(): Promise<RestartPrepView> { return (await request('/api/restart')).json(); },
  /** After «Cerrar Battuta»: «Retomar» (true) or «Dejarlas» (false). */
  afterClose: (resume: boolean) => post('/api/restart/after-close', { resume }),
  restartPrepSkip: (id: string) => post('/api/restart/skip', { id }),
  seenRestartResumed: () => post('/api/restart/resumed/seen'),
  restartPrepNow: () => post('/api/restart/now'),
  restartPrepWaitMore: () => post('/api/restart/wait-more'),
  restartPrepCancel: () => post('/api/restart/cancel'),
  /** An app from Ajustes › Módulos (docs/spec.md, «Aplicaciones»): copied, copied again or removed; it applies when Battuta restarts. */
  installApp: (folder: string) => post<AppInstallAnswer>('/api/apps/install', { folder }),
  updateApp: (id: string) => post<AppInstallAnswer>(`/api/apps/${encodeURIComponent(id)}/update`),
  uninstallApp: (id: string) => post<AppInstallAnswer>(`/api/apps/${encodeURIComponent(id)}/uninstall`),
  async selfUpdate(): Promise<SelfUpdateView> { return (await request('/api/self-update')).json(); },
  checkSelfUpdate: () => post<SelfUpdateView>('/api/self-update/check'),
  /** «Volver a main»: only the branch change and a look; never an update nor a restart. */
  backToMainSelfUpdate: () => post<SelfUpdateView>('/api/self-update/back-to-main'),
  applySelfUpdate: (sha: string) => post<SelfUpdateView>('/api/self-update/apply', { sha }),
  cancelSelfUpdate: () => post<SelfUpdateView>('/api/self-update/cancel'),
  restartSelfUpdate: () => post<SelfUpdateView>('/api/self-update/restart-now'),
  relaunchSelfUpdate: (force = false) => post<SelfUpdateView>('/api/self-update/relaunch', { force }),
  seenSelfUpdate: () => post('/api/self-update/seen'),
  /** Published versions: the last look, «Buscar ahora», and the app's switch. */
  async releaseView(): Promise<ReleaseView> { return (await request('/api/release')).json(); },
  checkRelease: () => post<ReleaseView>('/api/release/check'),
  setReleaseCheck: (on: boolean) => post<ReleaseView>('/api/release/setting', { on }),
  /** «Actualizar» (the app): to the version the page showed. */
  applyRelease: (version: string) => post<ReleaseView>('/api/release/apply', { version }),
  cancelRelease: () => post<ReleaseView>('/api/release/cancel'),
  seenRelease: () => post<ReleaseView>('/api/release/seen'),
  /** «Ocultar» in Te toca: this version, for this person. */
  dismissRelease: (version: string) => post<ReleaseView>('/api/release/dismiss', { version }),
  saveGitAuthor: (name: string, email: string) => post<ServerView>('/api/server/git-author', { name, email }),
  /** «Usar mi cuenta de GitHub»: what gh proposes as the author (user and noreply address), or null. Writes nothing. */
  async githubAuthor(): Promise<{ name: string; email: string } | null> { return ((await (await request('/api/git-author/github')).json()) as { author: { name: string; email: string } | null }).author; },
  async passkeys(): Promise<PasskeyView[]> { return (await request('/api/passkeys')).json(); },
  removePasskey: (id: string) => post('/api/passkeys/remove', { id }),
  /** Ends every page session, this one included; the master token and the passkeys stay. */
  signOutEverywhere: () => post('/api/sign-out-everywhere'),
  /** Registers a passkey on this device; null if the person cancelled the system dialog. */
  async addPasskey(name: string): Promise<PasskeyView | null> {
    const optionsJSON = await post<Parameters<typeof startRegistration>[0]['optionsJSON']>('/api/passkeys/register/options');
    let response;
    try { response = await startRegistration({ optionsJSON }); } catch { return null; }
    return post<PasskeyView>('/api/passkeys/register/verify', { response, name });
  },
};
