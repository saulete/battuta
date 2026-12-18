import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
// What Ficheros and the event stream do with these is tested on them: test/files-panel.test.ts, test/web-events.test.ts.
import { toast, showToast, showToastActions, showToastLater, showNotice, hideToast, dropNotice, QUEUE_MAX } from '../web/src/toast.ts';

const now = () => toast.peek();
const microtasks = () => new Promise<void>((r) => queueMicrotask(r));
/** Closes what is on screen, as the × does, and lets the next one in. */
const close = async () => { toast.value = null; await microtasks(); };
/** Presses Deshacer, as the bar does: clears the toast, then runs it. */
const press = async () => { const t = toast.value!; toast.value = null; await t.undo?.(); await microtasks(); };
/** Nothing on screen and nothing waiting, between tests. */
const drain = async () => { dropNotice(); for (let i = 0; i < 20 && now(); i++) await close(); };

test('«recargado» never covers the Deshacer of «Quedarme con la suya»: it waits until that one goes', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let undone = false;
    showToast('Te has quedado con la suya', () => { undone = true; });
    showNotice('Recargado: la sesión lo cambió');
    assert.equal(now()?.text, 'Te has quedado con la suya', 'the Deshacer stays on screen');
    assert.ok(now()?.undo);
    await press();
    assert.equal(undone, true);
    assert.equal(now()?.text, 'Recargado: la sesión lo cambió');
    assert.equal(now()?.undo, undefined);

    // Not pressed: the notice comes when its 8 s are up.
    showToast('Te has quedado con la suya', () => {});
    showNotice('Recargado otra vez');
    mock.timers.tick(7999);
    assert.equal(now()?.text, 'Te has quedado con la suya');
    mock.timers.tick(1);
    await microtasks();
    assert.equal(now()?.text, 'Recargado otra vez');

    // Taken away (another file opened): the notice shows then.
    const id = showToast('Te has quedado con la suya', () => {});
    showNotice('Recargado');
    hideToast(id);
    await microtasks();
    assert.equal(now()?.text, 'Recargado');

    // With nothing to protect, it shows at once, like any toast.
    showToast('Guardado');
    showNotice('Recargado ya');
    assert.equal(now()?.text, 'Recargado ya');
  } finally {
    mock.timers.reset();
    await drain();
  }
});

test('a waiting notice that is dropped never shows, not even right after the Deshacer goes', async () => {
  try {
    let id = showToast('Te has quedado con la suya', () => {});
    showNotice('Recargado: acta.md');
    // Another file opens: the order is dropNotice, then the Deshacer goes.
    dropNotice();
    hideToast(id);
    await microtasks();
    assert.equal(now(), null);
    // Dropped in the instant between the Deshacer going and the notice showing: still never shown.
    id = showToast('Te has quedado con la suya', () => {});
    showNotice('Recargado: acta.md');
    hideToast(id);
    dropNotice();
    await microtasks();
    assert.equal(now(), null);
  } finally {
    await drain();
  }
});

test('the user\'s own toasts show at once; the Deshacer one covers comes back right after it', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const undone: string[] = [];
    // Two cards cleared in Te toca, one after the other: the screen says the second at once.
    showToast('Hecho: A', () => { undone.push('A'); });
    showToast('Hecho: B', () => { undone.push('B'); });
    assert.equal(now()?.text, 'Hecho: B', 'what the user just did is on screen');
    await press();
    assert.deepEqual(undone, ['B'], 'Deshacer undoes what the screen says');
    // A's Deshacer was not lost: it shows next, with its time again.
    assert.equal(now()?.text, 'Hecho: A');
    mock.timers.tick(7999);
    assert.equal(now()?.text, 'Hecho: A');
    mock.timers.tick(1);
    await microtasks();
    assert.equal(now(), null);

    // A plain toast («Copiado») over a Deshacer: it shows at once, and the Deshacer comes back after.
    showToast('Archivada', () => { undone.push('archived'); });
    showToast('Copiado');
    assert.equal(now()?.text, 'Copiado');
    mock.timers.tick(8000);
    await microtasks();
    assert.equal(now()?.text, 'Archivada');
    await press();
    assert.deepEqual(undone, ['B', 'archived']);
    assert.equal(now(), null);

    // Next steps are the user's too: they show at once and come back the same way, 15 s.
    showToastActions('Juntado con main', [{ label: 'Subir', run: () => {} }]);
    showToast('Copiado');
    await close();
    assert.equal(now()?.text, 'Juntado con main');
    mock.timers.tick(14_999);
    assert.equal(now()?.text, 'Juntado con main');
    mock.timers.tick(1);
    await microtasks();
    assert.equal(now(), null);
  } finally {
    mock.timers.reset();
    await drain();
  }
});

