import type { CheckView, DocHit, DocsStatusView, ProjectView, SearchResponse, StartupView } from '../../../src/shared/api.ts';
import { parseNotes, type ExportFormat, type ExportNotes } from '../../../src/shared/export-formats.ts';
import type { InstructionsName, InstructionsView } from '../../../src/shared/instructions.ts';
import { post, request } from './http.ts';

/** Why Battuta cannot merge a worktree now; see src/core/worktrees.ts. */
export type MergeBlock =
  | { reason: 'protected' } | { reason: 'uncommitted' } | { reason: 'no-branch' } | { reason: 'conflicts' }
  | { reason: 'worktree-busy'; who: string } | { reason: 'main-busy'; who: string }
  | { reason: 'main-dirty'; who: { id: string; name: string } | null } | { reason: 'not-on-main'; branch: string | null };
export interface WorktreeView {
  path: string; repo: string; branch: string | null; locked: boolean; clean: boolean; merged: boolean; parked: boolean; trashedUntil: number | null;
  canMergeHere: boolean; mainProtected: boolean; changed: number; ahead: number;
  /** Battuta's, another tool's, or not known. Absent from an older server: Battuta's. */
  owner?: 'ours' | 'foreign' | 'unknown';
  /** When a parked one stopped (ms): its last Battuta session's close, else its files' last change. */
  stoppedSince?: number | null;
  /** Absent from an older server: the page then shows the merge button of before. */
  mergeBlock?: MergeBlock | null;
  /** Stash entries made on its branch: information only, never part of `clean`. */
  stashes?: number;
  session?: { id: string; name: string } | null;
  mainDirty?: number;
}
/** A file opened in Ficheros (spec 6): its text or how it is shown, and what to say about it. */
export interface FileOpened {
  path: string; text: string | null; binary: boolean; tooBig: boolean; size: number; etag: string;
  preview: 'image' | 'pdf' | 'audio' | 'video' | 'archive' | null; openable: boolean;
  sniffed: string | null; wrongType: boolean; encoding: 'utf-8' | 'windows-1252' | 'utf-16le' | 'utf-16be'; damaged: boolean;
}
export interface ArchiveEntry { index: number; name: string; dir: boolean; size: number; packed: number; mtime: string | null; encrypted: boolean; supported: boolean }

/** How «Buscar en el proyecto» matches: literal by default. */
export interface SearchFlags { matchCase: boolean; wholeWord: boolean; regex: boolean }
/** One match: its line (from 1), where it starts (from 0), its length; the line cut around it, and where it starts there. */
export interface SearchMatch { line: number; col: number; len: number; text: string; at: number; cutStart: boolean; cutEnd: boolean }
export interface SearchFileHit { path: string; etag: string; count: number; matches: SearchMatch[] }
/** `note: 'git-refused'`: git would not list the repository; the folder was walked, ignored files included. */
export interface ProjectSearchAnswer { files: SearchFileHit[]; scanned: number; more: boolean; partial: boolean; slow: string[]; binary: number; tooBig: number; note?: 'git-refused' | null }
export type ReplaceOutcome =
  | { path: string; status: 'done'; replaced: number; etag: string }
  | { path: string; status: 'changed' }
  | { path: string; status: 'refused' | 'failed'; why: string };

/** What «Iniciar git» would do in a folder. */
export interface InitPlanView {
  folder: string;
  refused: 'not-found' | 'home' | 'forbidden' | 'top-level' | 'already-repo' | 'inside-repo' | 'contains-repo' | 'git-missing' | null;
  parentRepo: string | null;
  nestedRepos: string[];
  suspicious: string[];
  identity: { name: string; email: string } | null;
  lastIdentity: { name: string; email: string } | null;
  synced: string | null;
  hasGitignore: boolean;
  files: number;
  bytes: number;
  complete: boolean;
  big: { path: string; bytes: number }[];
  tooBig: boolean;
  busyBy: string | null;
}

/** A session's worktree about to be asked for, by project and folder: the components rendering it now share the ask. */
const worktreeAsks = new Map<string, Promise<WorktreeView | null>>();

