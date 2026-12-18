import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * After «Crear» or «Guardar» in the «Automatizar» tab, the same for the three kinds (spec 6): the
 * person stays in the session; the notice says it was saved, with «Ver la rutina/receta/skill» to go
 * there only if they want, and «Deshacer» for a new routine.
 */
fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t } = await import('../web/src/store.ts');
const { toast, hideToast } = await import('../web/src/toast.ts');
const { announceSaved } = await import('../web/src/automation.ts');
appState.value = stateOf({ lang: 'es' });
const tr = () => t.value;

test('a saved routine, recipe or skill: a notice with «Ver …», and the page stays where it is', async () => {
  location.hash = '#/session/s1';
  const cases = [
    { kind: 'routine', view: 'builder.automate.view', saved: tr()('routines.new.created', { name: 'informe' }), undo: true },
    { kind: 'recipe', view: 'builder.automate.viewRecipe', saved: tr()('builder.automate.createdRecipe', { name: 'informe' }), undo: false },
    { kind: 'skill', view: 'builder.automate.viewSkill', saved: tr()('builder.automate.createdSkill', { name: 'informe' }), undo: false },
  ] as const;
  for (const c of cases) {
    let viewed = 0;
    // As the panels call it: a routine passes its «Deshacer»; a recipe or skill has none.
    announceSaved({ kind: c.kind, name: 'informe', change: false, view: () => { viewed++; }, ...(c.undo ? { undo: async () => {} } : {}) });
    const now = toast.value!;
    assert.equal(now.text, c.saved, c.kind);
    assert.equal(now.actions?.[0]?.label, tr()(c.view), `${c.kind}: «Ver …» first`);
    assert.equal(now.actions?.some((a) => a.label === tr()('builder.change.undo')), c.undo, `${c.kind}: «Deshacer» only for a new routine`);
    assert.equal(location.hash, '#/session/s1', `${c.kind}: still in the session`);
    assert.equal(viewed, 0, 'nothing opened by itself');
    await now.actions![0]!.run();
    assert.equal(viewed, 1, '«Ver …» opens it when pressed');
    hideToast(now.id);
  }
  // A change saved: «Guardado», no «Deshacer».
  announceSaved({ kind: 'routine', name: 'informe', change: true, view: () => {} });
  assert.equal(toast.value?.text, tr()('routines.editForm.saved'));
  assert.equal(toast.value?.actions?.length, 1);
});
