import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namedRefreshText, pageNamed, refreshNamed, type KeptPage } from '../src/core/pages/index.ts';
import { makeT } from '../src/shared/i18n/t.ts';

const page = (id: string, title: string, project = '/p/tienda'): KeptPage => ({
  id, path: `${project}/${id}.page.json`, cwd: project, projectPath: project, caption: title,
  read: async () => new TextEncoder().encode(JSON.stringify({ battuta_page: 2, recipe: { template: 'panel', title, tabs: [] }, data: {} })),
});
const PAGES = [page('a', 'Panel del negocio'), page('b', 'Ventas 2026'), page('c', 'Ventas 2025', '/p/otra')];

function deps() {
  const refreshed: { id: string; force: boolean }[] = [];
  return {
    refreshed,
    d: {
      pages: async () => PAGES,
      refresh: async (id: string, o: { force: boolean }) => { refreshed.push({ id, force: o.force }); return id === 'a' ? { state: 'refreshed' as const, problems: { facturas: { error: 'timeout' as const } } } : { state: 'fresh' as const }; },
    },
  };
}
const es = makeT('es');

test('a routine\'s command names a panel when it is battuta page-refresh <panel>', () => {
  assert.equal(pageNamed(['battuta', 'page-refresh', 'Panel', 'del', 'negocio']), 'Panel del negocio');
  assert.equal(pageNamed(['battuta', 'page-refresh']), '');
  assert.equal(pageNamed(['node', 'informe.ts']), null);
  assert.equal(pageNamed(['battuta', 'start']), null);
});

test('a panel named by its title, whatever its case and accents, is asked now; a source that failed is said', async () => {
  const { d, refreshed } = deps();
  const r = await refreshNamed(d, 'panel DEL negocio');
  assert.deepEqual(refreshed, [{ id: 'a', force: true }]);
  assert.deepEqual(r, { ok: true, title: 'Panel del negocio', project: 'tienda', state: 'refreshed', failed: ['facturas'] });
  assert.equal(namedRefreshText(es, r), '«Panel del negocio» (tienda) puesto al día. No se pudo leer: facturas; se quedan con sus últimos datos.');
  const byFile = await refreshNamed(d, 'b.page.json');
  assert.equal(byFile.ok && byFile.title, 'Ventas 2026');
});

test('a name that fits several panels refreshes none and lists them; one that fits none lists them all', async () => {
  const { d, refreshed } = deps();
  const many = await refreshNamed(d, 'ventas');
  assert.equal(many.ok, false);
  assert.deepEqual(refreshed, []);
  assert.equal(namedRefreshText(es, many), 'Varios paneles se llaman «ventas»; no se pone al día ninguno. Di cuál con su título entero o su fichero:\n  «Ventas 2026» (tienda)\n  «Ventas 2025» (otra)');
  const none = await refreshNamed(d, 'Caja');
  assert.match(namedRefreshText(es, none), /^Ningún panel tuyo se llama «Caja»\. Tus paneles:\n {2}«Panel del negocio» \(tienda\)/);
  assert.equal(namedRefreshText(es, await refreshNamed(d, '  ')), 'Uso: battuta page-refresh <título, fichero o id del panel>');
});
