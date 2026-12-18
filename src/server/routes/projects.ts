import { z } from 'zod';
import { isAbsolute, resolve } from 'node:path';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { Projects } from '../../core/projects.ts';
import { DESCRIPTION_MAX } from '../../shared/api.ts';
import type { EventHub } from '../events.ts';
import { NewFolderError } from '../../system/new-folder.ts';
import { FOLDER_MAX } from '../../shared/folder-name.ts';
import { BrowseError } from '../../system/folder-browse.ts';
import { DeleteError, type ProjectDelete } from '../../core/project-delete.ts';
import { realOf } from '../../system/project-folder.ts';
import { personalFolder, systemFolder } from '../../system/system-folders.ts';
import type { FirstTimeFound, ProjectView } from '../../shared/api.ts';
import type { ModulesView } from '../../shared/modules.ts';

const AddSchema = z.object({ path: z.string().min(1).max(4096), origin: z.literal('chat').optional() });
const BrowsePath = z.string().max(4096);
/** `forgotten`: «Olvidar» a deleted project of «Quitados». */
const UpdateSchema = z.object({ name: z.string().max(200).optional(), hidden: z.boolean().optional(), starred: z.boolean().optional(), forgotten: z.literal(true).optional(), description: z.string().max(DESCRIPTION_MAX).optional() });
/** «Nuevo»: the name as typed; `folder`, the free one the page offered after a 409. */
const NewSchema = z.object({ name: z.string().min(1).max(200), folder: z.string().min(1).max(FOLDER_MAX).optional(), git: z.boolean().optional() });
/** The guided first time: Mi Espacio made, or skipped for now. */
const FirstTimeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), name: z.string().min(1).max(200), folder: z.string().min(1).max(FOLDER_MAX).optional(), parent: z.string().min(1).max(4096) }),
  z.object({ action: z.literal('skip') }),
  // Mi espacio, made without asking, in `my-space`; the guide stays until «Empezar» (skip).
  z.object({ action: z.literal('start') }),
  // «Empezar» or «Ahora no» on the first time's one screen: the welcome, the start-up step and the demo at once.
  // `try`: after «Probar gratis», whose assistant starts the minutes, never another one ready.
  z.object({ action: z.literal('begin'), demo: z.boolean(), try: z.boolean().optional() }),
  // «Descargar y empezar»: «Empezar» kept on the server until OpenCode is ready; `null` drops it.
  z.object({ action: z.literal('order'), demo: z.boolean().nullable() }),
]);

/** What the guided first time needs of the server: what was found, and marking it answered. */
export interface FirstTimeRoutes {
  /** Projects and skills Claude Code already has: said, never copied. */
  found: () => Promise<FirstTimeFound>;
  /** The question is answered (made or skipped): it is not asked again. */
  done: () => Promise<void>;
  /** Mi Espacio was made (or found) while the guide waits: its Primeros pasos, once, on a new install. */
  spaceMade: (space: string) => Promise<void>;
  /** The profile may be answered now: leave the tasks that were waiting for its words. */
  settle: () => Promise<void>;
  /**
   * «Empezar» (`demo`: its box left checked) or «Ahora no»: everything the screen asked, answered.
   * `land`: the project the page opens then (the demo, or Mi Espacio); `session`: the demo's first
   * try, started by itself, which the page opens instead; `demo`: what became of the demo.
   */
  begin: (o: { demo: boolean; try?: boolean }) => Promise<{ land: string | null; session?: string; demo: 'made' | 'foreign' | 'no'; modules: ModulesView }>;
  /** «Descargar y empezar»: «Empezar» kept until an assistant is ready (null: dropped, as on «Cancelar»). */
  order: (demo: boolean | null) => Promise<void>;
  /** The order kept while the screen waits, for a page that reloads in the middle. */
  pendingOrder: () => { demo: boolean } | null;
  /** Whether the guide is still waiting for its answer. */
  ask: () => boolean;
  /** Where Mi Espacio is proposed: `<home>/Battuta`, or `<home>/Battuta-workspace` (firstTimeParentOf). */
  parent: string;
  /** Whether that parent is already there with something in it: said in the state; the guide uses it all the same. */
  parentHasContent: boolean;
}

