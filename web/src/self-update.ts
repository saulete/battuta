import { computed, signal } from '@preact/signals';
import { api } from './api.ts';
import type { SelfUpdateView, SelfUpdateWait } from '../../src/shared/api.ts';
import type { T } from '../../src/shared/i18n/t.ts';

/** Actualizar Battuta desde Battuta: what the server says, kept fresh by its events. */
export const selfUpdate = signal<SelfUpdateView | null>(null);
export const loadSelfUpdate = () => api.selfUpdate().then((v) => { selfUpdate.value = v; }, () => {});

/** The discreet notice (rail and Ajustes): there is something new in main, or in the folder. */
export const updateAvailable = computed(() => {
  const v = selfUpdate.value;
  return !!v?.enabled && !!v.target && v.phase === 'idle';
});

/** Nothing new in main, only what the folder already has and Battuta does not use yet. */
export const onlyUnapplied = computed(() => selfUpdate.value?.target?.behind === 0);

/** A failure the user has not looked at yet: the bar at the top says it once. */
export const updateFailed = computed(() => {
  const l = selfUpdate.value?.last;
  return !!l && !l.ok && !l.seen;
});

export const short = (sha: string) => sha.slice(0, 7);

export interface WaitGroup { key: string; line: string; asking: boolean }

/** One line per session or routine: «Arreglar el login · trabajando, tareas de fondo: 2». */
export function waitGroups(tr: T, list: SelfUpdateWait[]): WaitGroup[] {
  const groups = new Map<string, { name: string; parts: string[]; asking: boolean }>();
  for (const w of list) {
    const key = `${w.kind === 'routine' ? 'r' : 's'}:${w.id}`;
    const g = groups.get(key) ?? { name: w.kind === 'routine' ? tr('selfUpdate.routineName', { name: w.name }) : w.name, parts: [], asking: false };
    g.parts.push(tr(`selfUpdate.wait.${w.kind}`, { n: w.n }));
    g.asking ||= w.kind === 'asking';
    groups.set(key, g);
  }
  return [...groups].map(([key, g]) => ({ key, line: `${g.name} · ${g.parts.join(', ')}`, asking: g.asking }));
}
