import type { AppState, AssistantProgramView, ClaudeCodeSettingsView, ConnectedFolderView, Defaults, ExternalLive, ExternalView, FolderTrustView, FoldersView, OpencodeSettingsView, ProvidersView, ProviderModel, ProviderView, RemoteEntryView, SessionSummary, UiPrefs } from '../../../src/shared/api.ts';
import type { ChatItem } from '../../../src/shared/chat.ts';
import type { ConnectorEdit, ConnectorImportPreview as ImportPreview, ConnectorImportSource as ImportSource, ConnectorsView } from '../../../src/shared/connectors.ts';
import { post, request } from './http.ts';

export type AskAnswer =
  | { kind: 'permission'; decision: 'allow' | 'deny' | 'always' | 'always-any' | 'accept-edits'; message?: string }
  | { kind: 'question'; answers: Record<string, string[]>; other?: Record<string, string> }
  | { kind: 'plan'; decision: 'build' | 'build-accept' | 'revise'; message?: string };
/** A «Permitir siempre» rule; `assistant` absent: Claude Code's. */
export interface RuleView {
  id: string; projectPath: string; rule: string; createdAt: number; assistant?: string;
  /** A permission of Battuta's own (a connector or a mailbox): access.json, not the engine's rules. */
  kind?: 'connector' | 'mailbox' | 'page-source'; connector?: string; tool?: string; mailbox?: string; mailboxName?: string; actions?: string[];
  /** Who the grant is for: a session's permission is not the person's. */
  actor?: { kind: string; id: string; for?: string };
  /** The actor's name when Battuta knows it (a routine's). */
  actorName?: string;
  /** A «Permitir siempre» answered by a coordinator (spec 6, phase 3). */
  by?: { id: string; name: string };
}