export const filesApi = {
  panel: {
    list: async (kind: string, id: string, path: string, hidden = false) => (await request(`/api/panel/${kind}/${id}/fs/list?path=${encodeURIComponent(path)}${hidden ? '&hidden=1' : ''}`)).json() as Promise<{ writable: boolean; /** The folder is the person's home or above it. */ home?: boolean; /** Nothing in it at all, even what is never shown (`.git`, hidden names); see `anything`. `false` also when the check could not be made: nothing is affirmed then. */ empty: boolean; entries: { name: string; path: string; kind: 'dir' | 'file'; size: number; ignored?: boolean }[] }>,
    meta: async (kind: string, id: string, path: string) => (await request(`/api/panel/${kind}/${id}/fs/meta?path=${encodeURIComponent(path)}`)).json() as Promise<{ size: number; mtimeMs: number }>,
    /** Which remembered tabs are gone: one request for all of them. */
    metaMany: async (kind: string, id: string, paths: string[]) => (await post<{ gone: string[] }>(`/api/panel/${kind}/${id}/fs/meta`, { paths })).gone,
    read: async (kind: string, id: string, path: string) => (await request(`/api/panel/${kind}/${id}/fs/file?path=${encodeURIComponent(path)}`)).json() as Promise<FileOpened>,
    write: (kind: string, id: string, path: string, text: string, etag: string | null) => post<{ etag: string } | { conflict: true; etag: string }>(`/api/panel/${kind}/${id}/fs/file`, { path, text, etag }),
    /** «Instrucciones»: the two instruction files at the folder's root. */
    instructions: async (kind: string, id: string) => (await request(`/api/panel/${kind}/${id}/instructions`)).json() as Promise<InstructionsView>,
    /** One or both at once: every tag checked first; `failed` names the one not written after `written`. */
    instructionsWrite: (kind: string, id: string, writes: { name: InstructionsName; text: string; etag: string | null }[]) =>
      post<{ written: InstructionsName[]; conflict?: InstructionsName; failed?: InstructionsName; unreadable?: InstructionsName; etags?: Partial<Record<InstructionsName, string>> }>(`/api/panel/${kind}/${id}/instructions`, { writes }),
    /** «Sustituirlo por una copia»: the link becomes a plain file. */
    instructionsCopy: (kind: string, id: string, name: InstructionsName, etag: string | null) => post<{ etag: string } | { conflict: true }>(`/api/panel/${kind}/${id}/instructions/copy`, { name, etag }),
    mkdir: (kind: string, id: string, path: string) => post(`/api/panel/${kind}/${id}/fs/mkdir`, { path }),
    rename: (kind: string, id: string, from: string, to: string) => post(`/api/panel/${kind}/${id}/fs/rename`, { from, to }),
    async find(kind: string, id: string, q: string, signal?: AbortSignal, hidden = false): Promise<string[]> { return (await request(`/api/panel/${kind}/${id}/fs/find?q=${encodeURIComponent(q)}${hidden ? '&hidden=1' : ''}`, { signal })).json(); },
    /** «Buscar en el proyecto»: text in the files the tree shows. */
    async search(kind: string, id: string, q: string, o: SearchFlags & { hidden: boolean }, signal?: AbortSignal): Promise<ProjectSearchAnswer> {
      const flags = `${o.matchCase ? '&case=1' : ''}${o.wholeWord ? '&word=1' : ''}${o.regex ? '&regex=1' : ''}${o.hidden ? '&hidden=1' : ''}`;
      return (await request(`/api/panel/${kind}/${id}/fs/search?q=${encodeURIComponent(q)}${flags}`, { signal })).json();
    },
    /** «Reemplazar» and «Reemplazar todos» in the project: what happened to each file. */
    replaceText: (kind: string, id: string, body: { query: string; options: SearchFlags; replacement: string; files: { path: string; etag: string; count: number; only?: { line: number; col: number; len: number } }[] }) =>
      post<{ results: ReplaceOutcome[] }>(`/api/panel/${kind}/${id}/fs/replace-text`, body),
    /** Media with its type, for the viewer (shown from a blob:, spec 6). */
    async view(kind: string, id: string, path: string, signal?: AbortSignal): Promise<Blob> { return (await request(`/api/panel/${kind}/${id}/fs/view?path=${encodeURIComponent(path)}`, { signal })).blob(); },
    /** A picture as the last commit has it, for «Cambios»; `not-in-head` when git does not have it. */
    async headView(kind: string, id: string, path: string, signal?: AbortSignal): Promise<Blob> { return (await request(`/api/panel/${kind}/${id}/git/view?path=${encodeURIComponent(path)}`, { signal })).blob(); },
    /** «Abrir» with the system's app (only on this machine). */
    open: (kind: string, id: string, path: string) => post(`/api/panel/${kind}/${id}/fs/open`, { path }),
    async download(kind: string, id: string, path: string, signal?: AbortSignal): Promise<Blob> { return (await request(`/api/panel/${kind}/${id}/fs/raw?path=${encodeURIComponent(path)}`, { signal })).blob(); },
    /** «Descargar como Word / Excel» (spec 6): the file converted by the server, and what the conversion left out. */
    async exportAs(kind: string, id: string, path: string, to: ExportFormat): Promise<{ blob: Blob; notes: ExportNotes }> {
      const res = await request(`/api/panel/${kind}/${id}/fs/export?path=${encodeURIComponent(path)}&to=${to}`);
      return { blob: await res.blob(), notes: parseNotes(res.headers.get('x-battuta-export-notes')) };
    },
    /** What a ZIP archive holds (spec 6). */
    async archive(kind: string, id: string, path: string, signal?: AbortSignal): Promise<{ entries: ArchiveEntry[]; total: number }> { return (await request(`/api/panel/${kind}/${id}/fs/archive?path=${encodeURIComponent(path)}`, { signal })).json(); },
    /** One entry of an archive, by its place: media to view, or its bytes to download. */
    async archiveEntry(kind: string, id: string, path: string, index: number, as: 'view' | 'raw', signal?: AbortSignal): Promise<Blob> { return (await request(`/api/panel/${kind}/${id}/fs/archive-entry?path=${encodeURIComponent(path)}&entry=${index}&as=${as}`, { signal })).blob(); },
    async archiveText(kind: string, id: string, path: string, index: number, signal?: AbortSignal): Promise<{ text: string | null; binary: boolean; tooBig: boolean; encoding: string }> { return (await request(`/api/panel/${kind}/${id}/fs/archive-entry?path=${encodeURIComponent(path)}&entry=${index}&as=text`, { signal })).json(); },
    async upload(kind: string, id: string, path: string, file: File): Promise<{ path: string }> {
      return (await request(`/api/panel/${kind}/${id}/fs/upload?path=${encodeURIComponent(path)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file })).json();
    },
    /** «Reemplazar»: another version over the file opened with `etag`; the trash entry of the previous one. */
    async replace(kind: string, id: string, path: string, file: File, etag: string): Promise<{ id: string; etag: string } | { conflict: true; etag: string }> {
      return (await request(`/api/panel/${kind}/${id}/fs/replace?path=${encodeURIComponent(path)}&etag=${encodeURIComponent(etag)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file })).json();
    },
    remove: (kind: string, id: string, path: string) => post<{ id: string }>(`/api/panel/${kind}/${id}/fs/remove`, { path }),
    restore: (kind: string, id: string, rid: string) => post(`/api/panel/${kind}/${id}/fs/restore`, { id: rid }),
    status: async (kind: string, id: string) => (await request(`/api/panel/${kind}/${id}/git/status`)).json() as Promise<{
      writable: boolean; branch: string | null; upstream: string | null; ahead: number; behind: number; files: { path: string; index: string; worktree: string; untracked: boolean }[];
      /** Where «Subir» makes a branch that follows none yet; null with nowhere to push (an older server: absent). */
      pushTo?: string | null;
      /** Link to open a pull request on GitHub for a pushed non-main branch; null otherwise (older server: absent). */
      prUrl?: string | null;
      /** «Subir» with the repository's hooks (a trusted repository), going on or how it ended; absent on an older server. */
      push?: { state: 'running'; since: number } | { state: 'done'; ok: boolean; error?: string; detail?: string; at: number } | null;
      /** What the repository would run on a write, when it brings something: and whether the person trusts it. */
      runners?: { fingerprint: string; items: { kind: 'hook' | 'filter' | 'signing' | 'other'; name: string; detail?: string }[]; trusted: boolean; decided: boolean; unchecked?: true };
    }>,
    /** «Confiar en este repositorio» for exactly the fingerprint shown (409 `changed` when it moved). */
    trustRepo: (kind: string, id: string, fingerprint: string, trust: boolean) => post(`/api/panel/${kind}/${id}/git/trust`, { fingerprint, trust }),
    log: async (kind: string, id: string) => (await request(`/api/panel/${kind}/${id}/git/log`)).json() as Promise<{ graph: string; hash: string | null; subject: string; author: string; at: number; refs: string }[]>,
    branches: async (kind: string, id: string) => (await request(`/api/panel/${kind}/${id}/git/branches`)).json() as Promise<{ name: string; current: boolean }[]>,
    diff: async (kind: string, id: string, path: string, staged: boolean) => (await request(`/api/panel/${kind}/${id}/git/diff?path=${encodeURIComponent(path)}${staged ? '&staged=1' : ''}`)).json() as Promise<{ out: string }>,
    git: (kind: string, id: string, op: 'stage' | 'unstage' | 'discard' | 'commit' | 'switch' | 'delete-branch' | 'fetch' | 'pull' | 'push', body: unknown = {}) => post<{ out?: string; started?: true; since?: number }>(`/api/panel/${kind}/${id}/git/${op}`, body),
    /** «Iniciar git»: what it would do, for its dialog; then doing it. */
    initPlan: async (kind: string, id: string) => (await request(`/api/panel/${kind}/${id}/git/init`)).json() as Promise<InitPlanView>,
    init: (kind: string, id: string, body: { identity?: { name: string; email: string }; confirmBig?: boolean; confirmSecrets?: boolean }) => post<{ ok: true }>(`/api/panel/${kind}/${id}/git/init`, body),
  },
  clone: (url: string, dest: string) => post<{ ok: true }>('/api/clone', { url, dest }),
  /** Trust in a project's repository for Battuta's writes: what needs it, one project's state, the yes. */
  async repoTrustPending(): Promise<import('../../../src/shared/api.ts').RepoTrustPendingView[]> { return (await request('/api/routines/repo-trust')).json(); },
  async repoTrustState(path: string): Promise<import('../../../src/shared/api.ts').RepoTrustStateView> { return (await request(`/api/routines/repo-trust/state?path=${encodeURIComponent(path)}`)).json(); },
  trustRepoOf: (projectPath: string, fingerprint: string) => post('/api/routines/repo-trust', { projectPath, fingerprint }),
  async ghRepos(): Promise<{ repos: { name: string; url: string }[] | null }> { return (await request('/api/clone/gh-repos')).json(); },
  /** The commands the box that starts a session offers: without a process, what Battuta knows for that project and assistant. */
  async launchCommands(pid: string, assistant?: string): Promise<import('../../../src/shared/api.ts').CommandOption[]> { return (await request(`/api/projects/${pid}/commands${assistant ? `?assistant=${encodeURIComponent(assistant)}` : ''}`)).json(); },
  async placement(pid: string): Promise<{ busyBy: string | null; existing: { path: string; branch: string | null }[]; git?: boolean }> { return (await request(`/api/projects/${pid}/placement`)).json(); },
  async worktrees(pid: string): Promise<WorktreeView[]> { return (await request(`/api/projects/${pid}/worktrees`)).json(); },
  /**
   * The worktree a session works in, alone (null for main): what its pill, its panel and its card
   * show. Those that ask in the same go (one render) share one ask; one made later sends its own, so
   * an answer never predates the question (a refresh after a commit or a merge sees it).
   */
  sessionWorktree(pid: string, folder: string): Promise<WorktreeView | null> {
    const key = `${pid}\0${folder}`;
    let p = worktreeAsks.get(key);
    if (!p) {
      p = Promise.resolve().then(() => {
        worktreeAsks.delete(key);
        return request(`/api/projects/${pid}/worktree?path=${encodeURIComponent(folder)}`).then((r) => r.json() as Promise<WorktreeView | null>);
      });
      worktreeAsks.set(key, p);
    }
    return p;
  },
  async parked(): Promise<WorktreeView[]> { return (await request('/api/worktrees/parked')).json(); },
  worktree: (op: 'merge' | 'ask-merge' | 'trash' | 'untrash' | 'push', repo: string, path: string) => post<{ ok?: boolean; sessionId?: string; push?: { ahead: number; github: boolean } | null; started?: true; since?: number }>(`/api/worktrees/${op}`, { repo, path }),
  /** A «Subir» going on in the background (a trusted repository's pre-push hook first), or how it ended. */
  async worktreePushStatus(repo: string): Promise<{ push: { state: 'running'; since: number } | { state: 'done'; ok: boolean; error?: string; detail?: string; at: number } | null }> {
    return (await request(`/api/worktrees/push-status?repo=${encodeURIComponent(repo)}`)).json();
  },
  worktreeAsk: (repo: string, path: string, kind: 'commit' | 'update' | 'pr' | 'commit-main') => post<{ sessionId: string }>('/api/worktrees/ask', { repo, path, kind }),
  async cleanup(): Promise<{ mode: 'test' | 'real'; log: string[] }> { return (await request('/api/cleanup')).json(); },
  setCleanupMode: (mode: 'test' | 'real') => post('/api/cleanup/mode', { mode }),
  async automatic(pid: string): Promise<{ total: number; bytes: number; old: string[]; oldBytes: number }> { return (await request(`/api/projects/${pid}/automatic`)).json(); },
  async sizes(pid: string): Promise<{ main: { bytes: number; complete: boolean }; worktrees: Record<string, { bytes: number; complete: boolean }> }> { return (await request(`/api/projects/${pid}/sizes`)).json(); },
  /** `skipped`: how many were left, by why. */
  removeAutomatic: (pid: string, ids: string[]) => post<{ trashed: string[]; skipped?: Partial<Record<'live' | 'writing' | 'busy' | 'unknown' | 'gone' | 'unsaved' | 'retaken' | 'stuck' | 'failed', number>> }>(`/api/projects/${pid}/automatic/remove`, { ids }),
  async projects(): Promise<ProjectView[]> { return (await request('/api/projects')).json(); },
  addProject: (path: string) => post<ProjectView>('/api/projects', { path }),
  /** «Nuevo»: where its folders go, and whether that folder is there or usable. */
  async newProjectPlace(): Promise<{ dir: string; realDir: string | null; exists: boolean; refused: 'bad-parent' | 'forbidden' | null; gitIdentity: boolean; insideRepo: boolean }> { return (await request('/api/projects/new')).json(); },
  /** A 409 `exists` carries `suggestion` (the next free folder) and `existingPath` in its body. */
  newProject: (name: string, o: { git?: boolean; folder?: string } = {}) => post<ProjectView & { gitInit: string | null }>('/api/projects/new', { name, ...o }),
  /** The guided first time: what Claude Code already has, said only. */
  firstTimeBegin: (demo: boolean, tried = false) => post<{ land: string | null; session?: string; demo: 'made' | 'foreign' | 'no'; modules?: import('../../../src/shared/modules.ts').ModulesView }>('/api/first-time', { action: 'begin', demo, ...(tried ? { try: true } : {}) }),
  firstTimeOrder: (demo: boolean | null) => post<{ order: { demo: boolean } | null }>('/api/first-time', { action: 'order', demo }),
  /** Makes Mi Espacio (the parent is made if missing) or skips it; either way the question is answered. */
  /** Mi Espacio made, or the one there; the guide stays until «Empezar». */
  firstTimeStart: () => post<ProjectView & { firstTime: import('../../../src/shared/api.ts').FirstTimeView }>('/api/first-time', { action: 'start' }),
  updateProject: (pid: string, change: { name?: string; hidden?: boolean; starred?: boolean; forgotten?: true; description?: string }) => post(`/api/projects/${pid}`, change),
  /** A project's description: the one written, '' when emptied, null when none. */
  projectDescription: async (pid: string): Promise<string | null> => ((await (await request(`/api/projects/${pid}/description`)).json()) as { description: string | null }).description,
  recheck: () => post<{ checks: CheckView[]; startup: StartupView }>('/api/checks'),
  /** «Prepara Battuta»: done or «Ahora no». */
  /** The account or the Anthropic key as the way in for `claude/…` sessions. */
  setClaudeAuth: (b: { mode: 'account' | 'key'; key?: string }) => post<{ startup: StartupView; claudeKey: boolean }>('/api/claude-auth', b),
  testClaudeAuth: (key?: string) => post<{ ok: boolean; error?: string }>('/api/claude-auth/test', key ? { key } : {}),
  async search(q: string, limit = 50, signal?: AbortSignal): Promise<SearchResponse> { return (await request(`/api/search?q=${encodeURIComponent(q)}&limit=${limit}`, { signal })).json(); },
  /** Documental: inside the projects' documents, and its line of Estado. */
  async searchDocuments(q: string, limit = 50, signal?: AbortSignal): Promise<DocHit[]> { return (await request(`/api/search/documents?q=${encodeURIComponent(q)}&limit=${limit}`, { signal })).json(); },
  async documentsStatus(): Promise<DocsStatusView> { return (await request('/api/search/documents/status')).json(); },
  async find(pid: string, q: string, signal?: AbortSignal): Promise<{ files: string[]; branches: string[] }> { return (await request(`/api/projects/${pid}/find?q=${encodeURIComponent(q)}`, { signal })).json(); },
};
