import { join, resolve, sep } from 'node:path';
import type { SessionRecord } from '../sessions-file.ts';
import type { BackupsView, StoreKeeper } from '../../shared/project-erase.ts';
import { eraseHistoryOf } from '../../system/history-erase.ts';
import { scrubLogs } from '../../system/log-scrub.ts';
import { backupsHolding } from './backups.ts';
import { insideProjectsIn, projectFolderReal, removeProjectFolder } from '../../system/project-erase-folder.ts';
import { sessionKeptEraser, type SessionKeptWiring, type TrashEntryLike } from './session.ts';
import type { JournalSession, ProjectErase, ProjectSessionRef } from './types.ts';

/**
 * Erasing a project for good, from each owner of what Battuta keeps of it: the sessions and each
 * one's assistant (the register), Entregables, Historial, the trash, the projects' list, the rules
 * and grants of the folder, Uso, Battuta's own logs and the conversations' index.
 */

const under = (p: string, folder: string) => { const a = resolve(p); const b = resolve(folder); return a === b || a.startsWith(b + sep); };

export interface ProjectEraseWiring extends SessionKeptWiring {
  sessions: {
    list(): { id: string; name: string; projectPath: string; cwd: string; status: string; state: string; assistant: string }[];
    close(id: string): Promise<void>;
    erase(id: string): Promise<string[]>;
    assistantSessionOf(id: string): string | null;
  };
  externalLive: () => Promise<{ id: string; name: string; cwd: string }[]>;
  assistants: SessionKeptWiring['assistants'] & { eraseFolder(path: string): Promise<string[]>; keepsApart(): string[] };
  deliverables: { eraseProject(projectPath: string): Promise<{ folder: string | null }> };
  projects: { drop(path: string): Promise<void> };
  rules: { list(): { id: string; projectPath: string }[]; remove(id: string): Promise<unknown> };
  access: { clear(where: (g: { project?: string }) => boolean): Promise<number> };
  folderTrust: { remove(folder: string): Promise<void> };
  usage: { forgetProject(path: string): Promise<void> };
  chatLog: { remove(id: string): Promise<void> };
  indexPass: () => void;
  /** The folder the projects erased this way live in: no other folder is ever erased. */
  projectsIn: () => string;
  backups: { copies(): Promise<{ name: string; at: number }[]>; status(): { daily: boolean; hour: number; minute: number; keepDaily: number; keepWeekly: number } } | null;
  store: StoreKeeper;
}

/** An id the logs and the trash may be searched by: long enough, and with a digit, never to be an ordinary word. */
const ID = /^(?=[A-Za-z-]*[0-9])[A-Za-z0-9-]{8,80}$/;

/**
 * Nothing outside `projectsIn` is ever touched, whoever asks (an app's journal says what to erase):
 * a folder that is not one of its projects, a session of another project, or an id that could be an
 * ordinary word erases nothing.
 */
