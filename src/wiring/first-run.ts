import { HttpError } from '../server/http.ts';
import { writeSettings } from '../core/settings-file.ts';
import { findDemoTries } from '../system/demo-files.ts';
import { DemoError, type DemoProject } from '../core/demo-project.ts';
import { KIT_LAYER } from '../core/kit.ts';
import { DEMO_TRIES } from '../shared/demo-tries.ts';
import { ASSISTANT_MODEL_SOURCE, type AssistantId } from '../shared/assistants.ts';
import type { EventHub } from '../server/events.ts';
import type { FirstTimeRoutes } from '../server/routes/projects.ts';
import type { Settings } from '../core/prefs.ts';
import type { Projects } from '../core/projects.ts';
import type { Library } from '../core/library.ts';
import type { Modules } from '../core/modules.ts';
import type { Recipes } from '../core/recipes.ts';
import { firstStepsFor, type FirstStepsAdd, type FirstStepsAddSlice } from '../core/first-steps/index.ts';
import type { T } from '../shared/i18n/t.ts';
import type { DemoTryFound } from '../shared/demo-tries.ts';

export interface FirstRunDeps {
  settings: Settings;
  settingsFile: string;
  projects: Pick<Projects, 'scan'>;
  library: Pick<Library, 'view'>;
  demo: Pick<DemoProject, 'create' | 'answered' | 'view' | 'asks'>;
  hub: Pick<EventHub, 'publish' | 'subscribe'>;
  parent: string;
  parentHasContent: boolean;
  /** No assistant can work now: «Ahora no» rather than «listo» for the start-up step. */
  blocked: () => boolean;
  /** The assistants that can work now, the first one first. */
  ready: () => readonly string[];
  modules: Pick<Modules, 'view' | 'choose' | 'on'>;
  /** A server (a container, a public address, several people): its profile is asked of whoever installs it. */
  server: boolean;
  recipes: Pick<Recipes, 'launch'>;
  /** This person's data folder: the mark of the first steps lives there. */
  dataHome: string;
  /** Tareas' two doors, and the language of the moment, for the tasks «Primeros pasos» leaves. */
  add: FirstStepsAdd | null;
  addSlice: FirstStepsAddSlice | null;
  texts: () => T;
  /** The program «Probar gratis» downloads: its state now, and a look on disk for one already there. */
  program: { state: () => string | null; peek: () => Promise<void> };
  /** Tests only: what the demo's folder offers to try. */
  tries?: (folder: string) => Promise<DemoTryFound[]>;
}

/** The demo's first try: the minutes of a meeting, from its notes, through the Kit's recipe. */
const MINUTES = DEMO_TRIES.find((x) => x.id === 'minutes')!;

/** The assistant «Probar gratis» makes ready: the one with free models of its own. */
const TRY = (Object.keys(ASSISTANT_MODEL_SOURCE) as AssistantId[]).find((a) => ASSISTANT_MODEL_SOURCE[a]?.source === 'free');

type Answer = Awaited<ReturnType<FirstTimeRoutes['begin']>>;

/**
 * The first time on the server (spec 4, «La primera vez»): its one screen is answered at once by
 * «Empezar» or «Ahora no». The welcome, the start-up step («Prepara Battuta» of before) and this
 * person's demo question are saved together, and the demo is made when it was left checked; with an
 * assistant ready, its first try starts by itself, in «Aceptar ediciones», and the page opens it.
 * «Empezar» is that confirmation, and the screen says so under the button. On a desktop the profile is
 * Oficina without a question; on a server the profile question still comes after.
 *
 * While «Probar gratis» downloads, the order to start is kept in the settings (`firstRunOrder`): once
 * that assistant is ready, «Empezar» runs here by itself with it, whether the page is still open or
 * was reloaded. The download lives in this process: when it fails or stops, or Battuta starts again
 * without it and without its program, the order goes.
 */
