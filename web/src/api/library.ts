import type { BackupView, CloudFolderView, HistoryUsageView, HistoryVersionView, LibraryImportResult, LibraryPieceKind, LibraryView, PageEditView, PageSaveBody, RestoreView, SkillProposalView } from '../../../src/shared/api.ts';
import type { FileOpened } from './files.ts';
import { post, request } from './http.ts';

export const libraryApi = {
  /** Biblioteca. */
  library: {
    async view(): Promise<LibraryView> { return (await request('/api/library')).json(); },
    async piece(layer: string, kind: LibraryPieceKind, name: string): Promise<{ text: string; etag?: string | null; editable?: boolean }> {
      return (await request(`/api/library/piece?${new URLSearchParams({ layer, kind, name }).toString()}`)).json();
    },
    /** «Editar» (spec 6): a piece of «Tuya» as the editor shows it, with its fingerprint. */
    async edit(name: string): Promise<PageEditView> { return (await request(`/api/library/edit?${new URLSearchParams({ name }).toString()}`)).json(); },
    /** «Nueva receta» and «Editar» save into «Tuya». */
    save: (x: PageSaveBody) => post<{ name: string; etag?: string }>('/api/library/save', x),
    setEnabled: (kind: LibraryPieceKind, name: string, on: boolean) => post('/api/library/enabled', { kind, name, on }),
    remove: (kind: LibraryPieceKind, name: string) => post('/api/library/remove', { kind, name }),
    /** «Nueva skill» by asking a session for it. */
    ask: (what: string, projectPath: string, x: { examples?: { uploaded?: string[]; project?: string[] } } = {}) => post<{ sessionId: string }>('/api/library/ask', { what, projectPath, ...x }),
    async proposals(): Promise<{ proposals: SkillProposalView[] }> { return (await request('/api/library/proposals')).json(); },
    accept: (pid: string) => post<SkillProposalView>(`/api/library/proposals/${pid}/accept`),
    discard: (pid: string) => post(`/api/library/proposals/${pid}/discard`),
    async exportZip(): Promise<Blob> { return (await request('/api/library/export')).blob(); },
    async importZip(file: File): Promise<LibraryImportResult> {
      return (await request('/api/library/import', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file })).json();
    },
  },
  /** Historial: a folder's versions, one read like a file, «Volver a esta», and what it takes. */
  /** Ajustes › Copia de seguridad. The password goes once and never comes back. */
  backup: {
    view: async (): Promise<BackupView> => (await request('/api/backup')).json(),
    cloudFolders: async (): Promise<{ folders: CloudFolderView[] }> => (await request('/api/backup/cloud-folders')).json(),
    setFolder: (folder: string) => post<BackupView>('/api/backup/folder', { folder }),
    setSchedule: (s: { daily?: boolean; hour?: number; minute?: number; keepDaily?: number; keepWeekly?: number }) => post<BackupView>('/api/backup/schedule', s),
    setPassword: (password: string) => post<BackupView>('/api/backup/password', { password }),
    run: () => post<BackupView>('/api/backup/run'),
    rebuildDeliverables: () => post<{ added: number; missing: number; skipped: number }>('/api/backup/rebuild-deliverables'),
    /** A copy as it comes, with the person's session: the page saves it as it arrives where it can. */
    download: (name: string) => request(`/api/backup/copies/${encodeURIComponent(name)}`),
    restoreView: async (): Promise<RestoreView> => (await request('/api/backup/restore')).json(),
    folderCopies: async (folder: string): Promise<{ copies: { name: string; size: number; at: number }[] }> => (await request(`/api/backup/folder-copies?folder=${encodeURIComponent(folder)}`)).json(),
    restoreCheck: (b: { name: string; folder?: string; password: string }) => post<RestoreView>('/api/backup/restore/check', b),
    restoreCancel: () => post<RestoreView>('/api/backup/restore/cancel'),
    restoreConfirm: () => post<RestoreView & { restart: 'relaunch' | 'server-restart' | null }>('/api/backup/restore/confirm'),
    restoreSeen: () => post<RestoreView>('/api/backup/restore/seen'),
  },
  history: {
    async list(kind: string, id: string, path?: string, signal?: AbortSignal): Promise<{ versions: HistoryVersionView[]; days: number; /** Of one file: the version that is the file now. */ current?: string | null; /** No git to keep versions with (`mac-tools`: a Mac without Apple's tools). */ noGit?: string | null }> {
      return (await request(`/api/panel/${kind}/${id}/history${path !== undefined ? `?path=${encodeURIComponent(path)}` : ''}`, { signal })).json();
    },
    async file(kind: string, id: string, vid: string, signal?: AbortSignal): Promise<FileOpened & { version: HistoryVersionView }> { return (await request(`/api/panel/${kind}/${id}/history/${vid}/file`, { signal })).json(); },
    async view(kind: string, id: string, vid: string, signal?: AbortSignal): Promise<Blob> { return (await request(`/api/panel/${kind}/${id}/history/${vid}/view`, { signal })).blob(); },
    async raw(kind: string, id: string, vid: string, signal?: AbortSignal): Promise<Blob> { return (await request(`/api/panel/${kind}/${id}/history/${vid}/raw`, { signal })).blob(); },
    /** `etag`: of the file as the page has it; null when it is gone (it comes back where it was). */
    restore: (kind: string, id: string, vid: string, etag: string | null) => post<{ path: string; etag: string; trashId?: string } | { conflict: true; etag: string }>(`/api/panel/${kind}/${id}/history/${vid}/restore`, { etag }),
    async usage(): Promise<HistoryUsageView> { return (await request('/api/history')).json(); },
    setDays: (days: number) => post<{ days: number }>('/api/history/settings', { days }),
  },
};