export function projectEraser(d: ProjectEraseWiring): ProjectErase {
  const ours = (p: string) => insideProjectsIn(d.projectsIn(), p);
  // An entry of the trash found by a session's id: only one that was of a project in this folder.
  const entryOurs = (e: TrashEntryLike) => {
    const r = (e.record ?? {}) as { projectPath?: unknown; cwd?: unknown };
    return (!!e.root && ours(e.root)) || (typeof r.projectPath === 'string' && ours(r.projectPath)) || (typeof r.cwd === 'string' && ours(r.cwd));
  };
  const kept = sessionKeptEraser({ ...d, trash: { eraseWhere: (match) => d.trash.eraseWhere((e) => match(e) && entryOurs(e)) } });
  const sessionOf = (id: string) => d.sessions.list().find((s) => s.id === id);
  const oursSession = (s: { projectPath: string; cwd: string }) => ours(s.projectPath) || ours(s.cwd);
  return {
    sessions: (projectPath): ProjectSessionRef[] => (!ours(projectPath) ? [] : d.sessions.list().filter((s) => s.projectPath === projectPath || under(s.cwd, projectPath)).map((s) => ({
      id: s.id, name: s.name, open: s.status === 'open', working: s.state === 'running' || s.state === 'requires_action' || s.state === 'starting',
      assistant: s.assistant, assistantSessionId: d.sessions.assistantSessionOf(s.id), cwd: s.cwd,
    }))),
    aliveOutside: async (projectPath) => (!ours(projectPath) ? [] : (await d.externalLive().catch(() => [])).filter((x) => under(x.cwd, projectPath)).map((x) => ({ id: x.id, name: x.name }))),
    close: async (id) => {
      const s = sessionOf(id);
      if (s && !oursSession(s)) throw new Error('the session is not of a project in this folder');
      await d.sessions.close(id);
    },
    // Battuta's own: the record and everything of it, through the sessions. One Battuta already forgot
    // (a stop in the middle): what its assistant and Battuta still keep of it, from the journal.
    eraseSession: async (s: JournalSession) => {
      const now = sessionOf(s.id);
      if (now) return oursSession(now) ? d.sessions.erase(s.id) : ['battuta:outside'];
      if (!ours(s.cwd)) return ['battuta:outside'];
      const left = await kept({ id: s.id, assistant: s.assistant as SessionRecord['assistant'], assistantSessionId: s.assistantSessionId ?? undefined, cwd: s.cwd });
      await d.chatLog.remove(s.id).catch(() => { left.push('battuta:chat'); });
      return left;
    },
    checkFolder: (path) => projectFolderReal(d.projectsIn(), path),
    eraseFolder: async (paths, sessionIds, tag) => {
      for (const p of paths) if (!(await projectFolderReal(d.projectsIn(), p))) return ['battuta:folder-check'];
      const left: string[] = [];
      const gone = async (what: string, run: () => Promise<unknown>) => { try { if ((await run()) === false) left.push(`battuta:${what}`); } catch { left.push(`battuta:${what}`); } };
      // A session Battuta knows of another project is never this folder's.
      const ids = new Set(sessionIds.filter((id) => ID.test(id) && (() => { const s = sessionOf(id); return !s || oursSession(s); })()));
      const underAny = (p: string) => paths.some((f) => under(p, f));
      const copies: string[] = [];
      // Each way the folder is written (as Battuta keeps it, as it really is): each owner by both.
      for (const path of paths) {
        left.push(...await d.assistants.eraseFolder(path));
        await gone('deliverables', async () => { const f = (await d.deliverables.eraseProject(path)).folder; if (f) copies.push(join(d.battutaHome, 'deliverables', f)); });
        await gone('history', () => eraseHistoryOf(join(d.battutaHome, 'history'), path));
        await gone('projects', () => d.projects.drop(resolve(path)));
        await gone('trust', () => d.folderTrust.remove(path));
        await gone('usage', () => d.usage.forgetProject(path));
      }
      await gone('trash', () => d.trash.eraseWhere((e) => (ids.has(e.sessionId) && entryOurs(e)) || (!!e.root && underAny(e.root))
        || e.moved.some((m) => underAny(m.from) || copies.some((c) => under(m.from, c)))
        || (typeof (e.record as { projectPath?: unknown } | null)?.projectPath === 'string' && underAny((e.record as { projectPath: string }).projectPath))));
      await gone('rules', async () => { for (const r of d.rules.list()) if (underAny(r.projectPath)) await d.rules.remove(r.id); });
      await gone('grants', () => d.access.clear((g) => !!g.project && underAny(g.project)));
      left.push(...await scrubLogs(d.battutaHome, [...paths, ...(ID.test(tag) ? [tag] : []), ...ids]));
      // The conversations' index drops what is no longer on disk on its next pass: run it now.
      d.indexPass();
      return [...new Set(left)];
    },
    removeFolder: (path) => removeProjectFolder(d.projectsIn(), path),
    keepsApart: () => d.assistants.keepsApart(),
    backups: async (): Promise<BackupsView> => {
      if (d.store === 'admin') return { kind: 'admin' };
      if (!d.backups) return { kind: 'none' };
      return backupsHolding(await d.backups.copies().catch(() => []), d.backups.status(), Date.now(), d.store);
    },
  };
}