export function firstRun(d: FirstRunDeps): FirstTimeRoutes {
  const { settings, settingsFile } = d;
  const firstSteps = firstStepsFor({ home: d.dataHome, add: d.add, addSlice: d.addSlice, modules: d.modules, t: d.texts });
  /** One «Empezar» at a time: the page's and the kept order's never both start a session. */
  let queue: Promise<unknown> = Promise.resolve();
  const one = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn);
    queue = next.then(() => {}, () => {});
    return next;
  };
  /** What the last «Empezar» answered: another tab, or the page after the kept order ran, gets the same. */
  let last: Answer | null = null;
  /** Saved as answered before answering: a page that closes right after still finds it done. */
  const save = async (change: () => void): Promise<void> => {
    const before = { firstTime: settings.firstTime, prepare: settings.prepare, firstRunOrder: settings.firstRunOrder };
    change();
    try { await writeSettings(settingsFile, settings); } catch (e) { Object.assign(settings, before); throw e; }
  };
  /** The demo, made or the one there; null when the place is someone else's folder (it is answered then). */
  const demoProject = async (): Promise<{ id: string; path: string } | null> => {
    try {
      return await d.demo.create();
    } catch (e) {
      if (!(e instanceof DemoError)) throw e;
      // There already (made before a stop that came before the answer was saved): answered now too.
      if (e.code === 'exists') { await d.demo.answered(); const v = await d.demo.view(); return v.projectId ? { id: v.projectId, path: v.path } : null; }
      if (e.code === 'foreign') { await d.demo.answered(); return null; }
      // Nothing answered: the screen says it could not and «Empezar» tries again.
      throw new HttpError(e.status, `demo-${e.code}`);
    }
  };
  /**
   * The minutes asked for in the demo, as a session of `assistant` in «Aceptar ediciones» (edits
   * inside its folder without asking, the same mode for every assistant). Null when it cannot start
   * (Recetas off, the notes gone, a launch that fails): the page lands in the demo, with «Prueba esto».
   */
  const startMinutes = async (path: string, assistant: AssistantId): Promise<string | null> => {
    if (!MINUTES.recipe || !d.modules.on('recipes')) return null;
    try {
      const file = (await (d.tries ?? findDemoTries)(path)).find((x) => x.id === MINUTES.id)?.files[0];
      if (!file) return null;
      const { sessionId } = await d.recipes.launch({ layer: KIT_LAYER, name: MINUTES.recipe.name, projectPath: path, attachments: { project: [file] }, permissionMode: 'acceptEdits', assistant });
      return sessionId;
    } catch (e) {
      console.error('first time: the demo\'s minutes did not start:', e instanceof Error ? e.message : e);
      return null;
    }
  };
  /** Where the page lands, with the modules as they are now (the page applies them at once). */
  const answer = async (made: { id: string } | null, session: string | null, demo: Answer['demo']): Promise<Answer> => {
    const list = await d.projects.scan();
    const space = list.find((p) => p.space && p.exists && !p.hidden)?.id ?? null;
    d.hub.publish('projects', list);
    return { land: made?.id ?? space, ...(session ? { session } : {}), demo, modules: d.modules.view() };
  };
  const begin = (o: { demo: boolean; try?: boolean }) => one(async () => {
    // Answered already (another tab, the kept order, or before a restart): the same landing, and
    // nothing started again.
    if (settings.firstTime !== 'pending') {
      if (last) return last;
      const v = await d.demo.view();
      return answer(v.projectId ? { id: v.projectId } : null, null, v.projectId ? 'made' : 'no');
    }
    const made = o.demo ? await demoProject() : (await d.demo.answered(), null);
    // On a desktop the profile is not asked: Oficina, and opening a folder with git offers the
    // developer tools (GitOffer). Before the welcome is saved: a stop in between shows the screen again.
    if (!d.server && d.modules.view().ask) await d.modules.choose('office');
    // The profile is known now on a desktop: the tasks of Mi Espacio take its words. On a server
    // they wait for the profile question, which comes after this screen.
    await firstSteps.settle();
    // «Probar gratis» starts the minutes with what it downloaded, never with another assistant ready.
    const assistant = (o.try ? TRY : d.ready()[0]) as AssistantId | undefined;
    // Saved before the minutes start: a retry, or a restart in between, never starts them twice.
    await save(() => {
      settings.firstTime = 'done';
      if (settings.prepare === 'pending') settings.prepare = d.blocked() ? 'skipped' : 'done';
      delete settings.firstRunOrder;
    });
    watch();
    const session = made && assistant && d.ready().includes(assistant) ? await startMinutes(made.path, assistant) : null;
    // Where the page lands once the profile question (on a server) is answered: the minutes'
    // session, the demo, or Mi Espacio.
    last = await answer(made, session, made ? 'made' : o.demo ? 'foreign' : 'no');
    d.hub.publish('settings', { firstTime: { ask: false, parent: d.parent, parentHasContent: d.parentHasContent, land: last }, prepare: false, demoProject: { ask: d.demo.asks() } });
    return last;
  });
  const fail = (e: unknown) => console.error('first time: the kept «Empezar» did not run:', e instanceof Error ? e.message : e);
  /** The kept order, once «Probar gratis» made its assistant ready: «Empezar» as the person left it. */
  const resume = (): void => {
    const order = settings.firstRunOrder;
    if (!order || settings.firstTime !== 'pending' || !TRY || !d.ready().includes(TRY)) return;
    void begin({ ...order, try: true }).catch(fail);
  };
  /** The order goes with the download: it failed, it stopped, or there is none and no program. */
  const drop = (): void => {
    if (!settings.firstRunOrder) return;
    void save(() => { delete settings.firstRunOrder; }).then(watch, fail);
  };
  /** Listened to only while an order is kept: the program's state and who is ready change with every `settings` that says it. */
  let stop: (() => void) | null = null;
  let seen: string | null = null;
  const watch = (): void => {
    if (settings.firstRunOrder && !stop) {
      seen = d.program.state();
      stop = d.hub.subscribe((e) => {
        if (e.type !== 'settings' || !('ready' in (e.data as object))) return;
        const now = d.program.state();
        const ended = seen === 'downloading' && (now === 'failed' || now === 'absent');
        seen = now;
        queueMicrotask(ended ? drop : resume);
      });
    } else if (!settings.firstRunOrder && stop) { stop(); stop = null; }
  };
  watch();
  // A mark left by a stop in the middle of the first run (Mi Espacio made, answer pending) creates
  // its tasks here if the profile is already known: the same call finds the claim and adds nothing.
  void firstSteps.settle();
  // At start, an order whose program is ready already runs; one left with neither a download nor a
  // program (Battuta stopped in the middle) goes.
  resume();
  if (settings.firstRunOrder) {
    void d.program.peek().catch(() => {}).then(() => {
      const st = d.program.state();
      if (st === 'ready' || st === 'downloading') resume(); else drop();
    });
  }
  return {
    ask: () => settings.firstTime === 'pending',
    parent: d.parent,
    parentHasContent: d.parentHasContent,
    done: () => save(() => { settings.firstTime = 'done'; }),
    spaceMade: async (space) => {
      // Only a new install: one that was already there has no welcome pending and gets no tasks.
      if (settings.firstTime === 'pending') await firstSteps.start(space);
    },
    settle: () => firstSteps.settle(),
    begin,
    order: async (demo) => {
      await save(() => { if (demo === null) delete settings.firstRunOrder; else settings.firstRunOrder = { demo }; });
      watch();
      // Ready already (the download had finished): it runs now.
      resume();
    },
    pendingOrder: () => settings.firstTime === 'pending' ? settings.firstRunOrder ?? null : null,
    found: async () => {
      const [list, view] = await Promise.all([d.projects.scan(), d.library.view().catch(() => null)]);
      const skills = (view?.layers ?? [])
        .filter((l) => l.kind === 'project' || l.kind === 'claude-user')
        .reduce((n, l) => n + l.pieces.filter((p) => p.kind === 'skill').length, 0);
      return { projects: list.filter((p) => p.exists && !p.hidden).length, skills };
    },
  };
}
