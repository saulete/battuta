import type { AppsView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/**
 * Estado's lines on the apps of this installation (docs/spec.md, «Aplicaciones»): the ones that run,
 * and each that asks for whoever administers Battuta: an app that failed, a folder that was not
 * taken, an app this data folder had that is not installed, and an apps.json that cannot be read.
 * What the server says of each is technical: it goes in the line's technical detail.
 */
export interface AppLine { key: string; name: string; detail: string; tone: 'ok' | 'warn'; fix?: string; tech?: string }

type Tr = (key: Key, vars?: Record<string, string | number>) => string;

export function appsLines(v: AppsView | undefined, lang: 'es' | 'en', tr: Tr): AppLine[] {
  if (!v) return [];
  const out: AppLine[] = [];
  const ready = v.installed.filter((a) => a.state !== 'failed');
  if (ready.length) out.push({ key: 'apps', name: tr('status.apps'), detail: ready.map((a) => a.names[lang]).join(' · '), tone: 'ok' });
  for (const a of v.installed.filter((x) => x.state === 'failed')) {
    out.push({ key: `app-${a.id}`, name: a.names[lang], detail: tr('status.appFailed'), tone: 'warn', fix: tr('status.appFix'), ...(a.problem ? { tech: a.problem } : {}) });
  }
  for (const r of v.refused) out.push({ key: `app-refused-${r.folder}`, name: tr('status.apps'), detail: tr('status.appRefused', { folder: r.folder }), tone: 'warn', fix: tr('status.appFix'), tech: r.problem });
  for (const id of v.missing) out.push({ key: `app-missing-${id}`, name: id, detail: tr('status.appMissing'), tone: 'warn', fix: tr('status.appMissingFix') });
  if (v.record) out.push({ key: 'apps-record', name: tr('status.apps'), detail: tr('status.appsRecord'), tone: 'warn', fix: tr('status.appsRecordFix'), tech: v.record });
  return out;
}

/** How many of those ask for something: Estado's number and the bell's. */
export const appsWarnings = (v: AppsView | undefined): number => (v ? v.installed.filter((a) => a.state === 'failed').length + v.refused.length + v.missing.length + (v.record ? 1 : 0) : 0);
