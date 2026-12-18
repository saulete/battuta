import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { dictionaries } from '../src/shared/i18n/t.ts';

/**
 * Ajustes › Sesiones coordinadoras: the words of the glossary (coordinadora, ayudantes; never hijas
 * or nietas), the cap's help said once, and the depth as «Ayudantes de ayudantes: sí / no» (yes is 3).
 */
let team = { defaultOn: false, childrenPerSession: 3, openChildren: 6, depth: 2 };
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/settings/general': { language: 'es', theme: 'light', cloneDir: '/w/Projects', dataDir: '/w/data', autostart: false, coordinatorCap: 30 },
  'GET /api/settings/team': () => team,
  'POST /api/settings/team': (c: { body: unknown }) => { team = { ...team, ...(c.body as object) }; return team; },
});
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Coordination } = await import('../web/src/screens/SettingsCoordination.tsx');
const box = document.createElement('div');
document.body.append(box);
const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };

for (const lang of ['es', 'en'] as const) {
  test(`${lang}: helpers, the help once, and «Ayudantes de ayudantes» as yes or no`, async () => {
    team = { defaultOn: false, childrenPerSession: 3, openChildren: 6, depth: 2 };
    appState.value = stateOf({ lang });
    const tr = t.value;
    await act(async () => { render(null, box); });
    await act(async () => { render(h(Coordination, {}), box); });
    await rounds();
    const shown = text(box);
    assert.doesNotMatch(shown, /hija|nieta|daughter/i, 'the glossary word, not the old one');
    assert.equal(shown.split(tr('settings.capHint')).length - 1, 1, 'the help is said once');
    const group = box.querySelector<HTMLElement>(`[role="radiogroup"][aria-label="${tr('team.settings.depth')}"]`)!;
    assert.ok(group, 'the depth is a yes / no choice, named');
    const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    assert.deepEqual(radios.map((r) => text(r)), [tr('team.settings.depthYes'), tr('team.settings.depthNo')]);
    assert.equal(radios.find((r) => r.getAttribute('aria-checked') === 'true'), radios[1], 'depth 2 reads «No»');
    await act(async () => { radios[0]!.click(); });
    const save = [...box.querySelectorAll<HTMLButtonElement>('button')].filter((b) => text(b) === tr('status.save')).at(-1)!;
    await act(async () => { save.click(); });
    await rounds();
    assert.deepEqual(server.to('POST /api/settings/team').at(-1)?.body, { childrenPerSession: 3, openChildren: 6, depth: 3 }, '«Sí» saves 3');
    // And back: «No» sends 2, now that 3 is the saved one.
    assert.equal(radios[0]!.getAttribute('aria-checked'), 'true', '«Sí» reads as the saved choice');
    await act(async () => { radios[1]!.click(); });
    await act(async () => { save.click(); });
    await rounds();
    assert.deepEqual(server.to('POST /api/settings/team').at(-1)?.body, { childrenPerSession: 3, openChildren: 6, depth: 2 }, '«No» saves 2');
    assert.equal(team.depth, 2, 'the server has it');
  });
}

test('no text of Ajustes or of the coordination says hijas, nietas or daughters', () => {
  const walk = (node: unknown): string[] => typeof node === 'string' ? [node] : node && typeof node === 'object' ? Object.values(node).flatMap(walk) : [];
  for (const lang of ['es', 'en'] as const) {
    const d = dictionaries[lang] as unknown as Record<string, unknown>;
    for (const theme of ['settings', 'team']) assert.deepEqual(walk(d[theme]).filter((x) => /\bhijas?\b|\bnietas?\b|daughters?/i.test(x)), [], `${lang}: ${theme}`);
  }
});
