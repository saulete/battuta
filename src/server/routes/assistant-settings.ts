import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';
import { turnOffProblem, type AssistantSettings, type FreeModelsView } from '../../core/assistant-settings.ts';
import type { AssistantBinary, BinaryState } from '../../system/assistant-binary.ts';
import type { OpencodeLevels, OpencodeModels } from '../../system/opencode-models.ts';
import type { SessionManager } from '../../core/sessions.ts';

/** What OpenCode's routes in Ajustes and Estado need (spec 5): its switch, its program, its free models. */
export interface OpencodeSettingsRouteDeps {
  /** Ajustes › OpenCode as the page reads it. */
  view: () => Promise<unknown>;
  /** Its switch: on for this person, and may be. */
  on: () => boolean;
  /** It may be turned on here. */
  available: () => boolean;
  /** Its program, where it may be turned on. */
  binary: AssistantBinary | null;
  /** The program's state as Estado shows it. */
  program: (st: BinaryState) => Promise<unknown>;
  models: OpencodeModels;
  levels: OpencodeLevels;
  freeModels: () => FreeModelsView;
  settings: AssistantSettings;
  /** Every open tab hears it turned on or off. */
  changed: () => void;
  refreshFreeList: () => Promise<void>;
  turnOn: (o?: { withFreeModels?: boolean }) => Promise<number>;
  turnOff: () => Promise<void>;
  /** The two switches change one after the other. */
  oneAtATime: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** What Claude Code's switch in Ajustes needs (spec 5). */
export interface ClaudeCodeSettingsRouteDeps {
  /** Ajustes › Claude Code as the page reads it. */
  view: () => unknown;
  /** Why it cannot be turned off now, or null. */
  offProblem: () => ReturnType<typeof turnOffProblem>;
  settings: AssistantSettings;
  sessions: Pick<SessionManager, 'assistantOff' | 'assistantBackOn'>;
  /** Every open tab hears it turned on or off. */
  changed: () => void;
  /** The two switches change one after the other. */
  oneAtATime: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** OpenCode in Ajustes and Estado (spec 5): its switch, its program, its free models and «Probar sin cuenta ni clave». */
export function opencodeSettingsRoutes(d: OpencodeSettingsRouteDeps): Route[] {
  return [
    // OpenCode in Ajustes: whether it is on for this person and may be, its program,
    // how many of its sessions run; and its free models (a server needs BATTUTA_OPENCODE_FREE_MODELS=allow).
    {
      method: 'GET', path: '/api/settings/opencode', access: 'session',
      handler: async ({ res }) => { sendJson(res, 200, await d.view()); },
    },
    // The names of OpenCode's free models, as OpenCode gave them last, with their date; null: none.
    // And the effort levels it gave for each model a session chose.
    {
      method: 'GET', path: '/api/assistants/opencode/models', access: 'session',
      handler: async ({ res }) => { sendJson(res, 200, { list: await d.models.read(), levels: await d.levels.view() }); },
    },
    // OpenCode's program for Estado: its state, and «Descargar ahora» (it is otherwise downloaded
    // by the first session). Never its path on disk.
    {
      method: 'GET', path: '/api/assistants/opencode/program', access: 'session',
      handler: async ({ res }) => {
        if (!d.binary) throw new HttpError(404, 'not-found');
        sendJson(res, 200, await d.program(d.binary.status()));
      },
    },
    {
      method: 'POST', path: '/api/assistants/opencode/program', access: 'session',
      handler: async ({ res }) => {
        if (!d.binary) throw new HttpError(404, 'not-found');
        // Downloaded only with OpenCode on: turning it on is the switch's, which asks first.
        if (!d.on()) throw new HttpError(409, 'opencode-off');
        void d.binary.ensure().catch(() => {});
        sendJson(res, 202, await d.program(d.binary.status()));
      },
    },
    {
      method: 'POST', path: '/api/settings/opencode', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(z.object({ on: z.boolean().optional(), freeModels: z.boolean().optional() }).strict().refine((x) => x.on !== undefined || x.freeModels !== undefined));
        if (b.freeModels !== undefined) {
          if (b.freeModels && !d.freeModels().allowed) throw new HttpError(403, 'free-models-not-allowed');
          await d.settings.setFreeModels(b.freeModels);
          d.changed();
          if (b.freeModels) void d.refreshFreeList();
        }
        let status = 200;
        if (b.on === true) {
          if (!d.available() || !d.binary) throw new HttpError(403, 'opencode-not-allowed');
          if (!d.on()) status = await d.turnOn();
        } else if (b.on === false) {
          await d.oneAtATime(async () => {
            // Never the last one on: with Claude Code turned off, OpenCode stays.
            const problem = turnOffProblem('opencode', { claudeOn: d.settings.claudeCodeChosen, opencodeOn: d.on(), opencodeReady: false });
            if (problem && d.on()) throw new HttpError(409, problem);
            await d.turnOff();
          });
        }
        sendJson(res, status, await d.view());
      },
    },
    // «Probar sin cuenta ni clave»: OpenCode and its free models on for this person in one step,
    // from the first start, Nueva sesión, Estado or Ajustes. Only where both may be on; the free models
    // only once the program is there (202 while it downloads; the page follows its state).
    {
      method: 'POST', path: '/api/assistants/opencode/try', access: 'session',
      handler: async ({ res, body }) => {
        await body(z.object({}).strict());
        if (!d.available() || !d.binary) throw new HttpError(403, 'opencode-not-allowed');
        if (!d.freeModels().allowed) throw new HttpError(403, 'free-models-not-allowed');
        let status = 200;
        // Already on with its program checked: only its free models. Otherwise (off, or on with its
        // program gone, as after an update that pins a new version) through the download first.
        if (d.on() && d.binary.status().state === 'ready') {
          if (!d.freeModels().on) { await d.settings.setFreeModels(true); d.changed(); void d.refreshFreeList(); }
        } else status = await d.turnOn({ withFreeModels: true });
        sendJson(res, status, await d.view());
      },
    },
  ];
}

/** Claude Code's switch in Ajustes (spec 5): its state, what turning it off would cut, and why it cannot be now. */
export function claudeCodeSettingsRoutes(d: ClaudeCodeSettingsRouteDeps): Route[] {
  return [
    {
      method: 'GET', path: '/api/settings/claude-code', access: 'session',
      handler: async ({ res }) => { sendJson(res, 200, d.view()); },
    },
    {
      method: 'POST', path: '/api/settings/claude-code', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(z.object({ on: z.boolean() }).strict());
        await d.oneAtATime(async () => {
          if (!b.on) {
            const problem = d.offProblem();
            if (problem) throw new HttpError(409, problem);
            if (d.settings.claudeCodeChosen) {
              await d.settings.setClaudeCodeOn(false);
              // As OpenCode off: a turn ends first, a card waiting goes, the sleeping ones wait.
              await d.sessions.assistantOff('claude-code');
            }
          } else if (!d.settings.claudeCodeChosen) {
            await d.settings.setClaudeCodeOn(true);
            // What waited in its sessions' queues goes now.
            d.sessions.assistantBackOn('claude-code');
          }
        });
        d.changed();
        sendJson(res, 200, d.view());
      },
    },
  ];
}
