import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text } from './web-dom.ts';
import type { BackupView } from '../src/shared/api.ts';

/**
 * A copy made without the data store says so in Ajustes, so the person knows to make another when
 * the store is there. The restore's line uses the same text.
 */
fakeServer();
const { appState } = await import('../web/src/store.ts');
const { backupView, restoreView } = await import('../web/src/backup.ts');
const { BackupSection } = await import('../web/src/screens/BackupSettings.tsx');
const { RestoreBlock } = await import('../web/src/screens/RestoreBlock.tsx');
const { render, h } = await import('preact');

test('a copy without the data store says it in Copia de seguridad and in Restaurar', async () => {
  appState.value = stateOf({ lang: 'es' });
  const view: BackupView = {
    onServer: false, folder: '/copias', folderIsData: false, passwordSaved: true, passwordFromVariable: false,
    daily: false, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4, running: false, waiting: false,
    last: { at: 1, ok: true, name: 'battuta-20260101-0300.battuta-copia', size: 10, parts: { data: 10 }, files: 1, excluded: 0, notIncluded: ['store'] },
    big: false, storeBackups: 'core', parts: ['data'],
  };
  backupView.value = view;
  render(h(BackupSection, {}), document.body);
  await settle();
  assert.match(text(document.body), /No incluido: el almacén de datos/);
  document.body.innerHTML = '';

  restoreView.value = {
    phase: 'ready', name: 'battuta-20260101-0300.battuta-copia',
    summary: {
      copyAt: 1, battutaVersion: '0.3.0', bytes: 10,
      brings: { projects: 0, sessions: 0, routines: 0, deliverables: 0, libraryFiles: 0, historyFiles: 0 },
      now: { projects: 0, sessions: 0, routines: 0, deliverables: 0 },
      conversations: { total: 0, toWrite: 0, existing: 0, noProject: 0 }, notIncluded: ['store'],
    },
    done: null,
  };
  render(h(RestoreBlock, { copies: [], onServer: false, folder: '/copias' }), document.body);
  await settle();
  assert.match(text(document.body), /No incluido: el almacén de datos/);
  document.body.innerHTML = '';
});

test('Restaurar says what happens to the saved keys, before confirming and once done; on a server, what does keep them', async () => {
  const none = { projects: 0, sessions: 0, routines: 0, deliverables: 0 };
  const summary = { copyAt: 1, battutaVersion: '0.5.0', bytes: 10, brings: { ...none, libraryFiles: 0, historyFiles: 0 }, now: none, conversations: { total: 0, toWrite: 0, existing: 0, noProject: 0 }, notIncluded: [] };
  const views = [
    { phase: 'ready' as const, name: 'battuta-20260101-0300.battuta-copia', summary, done: null },
    { phase: 'idle' as const, done: { at: 1, copyAt: 1, conversations: { written: 0, existing: 0, noProject: 0 } } },
  ];
  const says = { es: [/claves guardadas no van en la copia.*se quedan como están.*escribirlas otra vez/, /volumen entero/], en: [/Saved keys are not in the copy.*stay as they are.*typed again/, /whole volume/] } as const;
  const root = document.body.appendChild(document.createElement('div'));
  for (const lang of ['es', 'en'] as const) for (const view of views) for (const onServer of [false, true]) {
    appState.value = stateOf({ lang });
    restoreView.value = view;
    render(h(RestoreBlock, { copies: [], onServer, folder: '/copias' }), root);
    await settle();
    assert.match(text(root), says[lang][0], `${lang} ${view.phase}`);
    assert.equal(says[lang][1].test(text(root)), onServer, `${lang} ${view.phase}`);
    render(null, root);
  }
});
