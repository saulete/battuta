import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { CommandOption } from '../src/shared/api.ts';

/**
 * The «/» menu inside the session's `Composer`: a line of help, then «Skills» and «Comandos del asistente»,
 * each a group a screen reader announces with its title. Each line shows the command as it is written
 * (`/battuta:resumen`, `/compact`); a skill's readable title only helps to find it. With nothing typed
 * each group shows five and a «N más · escribe para filtrar» line that opens it; typing searches title,
 * name and phrase, with no regard to case or accents. ↑/↓ go through every line and the box says which
 * one is marked. Recipes never reach the composer's «/» menu (spec 9.4): they live in Automatizar.
 */
mock.timers.enable({ apis: ['setInterval'] });
const skill = (name: string, title: string, description: string): CommandOption => ({ name: `battuta:${name}`, title, description, argumentHint: '', group: 'skill' });
const menu: CommandOption[] = [
  { name: 'battuta:kit-meeting-minutes', title: 'Acta de una reunión', description: 'Escribe el acta a partir de notas', argumentHint: '', group: 'recipe' },
  skill('resumen', 'Resumen de la semana', 'Resume la semana'),
  skill('correo', 'Redactar un correo', 'Un correo listo para enviar'),
  skill('presupuesto', 'Presupuesto', 'Prepara un presupuesto en Excel'),
  skill('vencimientos', 'Vencimientos', 'Lista lo que vence'),
  skill('revision', 'Revisar un texto', 'Revisa la ortografía'),
  skill('informe', 'Informe semanal', 'Qué cambió en el proyecto'),
  skill('contratos', 'Contratos', 'Compara las dos versiones del contrato'),
  { name: 'deploy', description: 'Publica la web', argumentHint: '', group: 'skill' },
  { name: 'compact', description: '', descriptionKey: 'commands.builtin.claude.compact', argumentHint: '', group: 'assistant' },
  { name: 'review', description: '', descriptionKey: 'commands.builtin.claude.review', argumentHint: '', group: 'assistant' },
];
fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/sessions/s1/commands': menu, 'POST /api/drafts/s1': undefined });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const box = document.createElement('div');
document.body.append(box);

async function draw(lang: 'es' | 'en') {
  appState.value = stateOf({ lang } as never);
  await act(async () => { render(null, box); });
  await act(async () => {
    render(h(Composer, { mode: 'session', session: summaryOf({ id: 's1', state: 'dormant' }), splitNarrow: false }), box);
  });
  await act(async () => { await settle(); });
}
async function type(value: string) {
  const area = box.querySelector<HTMLTextAreaElement>('textarea.bt-composer-textarea')!;
  area.value = value;
  area.setSelectionRange(value.length, value.length);
  await act(async () => { area.dispatchEvent(new Event('input', { bubbles: true })); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  return area;
}
const key = async (area: HTMLTextAreaElement, k: string) => { await act(async () => { area.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }); };
const groups = () => [...box.querySelectorAll('.command-menu [role="listbox"] > [role="group"]')];
const lines = (g: Element) => [...g.querySelectorAll('[role="option"]')].map((o) => text(o.querySelector('.command-name') ?? o));

test('a live session: the help line and two titled groups; each line its command, five and «N más»; recipes never reach it', async () => {
  await draw('es');
  const tr = t.value;
  await type('/');
  assert.equal(text(box.querySelector('.command-help')), tr('commands.help'));
  assert.deepEqual(groups().map((g) => g.getAttribute('aria-label')), ['Skills', 'Comandos del asistente']);
  assert.deepEqual(groups().map(lines), [
    ['/battuta:resumen', '/battuta:correo', '/battuta:presupuesto', '/battuta:vencimientos', '/battuta:revision', tr('commands.more', { n: 3 })],
    ['/compact', '/review'],
  ]);
  assert.doesNotMatch(text(box.querySelector('.command-menu')), /kit-meeting-minutes|Acta de una reunión/, 'no recipes in the chat composer');
  const compact = groups()[1]!.querySelector('[role="option"]')!;
  assert.equal(text(compact.querySelector('.command-about')), tr('commands.builtin.claude.compact'), 'a built-in command’s phrase, in the person’s language');
  // One line on screen, just the command and the phrase; the whole phrase in the name a screen reader says and on hover.
  const resumen = groups()[0]!.querySelector('[role="option"]')!;
  assert.deepEqual([...resumen.children].map((x) => x.className), ['command-name mono', 'command-about']);
  assert.equal(resumen.getAttribute('aria-label'), '/battuta:resumen: Resume la semana');
  assert.equal(resumen.getAttribute('title'), resumen.getAttribute('aria-label'));
});

test('«N más» is a line like the others: ↓ reaches it, Enter opens the group; choosing a skill writes its whole command', async () => {
  await draw('es');
  const area = await type('/');
  const marked = () => document.getElementById(area.getAttribute('aria-activedescendant') ?? 'none');
  assert.equal(area.getAttribute('aria-controls'), box.querySelector('.command-menu')!.id);
  for (let i = 0; i < 5; i++) await key(area, 'ArrowDown');
  assert.equal(text(marked()), t.value('commands.more', { n: 3 }));
  await key(area, 'Enter');
  assert.equal(lines(groups()[0]!).length, 8, 'the group opened: all eight');
  assert.equal(text(marked()?.querySelector('.command-name')), '/battuta:informe', 'the mark on the line that took its place');
  await key(area, 'ArrowDown');
  await key(area, 'ArrowDown');
  assert.equal(text(marked()?.querySelector('.command-name')), '/deploy', 'the last skill');
  await key(area, 'ArrowDown');
  assert.equal(text(marked()?.querySelector('.command-name')), '/compact', 'into «Comandos del asistente»');
  await key(area, 'ArrowUp');
  await key(area, 'Enter');
  assert.equal(area.value, '/deploy ', 'the whole command is written');
  assert.equal(box.querySelector('.command-menu'), null);
});

test('typing searches title, name and phrase, with no regard to case or accents; every match, no «N más»', async () => {
  await draw('es');
  // «correo» is in a skill's title and its phrase: both come.
  await type('/correo');
  assert.deepEqual(groups().map(lines), [['/battuta:correo']]);
  for (const typed of ['/reunion', '/REUNIÓN', '/meeting']) {
    await type(typed);
    assert.equal(box.querySelector('.command-menu'), null, `${typed}: recipes are not searched here`);
  }
  await type('/presu');
  assert.deepEqual(groups().map(lines), [['/battuta:presupuesto']], 'by name');
  await type('/libera');
  assert.deepEqual(groups().map(lines), [['/compact']], 'a built-in command by its phrase in the person’s language');
  await type('/semana');
  assert.deepEqual(groups().map((g) => g.getAttribute('aria-label')), ['Skills'], 'a group with nothing left is not drawn');
});

test('in English', async () => {
  await draw('en');
  await type('/');
  assert.deepEqual(groups().map((g) => g.getAttribute('aria-label')), ['Skills', 'Assistant commands']);
  assert.match(text(box.querySelector('.command-help')), /^Type to filter/);
  assert.equal(text(groups()[0]!.querySelector('.command-more')), '3 more · type to filter');
  await act(async () => { render(null, box); });
});
