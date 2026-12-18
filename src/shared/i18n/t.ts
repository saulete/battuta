import esCommon from './messages/es/common.json' with { type: 'json' };
import esShell from './messages/es/shell.json' with { type: 'json' };
import esDesign from './messages/es/design.json' with { type: 'json' };
import esSessions from './messages/es/sessions.json' with { type: 'json' };
import esTasks from './messages/es/tasks.json' with { type: 'json' };
import esProjects from './messages/es/projects.json' with { type: 'json' };
import esFiles from './messages/es/files.json' with { type: 'json' };
import esMail from './messages/es/mail.json' with { type: 'json' };
import esAutomation from './messages/es/automation.json' with { type: 'json' };
import esLibrary from './messages/es/library.json' with { type: 'json' };
import esDeliverables from './messages/es/deliverables.json' with { type: 'json' };
import esSettings from './messages/es/settings.json' with { type: 'json' };
import esStatus from './messages/es/status.json' with { type: 'json' };
import esEngine from './messages/es/engine.json' with { type: 'json' };
import esFlows from './messages/es/flows.json' with { type: 'json' };
import esPages from './messages/es/pages.json' with { type: 'json' };
import esDashboards from './messages/es/dashboards.json' with { type: 'json' };
import enCommon from './messages/en/common.json' with { type: 'json' };
import enShell from './messages/en/shell.json' with { type: 'json' };
import enDesign from './messages/en/design.json' with { type: 'json' };
import enSessions from './messages/en/sessions.json' with { type: 'json' };
import enTasks from './messages/en/tasks.json' with { type: 'json' };
import enProjects from './messages/en/projects.json' with { type: 'json' };
import enFiles from './messages/en/files.json' with { type: 'json' };
import enMail from './messages/en/mail.json' with { type: 'json' };
import enAutomation from './messages/en/automation.json' with { type: 'json' };
import enLibrary from './messages/en/library.json' with { type: 'json' };
import enDeliverables from './messages/en/deliverables.json' with { type: 'json' };
import enSettings from './messages/en/settings.json' with { type: 'json' };
import enStatus from './messages/en/status.json' with { type: 'json' };
import enEngine from './messages/en/engine.json' with { type: 'json' };
import enFlows from './messages/en/flows.json' with { type: 'json' };
import enPages from './messages/en/pages.json' with { type: 'json' };
import enDashboards from './messages/en/dashboards.json' with { type: 'json' };

/**
 * The texts live in the chunks of `messages/<lang>/`, by theme; they are the only source, nothing
 * is generated. A key names its text wherever the text lives: `t('tasks.stage.backlog')` works
 * from any screen. A space that two chunks share would be lost in silence in the spread below,
 * so each one lives in one chunk (test/i18n.test.ts).
 */
const es = {
  ...esCommon,
  ...esShell,
  ...esDesign,
  ...esSessions,
  ...esTasks,
  ...esProjects,
  ...esFiles,
  ...esMail,
  ...esAutomation,
  ...esLibrary,
  ...esDeliverables,
  ...esSettings,
  ...esStatus,
  ...esEngine,
  ...esFlows,
  ...esPages,
  ...esDashboards,
};
const en = {
  ...enCommon,
  ...enShell,
  ...enDesign,
  ...enSessions,
  ...enTasks,
  ...enProjects,
  ...enFiles,
  ...enMail,
  ...enAutomation,
  ...enLibrary,
  ...enDeliverables,
  ...enSettings,
  ...enStatus,
  ...enEngine,
  ...enFlows,
  ...enPages,
  ...enDashboards,
};

export type Lang = 'es' | 'en';
export const LANGS: readonly Lang[] = ['es', 'en'];
export const dictionaries: Record<Lang, Record<string, unknown>> = { es, en };

/** The top-level keys an app added (core/apps), so another start in the same process may add them again. */
const appKeys = new Set<string>();

/**
 * An installed app's texts: its own top-level keys (each starts with its id), never one of the core's;
 * and its module's name and description in Ajustes › Módulos (`modules.name.<id>`, `modules.desc.<id>`),
 * from its manifest. Added at start, before anything is said.
 */
export function addAppTexts(id: string, lang: Lang, messages: Record<string, unknown>, module: { name: string; description: string }): void {
  const dict = dictionaries[lang];
  for (const [key, value] of Object.entries(messages)) {
    if (key in dict && !appKeys.has(key)) throw new Error(`app ${id}: the key «${key}» is one of Battuta's own`);
    appKeys.add(key);
    dict[key] = value;
  }
  const modules = dict.modules as { name: Record<string, string>; desc: Record<string, string> };
  modules.name[id] = module.name;
  modules.desc[id] = module.description;
}

type Leaves<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends Record<string, unknown> ? Leaves<T[K], `${P}${K}.`> : `${P}${K}`;
}[keyof T & string];
export type Key = Leaves<typeof en>;
export type T = (key: Key, vars?: Record<string, string | number>) => string;
/**
 * A key a data table names (the catalogue's own names, a project's imported fields): the language
 * files have it, but the type cannot see it. Only for strings that are keys, never for a person's text.
 */
export const catalogKey = (key: string): Key => key as never;

function lookup(dict: Record<string, unknown>, key: string): string | undefined {
  let node: unknown = dict;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

/** Returns a translator. Missing keys fall back to English, then to the key itself. */
export function makeT(lang: Lang): T {
  return (key, vars) => {
    const text = lookup(dictionaries[lang], key) ?? lookup(dictionaries.en, key) ?? key;
    return vars ? text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m)) : text;
  };
}

/** The first supported language among locale tags such as "es-ES", or null if none is. */
export function matchLang(candidates: readonly string[]): Lang | null {
  for (const c of candidates) {
    const base = c.toLowerCase().split(/[-_]/)[0];
    if ((LANGS as readonly string[]).includes(base ?? '')) return base as Lang;
  }
  return null;
}

/** Picks the first supported language from locale tags such as "es-ES"; English otherwise. */
export function pickLang(candidates: readonly string[]): Lang {
  return matchLang(candidates) ?? 'en';
}

/**
 * The language tags of an Accept-Language header, most wanted first. A weight of 0,
 * a malformed weight, an empty tag and `*` are dropped; equal weights keep the header's order.
 */
export function browserLangs(header: string | undefined): string[] {
  if (!header) return [];
  const tags: { tag: string; q: number; i: number }[] = [];
  header.split(',').forEach((part, i) => {
    const [rawTag, ...params] = part.split(';');
    const tag = (rawTag ?? '').trim();
    if (!tag || tag === '*' || !/^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(tag)) return;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*(.*)$/.exec(p);
      if (!m) continue;
      q = /^(0(\.\d{0,3})?|1(\.0{0,3})?)$/.test(m[1]!.trim()) ? Number(m[1]!.trim()) : -1;
    }
    if (q > 0) tags.push({ tag, q, i });
  });
  return tags.sort((a, b) => b.q - a.q || a.i - b.i).map((x) => x.tag);
}