/** «Borrar el proyecto…»: the project's name, as typed, and the plan the person saw. */
const DeleteSchema = z.object({ confirm: z.string().max(400), fingerprint: z.string().min(1).max(100) });
/** The HTTP status of each reason a delete stopped (nothing was deleted); the rest, 409. */
const DELETE_STATUS: Record<string, number> = { 'not-found': 404, 'bad-confirm': 400, forbidden: 400, 'trash-unsaved': 507 };

/**
 * `vcs`: whether Control de versiones is on now, as the gate sees it (Modules.on). `remover`:
 * «Borrar el proyecto…»; `deleted` runs after one, whatever moved.
 */
export function projectRoutes(projects: Projects, hub: EventHub, o: { vcs?: () => boolean; remover?: ProjectDelete; deleted?: () => void; firstTime?: FirstTimeRoutes; sessions?: () => { projectPath: string; updatedAt: number }[]; userHome?: string } = {}): Route[] {
  const changed = async (list?: ProjectView[]) => hub.publish('projects', list ?? await projects.scan());
  const remover = o.remover;
  const firstTime = o.firstTime;
  /** The guide is still waiting: Mi Espacio's Primeros pasos are left once, before it is answered. */
  const spaceMade = async (space: string) => { if (firstTime?.ask()) await firstTime.spaceMade(space); };
  /** A delete that stopped: its reason and, for the system's Trash, what it said. */
  const refuse = (res: Parameters<typeof sendJson>[0], e: unknown) => {
    if (!(e instanceof DeleteError)) throw e;
    sendJson(res, DELETE_STATUS[e.code] ?? 409, { error: e.code, ...(e.detail ? { detail: e.detail } : {}), closed: e.closed });
  };
  /** A create that stopped: the same answers as «Nuevo» (a taken name carries the next free one). */
  const refuseNew = (res: Parameters<typeof sendJson>[0], e: unknown): void => {
    if (!(e instanceof NewFolderError)) throw e;
    if (e.code === 'exists') { sendJson(res, 409, { error: 'exists', suggestion: e.suggestion, existingPath: e.existingPath }); return; }
    if (e.code === 'bad-name') throw new HttpError(400, 'bad-name');
    if (e.code === 'forbidden') throw new HttpError(403, 'forbidden');
    throw new HttpError(409, 'bad-parent');
  };
  /** The guided first time creates one at a time: two in flight can never make two spaces. */
  let firstTimeQueue: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = firstTimeQueue.then(fn);
    firstTimeQueue = next.then(() => {}, () => {});
    return next;
  };
  // The guided first time: a new install only, before the profile question.
  const firstTimeRoutes: Route[] = !firstTime ? [] : [
    { method: 'GET', path: '/api/first-time/found', access: 'session', handler: async ({ res }) => sendJson(res, 200, await firstTime.found()) },
    {
      method: 'POST', path: '/api/first-time', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(FirstTimeSchema);
        const after = { ask: false, parent: firstTime.parent, parentHasContent: firstTime.parentHasContent };
        if (b.action === 'start') {
          const now = { ask: firstTime.ask(), parent: firstTime.parent, parentHasContent: firstTime.parentHasContent };
          let got: { there: ProjectView } | { removed: ProjectView } | { made: ProjectView };
          try {
            got = await oneAtATime(async () => {
              const there = (await projects.scan()).find((p) => p.space && p.exists) ?? null;
              if (there) return there.hidden ? { removed: there } : { there };
              return { made: await projects.makeSpace(firstTime.parent) };
            });
          } catch (e) {
            refuseNew(res, e);
            return;
          }
          if ('removed' in got) { sendJson(res, 409, { error: 'space-removed', project: got.removed }); return; }
          if ('made' in got) await changed();
          await spaceMade('made' in got ? got.made.path : got.there.path);
          sendJson(res, 'made' in got ? 201 : 200, { ...('made' in got ? got.made : got.there), firstTime: now });
          return;
        }
        if (b.action === 'begin') {
          sendJson(res, 200, await oneAtATime(() => firstTime.begin({ demo: b.demo, ...(b.try ? { try: true } : {}) })));
          return;
        }
        if (b.action === 'order') {
          await firstTime.order(b.demo);
          sendJson(res, 200, { order: firstTime.pendingOrder() });
          return;
        }
        if (b.action === 'skip') {
          await firstTime.done();
          hub.publish('settings', { firstTime: after });
          sendJson(res, 200, { firstTime: after });
          return;
        }
        let result: { existing: ProjectView } | { removed: ProjectView } | { made: Awaited<ReturnType<Projects['create']>> } | null = null;
        try {
          result = await oneAtATime(async () => {
            // One Mi Espacio, never a second: a double click, a retry after `done` failed, or a
            // guide already answered all end in the one that is there, marked done. One whose folder
            // was removed outside does not count: the guide can make it again.
            const there = (await projects.scan()).find((p) => p.space && p.exists) ?? null;
            if (there) {
              // Taken out of Battuta with «Quitar de Battuta»: the guide shows its «Devolver» card and
              // answers with the removed one, rather than restoring behind the form's back and
              // dropping the name, the folder and the parent just typed.
              if (there.hidden) return { removed: there };
              await firstTime.spaceMade(there.path);
              await firstTime.done();
              return { existing: there };
            }
            // Name and folder are checked first (inside `create`): a refused one never makes the parent.
            // The parent is made on a fresh install; a file or a link there is refused, never followed.
            return { made: await projects.create(b.name, { ...(b.folder ? { folder: b.folder } : {}), parent: b.parent, ensureParent: true, space: true }) };
          });
        } catch (e) {
          refuseNew(res, e);
          return;
        }
        if (result && 'removed' in result) {
          // Nothing was made and the guide stays unanswered: the page offers to bring the space back.
          sendJson(res, 409, { error: 'space-removed', project: result.removed });
          return;
        }
        if (result && 'existing' in result) {
          await changed();
          hub.publish('settings', { firstTime: after });
          sendJson(res, 409, { error: 'already-done', project: result.existing, firstTime: after });
          return;
        }
        if (!result || !('made' in result)) throw new Error('first time: no answer');
        const made = result.made;
        // The project in the list first, so the tasks can name it; then the tasks, while the guide
        // still waits; then the guide is answered.
        await changed();
        await spaceMade(made.project.path);
        // Saved as answered before answering: a page that closes right after still finds it made.
        await firstTime.done();
        hub.publish('settings', { firstTime: after });
        sendJson(res, 201, { ...made.project, gitInit: made.git, ...(made.gitDetail ? { gitDetail: made.gitDetail } : {}), firstTime: after });
      },
    },
  ];
  const deleteRoutes: Route[] = !remover ? [] : [
    {
      method: 'GET', path: '/api/projects/:pid/delete-plan', access: 'session',
      handler: async ({ res, params }) => {
        try { sendJson(res, 200, await remover.plan(params.pid!)); } catch (e) { refuse(res, e); }
      },
    },
    {
      method: 'POST', path: '/api/projects/:pid/delete', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(DeleteSchema);
        let done;
        try {
          done = await remover.delete(params.pid!, b.confirm, b.fingerprint);
        } catch (e) {
          refuse(res, e);
          return;
        } finally {
          o.deleted?.();
        }
        // Said first: a list that fails to go out afterwards never turns a done delete into a failure.
        sendJson(res, 200, done);
        await changed().catch((e: unknown) => console.error('projects:', e));
      },
    },
  ];
  return [
    ...firstTimeRoutes,
    ...deleteRoutes,
    // From the cached list at once, refreshed in the background (issue 117): never a request that waits for a whole pass.
    { method: 'GET', path: '/api/projects', access: 'session', handler: async ({ res }) => sendJson(res, 200, await projects.list()) },
    {
      method: 'POST', path: '/api/projects', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(AddSchema);
        // The chat's own offer: never a system folder or a personal one. The dialog that adds
        // by hand has no origin and may add Documents, the home folder or any other by hand.
        if (b.origin === 'chat') {
          if (!isAbsolute(b.path)) throw new HttpError(400, 'bad-folder');
          const abs = resolve(b.path);
          const real = (await realOf(abs)) || abs;
          // The home as given and as it really is (macOS's /var is /private/var): either spelling counts.
          const given = o.userHome;
          const realHome = given ? (await realOf(given)) || given : null;
          const homes = given && realHome ? [...new Set([given, realHome])] : [];
          if (systemFolder(real, { homes }) || personalFolder(real, { homes })) throw new HttpError(400, 'system-folder');
        }
        try {
          const p = await projects.add(b.path);
          await changed();
          sendJson(res, 201, p);
        } catch (e) {
          if (e instanceof Error && e.message === 'bad-folder') throw new HttpError(400, 'bad-folder');
          // A forbidden place (spec 6), or inside one.
          if (e instanceof Error && e.message === 'forbidden') throw new HttpError(400, 'forbidden');
          throw e;
        }
      },
    },
    // Before `/api/projects/:pid`: the first route that matches answers, and «new» fits `:pid`.
    { method: 'GET', path: '/api/projects/new', access: 'session', handler: async ({ res }) => sendJson(res, 200, await projects.newPlace({ git: o.vcs?.() ?? false })) },
    {
      // The folder browser of «Carpeta de este equipo» (spec 6): folders by name only.
      method: 'GET', path: '/api/projects/browse', access: 'session',
      handler: async ({ res, url }) => {
        const path = BrowsePath.safeParse(url.searchParams.get('path') ?? '');
        if (!path.success) throw new HttpError(400, 'bad-folder');
        try {
          sendJson(res, 200, await projects.browse(path.data || null, { hidden: url.searchParams.get('hidden') === '1', files: url.searchParams.get('files') === '1' }));
        } catch (e) {
          if (e instanceof BrowseError) throw new HttpError(400, e.code);
          throw e;
        }
      },
    },
    // The ones left out of the list for being in a forbidden place: their count and names, nothing to act on.
    { method: 'GET', path: '/api/projects/forbidden', access: 'session', handler: async ({ res }) => sendJson(res, 200, await projects.forbiddenOnes()) },
    // Sessions in the home or another system folder, no project's: «Fuera de proyecto».
    { method: 'GET', path: '/api/projects/loose', access: 'session', handler: async ({ res }) => sendJson(res, 200, await projects.looseOnes(o.sessions?.() ?? [])) },
    {
      // `git: true` needs Control de versiones: refused while it is off (the gate in wiring).
      method: 'POST', path: '/api/projects/new', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(NewSchema);
        try {
          const r = await projects.create(b.name, {
            git: !!b.git, ...(b.folder ? { folder: b.folder } : {}),
          });
          await changed();
          sendJson(res, 201, { ...r.project, gitInit: r.git, ...(r.gitDetail ? { gitDetail: r.gitDetail } : {}) });
        } catch (e) {
          refuseNew(res, e);
        }
      },
    },
    {
      // A project's description, on its own: the list of projects never carries it.
      method: 'GET', path: '/api/projects/:pid/description', access: 'session',
      handler: async ({ res, params }) => {
        const d = await projects.description(params.pid!);
        if (d === undefined) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { description: d });
      },
    },
    {
      method: 'POST', path: '/api/projects/:pid', access: 'session',
      handler: async ({ res, params, body }) => {
        let applied;
        try {
          applied = await projects.update(params.pid!, await body(UpdateSchema));
        } catch (e) {
          if (e instanceof Error && e.message === 'not-found') throw new HttpError(404, 'not-found');
          if (e instanceof Error && e.message === 'not-deleted') throw new HttpError(409, 'not-deleted');
          throw e;
        }
        // The list `update` already read: no second scan for a «Devolver».
        await changed(applied.list);
        sendEmpty(res, 204);
      },
    },
  ];
}