test('a Deshacer from the server waits behind the user\'s Deshacer, and shows with its own 8 s', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const undone: string[] = [];
    // «Reemplazar» on screen; the server says a worktree went to the trash, with its own Deshacer.
    showToast('Reemplazado', () => { undone.push('replace'); });
    const trashed = showToastLater('Worktree a la papelera', () => { undone.push('trash'); });
    assert.equal(now()?.text, 'Reemplazado', 'the Deshacer the user may be about to press stays');
    mock.timers.tick(8000);
    await microtasks();
    assert.equal(now()?.id, trashed);
    mock.timers.tick(7999);
    assert.equal(now()?.text, 'Worktree a la papelera');
    mock.timers.tick(1);
    await microtasks();
    assert.equal(now(), null);

    // Pressed: the waiting one shows right after; both work.
    showToast('Reemplazado', () => { undone.push('replace'); });
    showToastLater('Worktree a la papelera', () => { undone.push('trash'); });
    await press();
    assert.equal(now()?.text, 'Worktree a la papelera');
    await press();
    assert.deepEqual(undone, ['replace', 'trash']);
    assert.equal(now(), null);

    // Behind next steps too; with nothing to protect on screen, at once.
    showToastActions('Juntado con main', [{ label: 'Subir', run: () => {} }]);
    showToastLater('Worktree a la papelera', () => {});
    assert.equal(now()?.text, 'Juntado con main');
    await close();
    assert.equal(now()?.text, 'Worktree a la papelera');
    await close();
    showToast('Copiado');
    showToastLater('Worktree a la papelera', () => {});
    assert.equal(now()?.text, 'Worktree a la papelera');
  } finally {
    mock.timers.reset();
    await drain();
  }
});

test('the queue keeps the user\'s covered toast first, the server\'s last, a notice behind all, and at most three', async () => {
  try {
    showToast('Reemplazado', () => {});
    showToastLater('Worktree a la papelera', () => {});
    showNotice('Recargado: acta.md');
    showToast('Hecho: A', () => {});
    // On screen A; waiting «Reemplazado» (covered by the user), then the server's, then the notice.
    assert.equal(now()?.text, 'Hecho: A');
    await close();
    assert.equal(now()?.text, 'Reemplazado');
    await close();
    assert.equal(now()?.text, 'Worktree a la papelera');
    await close();
    assert.equal(now()?.text, 'Recargado: acta.md');
    await close();
    assert.equal(now(), null);

    // A waiting one taken away by its id never shows.
    showToast('Te has quedado con la suya', () => {});
    hideToast(showToastLater('Worktree a la papelera', () => {}));
    await close();
    assert.equal(now(), null);

    // The Deshacer pressed shows its own plain toast: the waiting one comes once that goes.
    showToast('Reemplazado', () => { showToast('Restaurado'); });
    showToastLater('Worktree a la papelera', () => {});
    await press();
    assert.equal(now()?.text, 'Restaurado');
    await close();
    assert.equal(now()?.text, 'Worktree a la papelera');
    await close();

    // Bounded: five in a row leave the last on screen and the three before it waiting; the oldest goes.
    assert.equal(QUEUE_MAX, 3);
    for (const x of ['1', '2', '3', '4', '5']) showToast(`Hecho: ${x}`, () => {});
    const seen: string[] = [];
    while (now()) { seen.push(now()!.text); await close(); }
    assert.deepEqual(seen, ['Hecho: 5', 'Hecho: 4', 'Hecho: 3', 'Hecho: 2']);
  } finally {
    await drain();
  }
});
