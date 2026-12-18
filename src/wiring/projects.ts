import { ActivityStore } from '../core/activity.ts';
import { Projects } from '../core/projects.ts';
import { transcriptFollower } from '../core/transcript-follow.ts';
import { transcriptToEvents } from '../engine/transcript.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import type { ConversationReader } from '../core/conversation-reader.ts';
import type { Paths } from '../system/paths.ts';
import type { Settings } from '../core/prefs.ts';
import type { SystemFolderOpts } from '../system/system-folders.ts';

export interface ProjectsDeps {
  /** The reader door, made once in wiring.ts and injected: nothing else builds it. */
  reader: ConversationReader;
  paths: Paths;
  settings: Settings;
  forbidden: string[];
  firstTimeParent: string;
  getLang: () => Lang;
  teamActivity: NonNullable<ConstructorParameters<typeof ActivityStore>[0]['extra']>;
  /** A server: the folder browser does not offer its system folders. */
  systemFolders?: SystemFolderOpts;
  /** Several people: the author for «Iniciar git». */
  gitEnv?: () => Record<string, string>;
}

export async function createProjects(d: ProjectsDeps) {
  const { reader } = d;
  const activity = new ActivityStore({ reader, extra: (id) => d.teamActivity(id) });
  const transcriptOf = (id: string) => reader.find(id);
  // «Nuevo» makes its folders where «Clonar» puts its clones, never in a forbidden place.
  const projects = new Projects({ reader, home: d.paths.battutaHome, place: { dir: () => d.settings.cloneDir ?? d.paths.cloneDir, forbidden: d.forbidden, home: d.paths.userHome }, forbidden: d.forbidden, demoName: () => makeT(d.getLang())('projects.demoName'), spaceName: () => makeT(d.getLang())('firstTime.spaceName'), demoParent: d.firstTimeParent, ...(d.systemFolders ? { systemFolders: d.systemFolders } : {}), ...(d.gitEnv ? { gitEnv: d.gitEnv } : {}) });
  await projects.load();
  // The first pass starts now, in the background: the page's first list waits for it only if it
  // comes before it ends (issue 117), never for a pass of its own.
  void projects.scan().catch((e: unknown) => console.error('projects: the first pass failed:', e));
  /** A session's chat from its transcript's last 4 MB; `truncated`: there is more before. */
  const historyRead = async (id: string) => {
    const c = await transcriptOf(id);
    if (!c) return { events: [], truncated: false };
    const { lines, truncated } = await reader.tail(c, 4 * 1024 * 1024);
    return { events: transcriptToEvents(lines), truncated };
  };
  const history = async (id: string) => (await historyRead(id)).events;
  /** The last `bytes` of an outside session's transcript, as events: Sesiones' tiles (issue 189). */
  const historyTail = async (id: string, bytes: number) => {
    const c = await transcriptOf(id);
    if (!c) return [];
    return transcriptToEvents((await reader.tail(c, bytes)).lines);
  };
  const transcriptSince = transcriptFollower(reader);
  return { reader, activity, transcriptOf, projects, historyRead, history, historyTail, transcriptSince };
}
