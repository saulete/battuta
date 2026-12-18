import { sendJson, type Route } from '../http.ts';
import { DefaultsSchema, type Settings } from '../../core/prefs.ts';
import { ASSISTANTS, can, type AssistantId } from '../../shared/assistants.ts';
import type { Defaults, DefaultsByAssistant } from '../../shared/api.ts';
import { levelsView } from '../../core/levels/index.ts';
import { levelsRoutes } from './levels.ts';
import type { ContextLimitView } from '../../shared/context-limit.ts';

export interface DefaultsRouteDeps {
  /** The person's settings, changed in place; `save` writes them. */
  settings: Settings;
  /** Writes settings.json; the route waits for it before answering. */
  save: () => Promise<void>;
  /** The reference the menus know: a dead Claude variant becomes the alias that answers. */
  canonicalModel: (ref: string) => string;
  /** Whether that assistant serves that model: the old global fields touch only those entries. */
  assistantServes: (ref: string, assistant: AssistantId) => boolean;
  /** The configured catalogues, for the level suggestions in the same view. */
  catalogs?: () => readonly string[];
  /** Sessions in bypass go to Manual when the permission is turned off. */
  dropBypass: () => Promise<void>;
  /** The page's other tabs and devices hear the new view. */
  publish: (view: Defaults) => void;
  /** The start-up readiness may depend on the default model. */
  refreshStartup: () => void;
}

/** Ajustes › Modelos and Permisos (spec 6): what new sessions start with, as the page reads it. */
export function defaultsView(settings: Settings, canonicalModel: (ref: string) => string, catalogs: readonly string[] = [], serves?: (ref: string, assistant: AssistantId) => boolean): Defaults & ContextLimitView {
  const by = settings.defaults.byAssistant;
  const byAssistant: Record<string, DefaultsByAssistant> | undefined = by
    ? Object.fromEntries(Object.entries(by).map(([assistant, e]) => [assistant, { model: e.model ?? null, effort: e.effort ?? null, ultracode: e.ultracode === true }]))
    : undefined;
  return {
    model: settings.defaults.model ?? null,
    effort: settings.defaults.effort ?? null,
    ultracode: settings.defaults.ultracode,
    permissionMode: settings.defaults.permissionMode,
    allowBypass: settings.defaults.allowBypass,
    ...(byAssistant ? { byAssistant } : {}),
    levels: levelsView(settings, canonicalModel, catalogs, serves),
    // «Tamaño máximo de conversación» (spec 6): absent is no limit, as before.
    contextLimit: settings.defaults.contextLimit ?? null,
    // A favourite saved with a dead Claude variant is read as the alias that answers.
    favorites: [...new Set(settings.favorites.map(canonicalModel))],
  };
}

/** Ajustes › Modelos and Permisos (spec 6): the view, and the changes to what new sessions start with. */
export function defaultsRoutes(d: DefaultsRouteDeps): Route[] {
  const view = () => defaultsView(d.settings, d.canonicalModel, d.catalogs?.() ?? [], d.assistantServes);
  return [
    { method: 'GET', path: '/api/defaults', access: 'session', handler: ({ res }) => sendJson(res, 200, view()) },
    {
      method: 'POST', path: '/api/defaults', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(DefaultsSchema);
        const s = d.settings.defaults;
        const entries = () => (s.byAssistant ??= {});
        const serving = (ref: string | undefined): AssistantId[] => (ref ? ASSISTANTS.filter((a) => d.assistantServes(ref, a)) : []);
        // The old global fields are what Ajustes still sends: they touch only the assistants that
        // serve that model, and leave another assistant's own default as it is.
        if (b.model !== undefined) {
          const before = s.model;
          if (b.model === null) {
            delete s.model;
            for (const a of serving(before)) delete entries()[a];
          } else {
            s.model = b.model;
            for (const a of serving(b.model)) {
              const prev = entries()[a];
              const effort = prev?.effort !== undefined ? prev.effort : s.effort;
              const ultracode = prev?.ultracode ?? (can(a, 'ultracode') ? s.ultracode : false);
              entries()[a] = { ...(prev ?? {}), model: b.model, ...(effort ? { effort } : {}), ultracode };
              if (effort === null) delete entries()[a]!.effort;
            }
          }
        }
        if (b.effort !== undefined) {
          if (b.effort === null) delete s.effort; else s.effort = b.effort;
          const current = s.model;
          if (current) for (const a of serving(current)) {
            const prev = entries()[a];
            // That assistant's own default is another model: the global effort is not its effort.
            if (prev?.model && prev.model !== current) continue;
            const next = { ...(prev ?? {}), ...(prev?.model ? {} : { model: current }) };
            if (b.effort === null) delete next.effort; else next.effort = b.effort;
            entries()[a] = { ...next, ultracode: next.ultracode === true };
          }
        }
        if (b.ultracode !== undefined) {
          s.ultracode = b.ultracode;
          const current = s.model;
          if (current) for (const a of serving(current)) {
            if (!can(a, 'ultracode')) continue;
            const prev = entries()[a];
            entries()[a] = { ...(prev ?? {}), ...(prev?.model ? {} : { model: current }), ultracode: b.ultracode };
          }
        }
        if (b.permissionMode !== undefined) s.permissionMode = b.permissionMode;
        const wasAllowed = s.allowBypass;
        if (b.allowBypass !== undefined) s.allowBypass = b.allowBypass;
        // Without permission to skip them, new sessions cannot start skipping them either.
        if (!s.allowBypass && s.permissionMode === 'bypassPermissions') s.permissionMode = 'default';
        if (b.byAssistant !== undefined) {
          const map = (s.byAssistant ??= {});
          for (const [key, entry] of Object.entries(b.byAssistant)) {
            const assistant = key as (typeof ASSISTANTS)[number];
            const next = { ...(map[assistant] ?? {}) };
            if (entry.model !== undefined) { if (entry.model === null) delete next.model; else next.model = entry.model; }
            if (entry.effort !== undefined) { if (entry.effort === null) delete next.effort; else next.effort = entry.effort; }
            if (entry.ultracode !== undefined) next.ultracode = entry.ultracode;
            // An entry says this assistant has its own default, even when it is «none».
            map[assistant] = { ...next, ultracode: next.ultracode === true };
          }
        }
        // «Tamaño máximo de conversación»: null is no limit (spec 6); read again at each turn's end.
        if (b.contextLimit !== undefined) { if (b.contextLimit === null) delete s.contextLimit; else s.contextLimit = b.contextLimit; }
        // Saved as the references that exist, never with a dead Claude variant.
        if (b.favorites !== undefined) d.settings.favorites = [...new Set(b.favorites.map(d.canonicalModel))];
        await d.save();
        // …nor go on skipping them: the ones that were go to Manual now, live ones too.
        // Saved already: every page hears of it even if that step fails (each launch checks again).
        try { if (wasAllowed && !s.allowBypass) await d.dropBypass(); } finally { d.publish(view()); d.refreshStartup(); }
        sendJson(res, 200, view());
      },
    },
    ...levelsRoutes({ settings: d.settings, save: d.save, serves: d.assistantServes, canonicalModel: d.canonicalModel, ...(d.catalogs ? { catalogs: d.catalogs } : {}) }),
  ];
}
