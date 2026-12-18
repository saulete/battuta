import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, EMPTY_STATE_ROUTES, settle } from './web-dom.ts';

/**
 * What the routines' code steps can see on this computer, in words (plan of Flujos, §3): enclosed
 * fully, no box; enclosed in part (macOS: they can read settings of the person's other programs),
 * its own warning and its own box when a version is accepted; not enclosed, the warning that they
 * run as the person's user and its box. The box is never checked beforehand.
 */

fakeServer(EMPTY_STATE_ROUTES);

const { StepEnclosureNotice } = await import('../web/src/components/StepEnclosure.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const draw = async (vnode: Parameters<typeof render>[0]) => {
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(vnode, box); });
  await settle();
  return box;
};

const confirm = (seen: boolean[]) => ({ checked: false, onChange: (v: boolean) => { seen.push(v); } });

test('Linux without bubblewrap: the line that installing it encloses them, in the words of «pasos de código»', async () => {
  const box = await draw(h(StepEnclosureNotice, { steps: { coverage: 'none', install: 'bubblewrap' } }));
  assert.match(box.textContent ?? '', /Instala bubblewrap para encerrarlos\./);
  render(null, box);
});

test('enclosed fully: what they see, and no box even when a version is accepted', async () => {
  const box = await draw(h(StepEnclosureNotice, { steps: { coverage: 'full' }, cases: 'las facturas', confirm: confirm([]) }));
  assert.match(box.textContent ?? '', /solo ven las facturas/);
  assert.equal(box.querySelector('input[type="checkbox"]'), null);
  render(null, box);
  // Several people share Battuta and a code step goes out: the box, even enclosed fully.
  const shared = await draw(h(StepEnclosureNotice, { steps: { coverage: 'full' }, cases: 'las facturas', online: true, sharedOnline: true, confirm: confirm([]) }));
  assert.match(shared.textContent ?? '', /llegan a su red y a los servicios de los demás/);
  assert.ok(shared.querySelector('input[type="checkbox"]'));
  render(null, shared);
});

test('enclosed in part: the concrete warning, «Créala solo si confías» and its own box, unchecked', async () => {
  const seen: boolean[] = [];
  const box = await draw(h(StepEnclosureNotice, { steps: { coverage: 'partial' }, cases: 'las facturas', confirm: confirm(seen) }));
  const text = box.textContent ?? '';
  assert.match(text, /En Mac, los pasos de código van encerrados: no tienen internet y solo ven sus ficheros\. Lo único que el Mac no les cierra son los ajustes de otros programas tuyos, y ahí puede haber claves\. Créala solo si confías en lo que hacen\./);
  // «¿Qué significa?», folded, in plain words: what a code step is and what it could read.
  const what = box.querySelector('details.se-what');
  assert.ok(what, '«¿Qué significa?»');
  assert.equal((what as HTMLDetailsElement).open, false);
  assert.equal(what.querySelector('summary')?.textContent, '¿Qué significa?');
  assert.match(what.textContent ?? '', /pequeños programas que escribió la sesión.*alguno guarda ahí una clave\. No pueden conectarse a internet, pero un paso podría leerla y dejarla en lo que escribe\./);
  assert.doesNotMatch(text, /con tu usuario/);
  const input = box.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
  assert.ok(input, 'the box');
  assert.equal(input.checked, false);
  assert.match(text, /Entiendo que en este Mac los pasos de código pueden leer los ajustes de mis otros programas/);
  await act(async () => { input.click(); });
  assert.deepEqual(seen, [true]);
  render(null, box);
  // In Estado, without a version to accept: the warning, no box.
  const status = await draw(h(StepEnclosureNotice, { steps: { coverage: 'partial' } }));
  assert.match(status.textContent ?? '', /En Mac, los pasos de código van encerrados/);
  assert.equal(status.querySelector('input[type="checkbox"]'), null);
  render(null, status);
});

test('not enclosed: they run loose, as an AI routine, with its box', async () => {
  const box = await draw(h(StepEnclosureNotice, { steps: { coverage: 'none' }, cases: 'las facturas', confirm: confirm([]) }));
  assert.match(box.textContent ?? '', /corren sin encierro, como una rutina de IA: pueden leer y escribir donde puedas tú/);
  assert.ok(box.querySelector('input[type="checkbox"]'));
  render(null, box);
});
