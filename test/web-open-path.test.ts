import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_STATE_ROUTES, failure, fakeServer, stateOf } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * A file the chat names (part A): inside the session's folder it opens in its Ficheros; outside
 * it, in the Battuta project that holds it; in none, the chat says where it is, with «Copiar ruta»,
 * and nothing is read.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, openFile } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { toast } = await import('../web/src/toast.ts');
const { openChatPath } = await import('../web/src/open-path.ts');

const project = (id: string, path: string): ProjectView => ({ id, path, name: id, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 });

function reset() {
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: true, platform: 'darwin' } });
  projects.value = [project('battuta', '/w/battuta'), project('docs', '/w/notas'), project('nested', '/w/notas/analisis/sub')];
  openFile.value = null;
  toast.value = null;
  location.hash = '#/session/s1';
}

test('inside the session\'s folder: its Ficheros, at the line', () => {
  reset();
  openChatPath('/w/battuta/src/a.ts', '/w/battuta', 's1', undefined, { line: 3 });
  assert.deepEqual(openFile.value, { path: 'src/a.ts', line: 3, to: 'session:s1' });
  assert.equal(location.hash, '#/session/s1/files');
});

test('outside it, in another Battuta project: opened in that project, the deepest that holds it', () => {
  reset();
  openChatPath('/w/notas/analisis/informe.md', '/w/battuta', 's1');
  assert.deepEqual(openFile.value, { path: 'analisis/informe.md', to: 'project:docs' });
  assert.equal(location.hash, '#/project/docs/files');
  openChatPath('/w/notas/analisis/sub/x.md', '/w/battuta', 's1');
  assert.deepEqual(openFile.value, { path: 'x.md', to: 'project:nested' });
  assert.equal(toast.value, null, 'no «outside» notice');
});

test('a name that only starts like a project is not in it', () => {
  reset();
  openChatPath('/w/notasX/a.md', '/w/battuta', 's1');
  assert.equal(openFile.value, null);
});

test('in no project: where it is, with «Copiar ruta», «Añadir esa carpeta como proyecto» and «Mostrar en el Finder»', async () => {
  reset();
  const before = server.calls.length;
  let copied = '';
  let revealed = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (s: string) => { copied = s; } } });
  server.routes['POST /api/files/reveal'] = ({ body }: { body: unknown }) => { revealed = (body as { path: string }).path; return new Response(null, { status: 204 }); };
  server.routes['POST /api/projects'] = () => new Response(JSON.stringify(project('nuevo', '/tmp/fuera')), { status: 200, headers: { 'content-type': 'application/json' } });
  server.routes['GET /api/projects'] = () => new Response(JSON.stringify([project('nuevo', '/tmp/fuera')]), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    openChatPath('/tmp/fuera/notas.md', '/w/battuta', 's1');
    assert.equal(openFile.value, null, 'no tab opened');
    assert.equal(location.hash, '#/session/s1', 'it stays in the chat');
    assert.match(toast.value?.text ?? '', /fuera de la carpeta de la sesión/);
    assert.match(toast.value?.text ?? '', /\/tmp\/fuera\/notas\.md/);
    const actions = toast.value?.actions ?? [];
    const copy = actions.find((a) => a.label === 'Copiar ruta');
    assert.ok(copy, 'a «Copiar ruta» action');
    await copy!.run();
    assert.equal(copied, '/tmp/fuera/notas.md');
    assert.equal(server.calls.length, before, 'copying asks nothing of the server');
    const reveal = actions.find((a) => a.label === 'Mostrar en el Finder');
    assert.ok(reveal, '«Mostrar en el Finder» on a Mac');
    await reveal!.run();
    assert.equal(revealed, '/tmp/fuera/notas.md');
    assert.equal(server.to('POST /api/files/reveal').length, 1);
    const add = actions.find((a) => a.label === 'Añadir «/tmp/fuera» como proyecto');
    assert.ok(add, '«Añadir «/tmp/fuera» como proyecto»');
    await add!.run();
    assert.deepEqual(server.to('POST /api/projects').at(-1)!.body, { path: '/tmp/fuera', origin: 'chat' }, 'its folder, not the file, and the chat as its origin');
    assert.equal(location.hash, '#/project/nuevo', 'its new project');
  } finally {
    delete server.routes['POST /api/files/reveal'];
    delete server.routes['POST /api/projects'];
    delete server.routes['GET /api/projects'];
  }
});

test('a Windows path outside every project: its folder, with the drive kept', async () => {
  reset();
  server.routes['POST /api/projects'] = () => new Response(JSON.stringify(project('win', 'C:\\fuera')), { status: 200, headers: { 'content-type': 'application/json' } });
  server.routes['GET /api/projects'] = () => new Response(JSON.stringify([project('win', 'C:\\fuera')]), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    openChatPath('C:\\fuera\\notas.md', 'C:\\trabajo', 's1');
    const add = toast.value?.actions?.find((a) => a.label === 'Añadir «C:\\fuera» como proyecto');
    assert.ok(add);
    await add!.run();
    assert.deepEqual(server.to('POST /api/projects').at(-1)!.body, { path: 'C:\\fuera', origin: 'chat' });
  } finally {
    delete server.routes['POST /api/projects'];
    delete server.routes['GET /api/projects'];
  }
});

test('the chat offers the folder it names and says it comes from the chat; the server decides', () => {
  reset();
  for (const path of ['/etc/hosts', '/x', '/Users/persona/notas.md', '/Users/persona/.ssh/id_rsa']) {
    toast.value = null;
    openChatPath(path, '/w/battuta', 's1');
    const shown = toast.value as { actions?: { label: string }[] } | null;
    assert.ok(shown?.actions?.some((a) => a.label.startsWith('Añadir «')), path);
  }
});

test('on a server: says to attach it or move it, and offers no Finder', () => {
  reset();
  appState.value = stateOf({ lang: 'es', capabilities: { openLocal: false, server: true } });
  openChatPath('/tmp/fuera/notas.md', '/w/battuta', 's1');
  assert.match(toast.value?.text ?? '', /adjúntalo a un mensaje/);
  assert.equal(toast.value?.actions?.some((a) => a.label.startsWith('Mostrar en')), false, 'no Finder on a server');
  assert.ok(toast.value?.actions?.some((a) => a.label === 'Añadir «/tmp/fuera» como proyecto'), 'adding it as a project still works there');
});


test('a system or personal folder refused from the chat says how to add it by hand', async () => {
  reset();
  server.routes['POST /api/projects'] = () => failure(400, 'system-folder');
  try {
    openChatPath('/Users/persona/notas.md', '/w/battuta', 's1');
    const add = toast.value?.actions?.find((a) => a.label.startsWith('Añadir «'));
    assert.ok(add, 'the chat offers the folder');
    await add!.run();
    assert.match(toast.value?.text ?? '', /carpeta personal o una del sistema/);
  } finally {
    delete server.routes['POST /api/projects'];
  }
});