export const sessionsApi = {
  async state(): Promise<AppState> {
    return (await request('/api/state')).json();
  },
  /** The event stream, read with fetch so it can carry the session header. */
  events(boot: string | null, last: number | null, signal: AbortSignal): Promise<Response> {
    const q = boot !== null && last !== null ? `?boot=${encodeURIComponent(boot)}&last=${last}` : '';
    return request(`/api/events${q}`, { signal });
  },
  /** One block at a time (the rail, the context panel): the server keeps the other one. */
  saveUi: (ui: Partial<UiPrefs>) => post('/api/ui', ui),
  /** One pin at a time: the server checks the session and applies it to what is saved. */
  pin: (op: 'pin' | 'unpin', id: string) => post('/api/ui/pins', { op, id }),
  async sessions(): Promise<SessionSummary[]> { return (await request('/api/sessions')).json(); },
  async session(id: string): Promise<{ summary: SessionSummary; items: ChatItem[]; seq: number }> { return (await request(`/api/sessions/${id}`)).json(); },
  createSession: (b: { cwd: string; text: string; permissionMode: string; level?: import('../../../src/shared/levels.ts').LevelId; assistant?: string; model?: string; effort?: string; ultracode?: boolean; worktree?: string; parentId?: string; name?: string; attachments?: string[]; folderTrust?: 'without'; automate?: 'routine' | 'recipe' | 'skill' | 'flow' | 'any'; recipe?: { name: string; layer: string } }) => post<{ id: string }>('/api/sessions', b),
  /** Folder trust: what a folder brings, the answer, Ajustes' list and the update's one-time review. */
  folderTrust: {
    view: async (cwd: string): Promise<FolderTrustView> => (await request(`/api/folder-trust?cwd=${encodeURIComponent(cwd)}`)).json(),
    decide: (cwd: string, trust: boolean, hashes: string[]) => post<FolderTrustView>('/api/folder-trust', { cwd, trust, hashes }),
    list: async (): Promise<{ folders: { folder: string; trusted: boolean; at: number; files: string[] }[]; repos?: { repo: string; folder: string; trusted: boolean; at: number }[]; review: string[] }> => (await request('/api/folder-trust/list')).json(),
    remove: (folder: string) => post('/api/folder-trust/remove', { folder }),
    /** «Volver a preguntar» for a repository: its git writes ask again; the folder's answer stays. */
    removeRepo: (repo: string) => post('/api/folder-trust/remove-repo', { repo }),
    review: (action: 'all' | 'one-by-one') => post<{ trusted: string[]; changed: string[] }>('/api/folder-trust/review', { action }),
  },
  setEffort: (id: string, effort: string | null, ultracode: boolean) => post(`/api/sessions/${id}/effort`, { effort, ultracode }),
  async defaults(): Promise<Defaults> { return (await request('/api/defaults')).json(); },
  setDefaults: (d: Partial<Omit<Defaults, 'model' | 'effort'>> & { model?: string | null; effort?: string | null }) => post<Defaults>('/api/defaults', d),
  /** Ajustes › Niveles: one variant, or the type table; answers with the whole view. */
  saveLevels: (patch: { level: import('../../../src/shared/levels.ts').LevelId; assistant: import('../../../src/shared/assistants.ts').AssistantId; variant: import('../../../src/shared/levels.ts').LevelVariant | null } | { level: import('../../../src/shared/levels.ts').LevelId; label: { name?: string | null; phrase?: string | null } } | { types: Partial<Record<import('../../../src/shared/levels.ts').LevelType, import('../../../src/shared/levels.ts').LevelId>> }) => post<import('../../../src/shared/levels.ts').LevelsView>('/api/levels', patch),
  async levels(): Promise<import('../../../src/shared/levels.ts').LevelsView> { return (await request('/api/levels')).json(); },
  async providers(): Promise<ProvidersView> { return (await request('/api/providers')).json(); },
  addProvider: (b: { preset: string; name?: string; baseUrl?: string; key?: string; verify?: true }) => post<ProviderView>('/api/providers', b),
  editProvider: (pid: string, b: { name?: string; baseUrl?: string; key?: string; fastModel?: string | null; models?: string[] }) => post<ProviderView>(`/api/providers/${pid}`, b),
  removeProvider: (pid: string) => post(`/api/providers/${pid}/remove`),
  async providerModels(pid: string, fresh = false): Promise<ProviderModel[]> { return (await request(`/api/providers/${pid}/models${fresh ? '?fresh=1' : ''}`)).json(); },
  /**
   * Ajustes › Conectores: the person's list (with a project's switch, when one is named), the
   * catalogue, adding, probing, the enclosure, the mode, each tool's decision, the account, the
   * keys, the update and what another assistant's file offers. Nothing here ever carries a value
   * back: a key only goes in, and the view says whether it is kept.
   */
  connectors: {
    async view(project?: string): Promise<ConnectorsView> { return (await request(`/api/connectors${project ? `?project=${encodeURIComponent(project)}` : ''}`)).json(); },
    add: (b: { name?: string; label?: string; command?: string[]; url?: string; catalog?: string; values?: Record<string, string>; auth?: 'none' | 'oauth' | 'key'; key?: { header?: string; prefix?: string; value: string } }) => post<{ name?: string; view: ConnectorsView; error?: string }>('/api/connectors', b),
    edit: (name: string, b: ConnectorEdit) => post<{ view: ConnectorsView; error?: string }>(`/api/connectors/${encodeURIComponent(name)}/edit`, b),
    remove: (name: string) => post<{ view: ConnectorsView; undo?: string }>(`/api/connectors/${encodeURIComponent(name)}/remove`, {}),
    undoRemove: (id: string) => post<ConnectorsView>(`/api/connector-undo/${encodeURIComponent(id)}`, {}),
    probe: (name: string) => post<{ view: ConnectorsView; error?: string }>(`/api/connectors/${encodeURIComponent(name)}/probe`, {}),
    enclosed: (name: string, enclosed: boolean, network?: boolean) => post<ConnectorsView>(`/api/connectors/${encodeURIComponent(name)}/enclosed`, { enclosed, ...(network === undefined ? {} : { network }) }),
    mode: (name: string, mode: 'ask' | 'all' | 'choose') => post<ConnectorsView>(`/api/connectors/${encodeURIComponent(name)}/mode`, { mode }),
    tool: (name: string, tool: string, decision: 'yes' | 'ask' | 'no') => post<ConnectorsView>(`/api/connectors/${encodeURIComponent(name)}/tool`, { tool, decision }),
    reads: (name: string, tools: { tool: string; print: string }[], on: boolean) => post<ConnectorsView>(`/api/connectors/${encodeURIComponent(name)}/reads`, { tools, on }),
    project: (name: string, project: string, on: boolean) => post<ConnectorsView>(`/api/connectors/${encodeURIComponent(name)}/project`, { project, on }),
    approve: (b: { cwd: string; file: string; fingerprint: string }) => post<ConnectorsView>('/api/connectors/project/approve', b),
    signIn: (name: string) => post<{ url?: string; view: ConnectorsView }>(`/api/connectors/${encodeURIComponent(name)}/sign-in`, {}),
    signOut: (name: string) => post<ConnectorsView>(`/api/connectors/${encodeURIComponent(name)}/sign-out`, {}),
    update: (name: string) => post<{ view: ConnectorsView; error?: string }>(`/api/connectors/${encodeURIComponent(name)}/update`, {}),
    keys: (name: string, values: Record<string, string>) => post<{ view: ConnectorsView; error?: string }>(`/api/connectors/${encodeURIComponent(name)}/keys`, { values }),
    importPreview: async (source: ImportSource, cwd?: string): Promise<ImportPreview> => (await request(`/api/connectors/import/${source}${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`)).json(),
    import: (source: ImportSource, candidates: { name: string; fingerprint: string }[], cwd?: string) => post<{ imported: number; skipped: { name: string; reason: string }[]; view: ConnectorsView }>(`/api/connectors/import/${source}`, { candidates, ...(cwd ? { cwd } : {}) }),
  },
  /** Estado: every provider's address and key (free calls); kept five minutes unless `force`. */
  checkProviders: (force = false) => post<{ providers: ProviderView[] }>('/api/provider-checks', force ? { force: true } : {}),
  testProvider: (pid: string, model?: string) => post<{ ok: true; unverified?: true } | { ok: false; error: string }>(`/api/providers/${pid}/test`, model ? { model } : {}),
  /** `notSaved`: in the session's queue, but not on disk yet; it is not sent again. */
  sendMessage: (id: string, text: string, mode: 'now' | 'after') => post<{ notSaved?: true } | undefined>(`/api/sessions/${id}/messages`, { text, mode }),
  /**
   * «Editar» of a routine: the session that made it (with its draft), or a new one in its project that
   * waits for the first message; nothing spent. `replace` after the person said yes; `reload` takes the
   * routine again; `folderTrust` the trust dialog's answer.
   */
  changeRoutine: (id: string, o: { replace?: boolean; reload?: boolean; folderTrust?: 'without' } = {}) => post<{ sessionId: string; continued?: boolean }>(`/api/routines/${id}/change`, o),
  interrupt: (id: string) => post(`/api/sessions/${id}/interrupt`),
  /** `removed`: the session only waited for its first message, with nothing of the person's, and went. */
  closeSession: (id: string) => post<{ removed?: true } | undefined>(`/api/sessions/${id}/close`),
  setModel: (id: string, model: string) => post(`/api/sessions/${id}/model`, { model }),
  setMode: (id: string, mode: string) => post(`/api/sessions/${id}/mode`, { mode }),
  /** `notSaved`: done, but the queue as it is now is not on disk; after a restart it could be as before. */
  sendQueued: (id: string, qid: string) => post<{ notSaved?: true } | undefined>(`/api/sessions/${id}/queue/${qid}/send`),
  discardQueued: (id: string, qid: string) => post<{ notSaved?: true } | undefined>(`/api/sessions/${id}/queue/${qid}/discard`),
  /** «Cancelar» on a message still on its way: 409 `already-taken` once the session took it. */
  cancelMessage: (id: string, mid: string) => post(`/api/sessions/${id}/messages/${encodeURIComponent(mid)}/cancel`),
  answer: (id: string, pid: string, a: AskAnswer) => post<{ ruleId?: string }>(`/api/sessions/${id}/asks/${pid}`, a),
  /** OpenCode's program for Estado, and «Descargar ahora». */
  opencodeProgram: async (): Promise<AssistantProgramView> => (await request('/api/assistants/opencode/program')).json(),
  downloadOpencode: () => post<AssistantProgramView>('/api/assistants/opencode/program', {}),
  /** Ajustes › OpenCode: on or not, its program, its free models. */
  opencodeSettings: async (): Promise<OpencodeSettingsView> => (await request('/api/settings/opencode')).json(),
  setFreeModels: (on: boolean) => post<OpencodeSettingsView>('/api/settings/opencode', { freeModels: on }),
  /** «Probar sin cuenta ni clave»: OpenCode and its free models on in one step; 202 while its program downloads. */
  tryOpencode: () => post<OpencodeSettingsView>('/api/assistants/opencode/try', {}),
  /** The names of OpenCode's free models as OpenCode gave them last, with their date; null: none. */
  opencodeModels: async (): Promise<{ list: { at: number; models: { value: string; name: string }[] } | null; levels?: { seen: boolean; models: Record<string, string[] | null> } }> => (await request('/api/assistants/opencode/models')).json(),
  /** Claude Code's switch: its state, what turning it off cuts, and why it cannot be now. */
  claudeCodeSettings: async (): Promise<ClaudeCodeSettingsView> => (await request('/api/settings/claude-code')).json(),
  setClaudeCode: (on: boolean) => post<ClaudeCodeSettingsView>('/api/settings/claude-code', { on }),
  /** OpenCode on or off for this person; on downloads its program first (202). */
  setOpencode: (on: boolean) => post<OpencodeSettingsView>('/api/settings/opencode', { on }),
  async rules(): Promise<RuleView[]> { return (await request('/api/permissions')).json(); },
  removeRule: (rid: string) => post<RuleView>(`/api/permissions/${rid}/remove`),
  restoreRule: (rid: string) => post(`/api/permissions/${rid}/restore`),
  /** «Confiar en lo que hago en mi ordenador»: this person's own. */
  async trust(): Promise<{ on: boolean; at: number | null }> { return (await request('/api/permissions/trust')).json(); },
  setTrust: (on: boolean) => post<{ on: boolean; at: number | null }>('/api/permissions/trust', { on }),
  setNotifications: (value: 'on' | 'off') => post('/api/settings/notifications', { value }),
  // Ajustes › Módulos.
  setModule: (id: string, on: boolean) => post<{ view: import('../../../src/shared/modules.ts').ModulesView; carried: string[] }>('/api/modules', { id, on }),
  chooseProfile: (profile: import('../../../src/shared/modules.ts').ProfileId) => post<import('../../../src/shared/modules.ts').ModulesView>('/api/modules/profile', { profile }),
  reopen: (id: string) => post(`/api/sessions/${id}/reopen`),
  retryTurn: (id: string) => post(`/api/sessions/${id}/retry`, {}),
  archive: (id: string) => post(`/api/sessions/${id}/archive`),
  unarchive: (id: string) => post(`/api/sessions/${id}/unarchive`),
  /** `close`: an open one is closed first, in the same request; a 409 with `closed: true` says it stayed closed, not deleted. */
  removeSession: (id: string, close = false) => post(`/api/sessions/${id}/remove`, close ? { close: true } : {}),
  stopOrphan: (id: string) => post(`/api/sessions/${id}/stop-orphan`),
  /** `left`: left a chat of Te toca without writing (to «Vistas sin contestar»). */
  markSeen: (id: string, left = false) => post<{ before: number | null; unanswered: number | null }>(`/api/sessions/${id}/seen`, left ? { left: true } : {}),
  restoreSeen: (id: string, before: number | null, unanswered?: number | null) => post(`/api/sessions/${id}/seen/restore`, unanswered === undefined ? { before } : { before, unanswered }),
  unansweredDone: (id: string) => post<{ before: number | null }>(`/api/sessions/${id}/unanswered/done`),
  unansweredDoneAll: () => post<{ entries: Record<string, number> }>('/api/unanswered/done-all'),
  unansweredRestore: (entries: Record<string, number>) => post('/api/unanswered/restore', { entries }),
  rename: (id: string, name: string) => post(`/api/sessions/${id}/rename`, { name }),
  setParent: (id: string, parentId: string | null) => post(`/api/sessions/${id}/parent`, { parentId }),
  interrupted: (id: string, send: boolean) => post(`/api/sessions/${id}/interrupted`, { send }),
  /** `taken`: a file whose place has something now, restored only as a copy. */
  async trash(): Promise<{ id: string; kind: 'session' | 'file'; sessionId: string; name: string; at: number; expires: number; taken: boolean; outside: boolean; lost?: boolean; where?: string }[]> { return (await request('/api/trash')).json(); },
  restoreTrash: (tid: string) => post<{ id: string | null }>(`/api/trash/${tid}/restore`),
  /** «Restaurar como copia»: next to the one in its place, with a free name. */
  restoreTrashCopy: (tid: string) => post<{ id: null; path: string }>(`/api/trash/${tid}/restore`, { asCopy: true }),
  stopTask: (id: string, tid: string) => post(`/api/sessions/${id}/tasks/${tid}/stop`),
  async folders(): Promise<FoldersView> { return (await request('/api/folders')).json(); },
  async addFolder(name: string, remote: string): Promise<ConnectedFolderView> { return post<ConnectedFolderView>('/api/folders', { name, remote }); },
  async removeFolder(id: string): Promise<void> { await post(`/api/folders/${encodeURIComponent(id)}/remove`); },
  async listFolder(id: string, path = ''): Promise<{ entries: RemoteEntryView[] }> { return (await request(`/api/folders/${encodeURIComponent(id)}/list?path=${encodeURIComponent(path)}`)).json(); },
  async fetchFolder(id: string, path: string, project: string, dest: string): Promise<{ path: string }> { return post<{ path: string }>(`/api/folders/${encodeURIComponent(id)}/fetch`, { path, project, dest }); },
  async fetchFolderDir(id: string, path: string, project: string, dest: string): Promise<{ path: string }> { return post<{ path: string }>(`/api/folders/${encodeURIComponent(id)}/fetch-folder`, { path, project, dest }); },
  async uploadFolder(id: string, file: string, project: string, dest: string): Promise<{ path: string }> { return post<{ path: string }>(`/api/folders/${encodeURIComponent(id)}/upload`, { file, project, dest }); },
  async external(project?: string): Promise<ExternalView[]> { return (await request(`/api/external${project ? `?project=${encodeURIComponent(project)}` : ''}`)).json(); },
  async externalOne(id: string): Promise<{ view: ExternalView; items: ChatItem[]; waitingToAdopt: boolean; pending: { name: string; input: Record<string, unknown>; toolCall?: import('../../../src/shared/events.ts').ToolCallView } | null }> { return (await request(`/api/external/${id}`)).json(); },
  async externalLive(): Promise<ExternalLive[]> { return (await request('/api/external-live')).json(); },
  adopt: (id: string, request: string) => post<{ result: 'adopted' | 'close-outside' }>(`/api/external/${id}/adopt`, { request }),
  cancelAdopt: (id: string) => post(`/api/external/${id}/adopt/cancel`),
  stopAndAdopt: (id: string, request: string) => post(`/api/external/${id}/stop-and-adopt`, { request }),
  /** «Borrar…» on a stopped outside session: to Battuta's trash; its entry, for Deshacer. */
  removeOutside: (id: string) => post<{ trashId: string; retaken?: 'live' | 'adopting'; stuck?: boolean }>(`/api/external/${id}/remove`),
  /** «Archivar» an outside one: hidden until new activity; Deshacer with unarchiveOutside. */
  archiveOutside: (id: string) => post<{ archivedAt: number }>(`/api/external/${id}/archive`),
  unarchiveOutside: (id: string) => post<{ ok: true }>(`/api/external/${id}/unarchive`),
  release: (id: string) => post<{ command: string }>(`/api/sessions/${id}/release`),
};
