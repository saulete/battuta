import type { AcceptChoice, CalendarSubscriptionView, CalendarView, DeleteDoneView, DeletePlanView, DemoProjectView, FolderListingView, ForbiddenProjectsView, LooseFolderView, PageRoutineChoice, PageRoutineDraft, ProjectView, PythonRuntimeView, RecipesView, RoutineCodeView, RoutineView, RunView, ScheduledView, SessionProposalView } from '../../../src/shared/api.ts';
import type { TaskGroup, TaskOldMatchesView, TaskOldSearchFilters, TaskProposalView, TaskRestoreView, TaskSliceAddedView, TaskView, TasksView } from '../../../src/shared/tasks.ts';
import { post, request } from './http.ts';
import type { RecipeLaunch } from './recipes.ts';

export const routinesApi = {
  /** The Python of the routines' steps of code, for Estado: its state, and «Descargar ahora». */
  async pythonRuntime(): Promise<PythonRuntimeView> { return (await request('/api/routines/python')).json(); },
  downloadPython: () => post<PythonRuntimeView>('/api/routines/python/download', {}),
  /** The demo project: what it is now, its question's answer, and its actions. */
  async demoProject(): Promise<DemoProjectView> { return (await request('/api/demo-project')).json(); },
  /** «Cerrar» on «Prueba esto». */
  closeDemoTries: () => post('/api/demo-project/tries', { closed: true }),
  answerDemo: () => post<{ ask: false }>('/api/demo-project/answer'),
  demoAction: (body: { action: 'create' } | { action: 'reset' | 'remove'; confirm: true } | { action: 'undo'; of: 'reset' | 'remove'; trashId: string; confirm: true }) =>
    post<{ project?: ProjectView | null; trashId?: string }>('/api/demo-project', body),
  /** Calendario: what ran and what is to come in [from, to), at most six weeks. */
  async routineCalendar(from: number, to: number, unit: 'hour' | 'day'): Promise<CalendarView> { return (await request(`/api/routines/calendar?from=${from}&to=${to}&unit=${unit}`)).json(); },
  /** The read-only .ics link: its state, to create or replace it, and to revoke it. */
  async routineCalendarSubscription(): Promise<CalendarSubscriptionView> { return (await request('/api/routines/calendar/subscription')).json(); },
  async createRoutineCalendarSubscription(): Promise<{ url: string; createdAt: number }> { return post('/api/routines/calendar/subscription'); },
  async revokeRoutineCalendarSubscription(): Promise<void> { return post('/api/routines/calendar/subscription/revoke'); },
  /** «Convertir en rutina» (spec 6): the fixed message to that session; `queued` if it waits its turn. */
  /** «Nueva rutina» (spec 6): an AI routine made from the page, with the checks of «Crear». */
  createRoutine: (draft: PageRoutineDraft, choice: PageRoutineChoice) => post<RoutineView>('/api/routines', { draft, choice }),
  /** The schedule picker's preview: valid or not, and the next three runs on the server's clock. */
  async routinePreview(schedule: string): Promise<{ valid: boolean; next: number[] }> { return (await request(`/api/routines/preview?schedule=${encodeURIComponent(schedule)}`)).json(); },
  updateRoutine: (id: string, change: Partial<Pick<RoutineView, 'paused' | 'notify' | 'missed' | 'permissionMode' | 'where' | 'name' | 'prompt' | 'schedule' | 'projectPath'>> & { model?: string | null; effort?: string | null; assistant?: 'claude-code' | 'opencode' | null; rev?: number; over?: { name?: string; prompt?: string } }, keepalive = false) => post<{ rev: number } | void>(`/api/routines/${id}`, change, keepalive),
  /** `force`: a second run while one still goes, after the page asked. */
  runRoutine: (id: string, force = false) => post<RunView>(`/api/routines/${id}/run`, force ? { force: true } : {}),
  /** Tareas (spec 6): the list, a new task (or one written again by Deshacer), a move or a mark, «Quitar». */
  async tasks(): Promise<TasksView> { return (await request('/api/tasks')).json(); },
  /** The done and discarded tasks the list did not load that match the search; `total` says how many. */
  async searchOldTasks(q: string, filters: TaskOldSearchFilters = {}, signal?: AbortSignal): Promise<TaskOldMatchesView> {
    const p = new URLSearchParams({ q });
    if (filters.stage && filters.stage !== 'all') p.set('stage', filters.stage);
    if (filters.project && filters.project !== 'all') p.set('project', filters.project);
    if (filters.when && filters.when !== 'all') p.set('when', filters.when);
    return (await request(`/api/tasks/search?${p.toString()}`, { signal })).json();
  },
  async task(id: string): Promise<import('../../../src/shared/tasks.ts').TaskDetailView> { return (await request(`/api/tasks/${encodeURIComponent(id)}`)).json(); },
  /** What one `edited` event kept of the title, brief and criteria, read when the person opens it. */
  async taskEditChange(id: string, eventId: string): Promise<import('../../../src/shared/tasks.ts').TaskEditChangeView> { return (await request(`/api/tasks/${encodeURIComponent(id)}/events/${encodeURIComponent(eventId)}`)).json(); },
  /** «Exportar a Word»: the task as Markdown converted by Battuta's existing Word writer, in the page's time zone. */
  async exportTaskWord(id: string, lang: 'es' | 'en', timeZone: string): Promise<Blob> {
    const tz = timeZone ? `&tz=${encodeURIComponent(timeZone)}` : '';
    return (await request(`/api/tasks/${encodeURIComponent(id)}/export?to=docx&lang=${lang}${tz}`)).blob();
  },
  addTask: (text: string, again?: { group?: TaskGroup; done?: boolean; project?: string | null; brief?: string | null; criteria?: string | null; assistant?: string | null; model?: string | null }) => post<TaskView>('/api/tasks', { text, ...again }),
  addSlice: (id: string, slice: { text: string; group?: TaskGroup; brief?: string | null; criteria?: string | null; assistant?: string | null; model?: string | null }) => post<TaskSliceAddedView>(`/api/tasks/${encodeURIComponent(id)}/slices`, slice),
  changeTask: (id: string, change: { text?: string; group?: TaskGroup; done?: boolean; project?: string | null; brief?: string | null; criteria?: string | null; assistant?: string | null; model?: string | null; before?: import('../../../src/shared/tasks.ts').TaskEditBefore }) => post<TaskView>(`/api/tasks/${encodeURIComponent(id)}`, change),
  startTask: (id: string, o: { project: string; assistant?: string | null; model?: string | null; key?: string }) => post<TaskView>(`/api/tasks/${encodeURIComponent(id)}/start`, o),
  deliverTask: (id: string, o: { summary?: string; files?: { path: string; name?: string; caption?: string }[] } = {}) => post<TaskView>(`/api/tasks/${encodeURIComponent(id)}/deliver`, o),
  acceptTask: (id: string) => post<TaskView>(`/api/tasks/${encodeURIComponent(id)}/accept`, {}),
  changesTask: (id: string, note: string) => post<TaskView>(`/api/tasks/${encodeURIComponent(id)}/changes`, { note }),
  continueTask: (id: string) => post<TaskView>(`/api/tasks/${encodeURIComponent(id)}/continue`, {}),
  discardTask: (id: string) => post<TaskView>(`/api/tasks/${encodeURIComponent(id)}/discard`, {}),
  reopenTask: (id: string) => post<TaskView>(`/api/tasks/${encodeURIComponent(id)}/reopen`, {}),
  removeTask: (id: string) => post(`/api/tasks/${encodeURIComponent(id)}/remove`),
  restoreTask: (id: string) => post<TaskRestoreView>(`/api/tasks/${encodeURIComponent(id)}/restore`, {}),
  /** What a session proposed; the person accepts it (with edits), or discards it. */
  async taskProposals(): Promise<TaskProposalView[]> { return (await request('/api/tasks/proposals')).json(); },
  acceptTaskProposal: (id: string, edit: { text?: string; brief?: string | null; criteria?: string | null; project?: string | null; group?: TaskGroup } = {}) => post<TaskView | { removed: boolean; task: TaskView | null }>(`/api/tasks/proposals/${encodeURIComponent(id)}/accept`, edit),
  discardTaskProposal: (id: string) => post(`/api/tasks/proposals/${encodeURIComponent(id)}/discard`, {}),
  /** Recetas. */
  recipes: {
    async view(): Promise<RecipesView> { return (await request('/api/recipes')).json(); },
    launch: (body: RecipeLaunch) => post<{ sessionId: string }>('/api/recipes/launch', body),
    setModelMayUse: (name: string, on: boolean) => post('/api/recipes/model-invocation', { name, on }),
    copyToOwn: (layer: string, name: string) => post('/api/recipes/copy', { layer, name }), keepMine: (name: string) => post('/api/recipes/keep-mine', { name }),
    routineValues: (routineId: string, fill: { values?: Record<string, string>; attachments?: { path: string; folder: boolean }[]; indications?: string }) => post(`/api/recipes/routines/${routineId}`, fill),
  },
  /** `waiting`: the cases a flow routine's delete was told wait; the server closes them with that number. */
  removeRoutine: (id: string, waiting?: number) => post<{ closed?: number } | void>(`/api/routines/${id}/remove`, waiting === undefined ? {} : { waiting }),
  restoreRoutine: (id: string) => post(`/api/routines/${id}/restore`),
  /** The coordinator's cap (spec 6): what each one counts, and «Seguir». */
  coordination: {
    async view(): Promise<Record<string, { sent: number; max: number; reached: boolean }>> { return (await request('/api/coordination')).json(); },
    continue: (id: string) => post(`/api/coordination/${id}/continue`, {}),
  },
  /** propose_session (spec 6): the waiting ones, «Lanzar» and «Descartar». */
  sessionProposals: {
    async list(): Promise<SessionProposalView[]> { return (await request('/api/session-proposals')).json(); },
    accept: (pid: string, choice: { permissionMode: string; model?: string; effort?: string; ultracode?: boolean; worktree?: string; assistant?: string; folderTrust?: 'without' }) => post<{ sessionId: string }>(`/api/session-proposals/${pid}/accept`, choice),
    discard: (pid: string) => post(`/api/session-proposals/${pid}/discard`, {}),
  },
  acceptProposal: (pid: string, choice: AcceptChoice = {}) => post<RoutineView>(`/api/routines/proposals/${pid}/accept`, choice),
  /** «Probar ahora una vez»: tried in the «Automatizar» tab of the session that proposed it. */
  tryProposal: (pid: string, b: AcceptChoice & { replace?: true; folderTrust?: 'without' } = {}) => post<{ sessionId: string; trialId: string }>(`/api/routines/proposals/${pid}/try`, b),
  discardProposal: (pid: string) => post(`/api/routines/proposals/${pid}/discard`),
  runSeen: (runId: string, seen: boolean) => post(`/api/runs/${runId}/seen`, { seen }),
  /** A script routine whose code changed (spec 6): its code as it is now, and «Permitir» with the print shown. */
  async routineCode(id: string): Promise<RoutineCodeView> { return (await request(`/api/routines/${id}/code`)).json(); },
  approveRoutineCode: (id: string, print: string) => post(`/api/routines/${id}/code`, { print }),
  /** «Para luego» of a run in «Para ver»; `false` is «Ya está». */
  runLater: (runId: string, later: boolean) => post(`/api/runs/${runId}/later`, { later }), fixRun: (runId: string, sessionId: string) => post(`/api/runs/${runId}/fix`, { sessionId }),
  async runLog(runId: string): Promise<{ text: string; truncated: boolean }> { return (await request(`/api/runs/${runId}/log`)).json(); },
  schedule: (sessionId: string, text: string, at: number) => post<ScheduledView>('/api/scheduled', { sessionId, text, at }),
  editScheduled: (id: string, change: { text?: string; at?: number }) => post(`/api/scheduled/${id}`, change),
  sendScheduled: (id: string) => post(`/api/scheduled/${id}/send`),
  cancelScheduled: (id: string) => post(`/api/scheduled/${id}/cancel`),
  restoreScheduled: (id: string) => post(`/api/scheduled/${id}/restore`),
  /** The projects left out for being in a forbidden place: the quiet «Oculto» line. */
  async forbiddenProjects(): Promise<ForbiddenProjectsView> { return (await request('/api/projects/forbidden')).json(); },
  /** Folders with sessions that are no project: the home and other system folders. */
  async looseFolders(): Promise<LooseFolderView[]> { return (await request('/api/projects/loose')).json(); },
  /** «Borrar el proyecto…»: what it would lose, and the delete with the name as typed. */
  async deleteProjectPlan(pid: string): Promise<DeletePlanView> { return (await request(`/api/projects/${pid}/delete-plan`)).json(); },
  deleteProject: (pid: string, confirm: string, fingerprint: string) => post<DeleteDoneView>(`/api/projects/${pid}/delete`, { confirm, fingerprint }),
  /** The folder browser of «Carpeta de este equipo»: one folder's folders, and its files when a picker takes one; null, the projects folder. */
  async browseFolders(path: string | null, hidden = false, files = false): Promise<FolderListingView> {
    const q = new URLSearchParams();
    if (path) q.set('path', path);
    if (hidden) q.set('hidden', '1');
    if (files) q.set('files', '1');
    const qs = q.toString();
    return (await request(`/api/projects/browse${qs ? `?${qs}` : ''}`)).json();
  },
};
