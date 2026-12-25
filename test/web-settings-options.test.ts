import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeServer, settle, text } from './web-dom.ts';
import { controlsIn, nameOf, settingsRoutes, settingsState } from './support/settings-world.ts';

/**
 * Nothing of Ajustes is lost: every control its tabs had before it got a short menu and «Avanzado»
 * (test/fixtures/settings/controls-before.json, read from the page as it was) is still on a page that is
 * offered; and the search of «Avanzado» finds every option by its name and goes to it.
 */

fakeServer(settingsRoutes());
const { appState, route, routeId, routeQuery, t } = await import('../web/src/store.ts');
const { loadModelSettings } = await import('../web/src/models.ts');
const { catalog } = await import('../web/src/catalog.ts');
const sections = await import('../web/src/screens/settings-sections.ts');
const options = await import('../web/src/screens/settings-options.ts');
const { controlOf, findOption } = await import('../web/src/screens/settings-find.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Settings } = await import('../web/src/screens/Settings.tsx');

type Who = 'everything' | 'development' | 'office';
type Section = (typeof sections.SECTIONS)[number]['id'];
const before = JSON.parse(readFileSync(new URL('./fixtures/settings/controls-before.json', import.meta.url), 'utf8')) as Record<Who, Record<string, string[]>>;
const box = document.createElement('div');
document.body.append(box);

async function world(who: Who, lang: 'es' | 'en' = 'es') {
  appState.value = settingsState(who, { lang });
  sections.tracingEnabled.value = who !== 'office';
  catalog.value = await (await fetch('/api/catalog')).json();
  await loadModelSettings();
}
/** One section's address open, with its folds open. */
async function open(id: string, query = ''): Promise<HTMLElement> {
  await act(async () => { render(null, box); });
  await act(async () => { route.value = 'settings'; routeId.value = id; routeQuery.value = new URLSearchParams(query); });
  await act(async () => { render(h(Settings, {}), box); });
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
  for (const b of box.querySelectorAll<HTMLButtonElement>('.st-body button[aria-expanded="false"]')) if (b.classList.contains('ds-sheet-fold') || b.closest('.md-cat-head')) await act(async () => { b.click(); });
  return box.querySelector<HTMLElement>('.st-body')!;
}
/** One section's own part of its page. */
const blockOf = (body: HTMLElement, id: string): HTMLElement => body.querySelector<HTMLElement>(`[data-block="${id}"]`)!;
const shown = () => sections.SECTIONS.filter(sections.isShown);

/** The same control with another name on purpose; its value and what it does are the same. */
const RENAMED: Record<string, string> = {
  // The second fold called «Avanzado» inside a page said nothing of what it had.
  'summary: Avanzado': 'summary: Servidores, alias y correo guardado',
  // The line names its account: each account's folders are together now.
  'summary: Carpetas que lee (1)': 'summary: Trabajo: Carpetas que lee (1)',
};

for (const who of ['everything', 'development', 'office'] as const) {
  test(`${who}: every control Ajustes had is still on a page it offers`, async () => {
    await world(who);
    const now = new Set<string>();
    for (const s of shown()) for (const q of s.id === 'mail' ? ['', 'add=1'] : ['']) for (const c of controlsIn(await open(s.id, q))) now.add(c);
    const was = [...new Set(Object.entries(before[who]).flatMap(([id, list]) => list
      // The fold of the drafts' caps is gone: its three numbers are in sight on their page.
      .filter((c) => !(id === 'mail' && c === 'summary: Avanzado'))
      .map((c) => RENAMED[c] ?? c)))];
    assert.ok(was.length > 100, 'the list of before is there');
    assert.deepEqual(was.filter((c) => !now.has(c)), []);
  });
}

test('a section offered before is offered now, at its own address', async () => {
  for (const who of ['everything', 'development', 'office'] as const) {
    await world(who);
    for (const id of Object.keys(before[who]).filter((x) => !x.includes('?'))) {
      const body = await open(id);
      assert.ok(blockOf(body, id), `${who}: #/settings/${id} shows it`);
    }
  }
});

/** What a control does to the page or to a thing in a list, not an option to look for by its name. */
const NOT_OPTIONS = /^(Guardar|Guardar .*|Probar|Quitar|Quitar .*|Añadir|Añadir: .*|Borrar|Cancelar|Comprobar|Crear|Editar|Renombrar|Revisar|Volver a preguntar|Restaurar|Restaurar como copia|Ver .*|Abrir|Usar esta|Negrita|Cursiva|Enlace|Lista .*|Código fuente .*|Crear la contraseña de aplicación .*|Ocultar)$/;
/** Names that come from the person's own things, not from Ajustes. */
const OWN_THINGS = /^(Claude · .*|OpenCode en pruebas|OpenAI · .*|OpenRouter.*|Nombre|Color: .*|Clientes|Trabajo: .*|Firma de .*|Avisos de .*|En marcha|Modelo .*|Elegir la copia .*|nombre del paquete.*|Ultracode|Añadir como reservas|Añadir una reserva…|El asistente elige|Token .*|Clave de .*|Carpeta|Email|Valor de la cabecera .*|Nombre de la cabecera .*|Buscar copias .*|Cambiar de carpeta|Contraseña nueva|Repítela|Módulos y aplicaciones|Con herramientas de desarrollo|Sin herramientas de desarrollo|Reiniciar ahora|Instalar aplicación|Desinstalar|Color)$/;

test('the search finds every option by its name, and says which page it is on', async () => {
  await world('everything');
  const missing: string[] = [];
  for (const s of shown().filter((x) => x.id !== 'advanced')) for (const q of s.id === 'mail' ? ['', 'add=1'] : ['']) {
    const block = blockOf(await open(s.id, q), s.id);
    // The connectors to add have a search of their own, on their page.
    if (s.id === 'connectors') continue;
    for (const el of block.querySelectorAll('input, select, textarea, button, a[href], [contenteditable="true"]')) {
      const group = el.getAttribute('role') === 'radio' ? el.closest('[role="radiogroup"]') : null;
      const name = nameOf(group ?? el);
      if (!name || NOT_OPTIONS.test(name) || OWN_THINGS.test(name)) continue;
      // One of a list answers for its list: «Filtrar por proyecto» is on the rules' own row.
      if (name === 'Filtrar por proyecto') continue;
      const found = options.searchOptions(name);
      if (!found.some((x) => x.section === s.id)) missing.push(`${s.id}: ${name}`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

for (const lang of ['es', 'en'] as const) {
  test(`${lang}: each option the search offers is on its page, by that name or by the way to it`, async () => {
    for (const who of ['everything', 'office'] as const) {
      await world(who, lang);
      const lost: string[] = [];
      for (const s of shown().filter((x) => x.id !== 'advanced')) {
        const block = blockOf(await open(s.id), s.id);
        for (const x of options.settingsOptions().filter((o) => o.section === s.id && o.id !== s.id)) {
          const texts = options.optionTarget(s.id as Section, x.id)!.texts;
          // Not on this page by its state (nothing to update, installed already): the page still opens.
          if (['selfUpdate.title', 'release.title'].includes(x.id)) continue;
          if (!texts.some((one) => findOption(block, one))) lost.push(`${s.id}: ${x.name}`);
        }
      }
      assert.deepEqual(lost, [], who);
    }
  });
}

test('the search reads no accents nor capitals, goes to the option and leaves the keyboard on it', async () => {
  await world('everything');
  const body = await open('advanced');
  const search = body.querySelector<HTMLInputElement>('input[type="search"]')!;
  const type = (v: string) => act(async () => { search.value = v; search.dispatchEvent(new Event('input', { bubbles: true })); await settle(); });
  await type('MODULOS');
  const rows = () => [...body.querySelectorAll<HTMLAnchorElement>('a.ds-row')];
  assert.equal(text(rows()[0]!.querySelector('.ds-row-title')), t.value('settings.modulesAndApps'), 'Módulos comes first');
  assert.equal(rows()[0]!.getAttribute('href'), '#/settings/modules');
  await type('actualizar desde');
  assert.equal(rows()[0]!.getAttribute('href'), '#/settings/modules?option=modules.appUpdate');
  await type('nada de esto existe');
  assert.equal(rows().length, 0);
  assert.match(text(body), /No hay ninguna opción/);
  await type('');
  assert.ok(rows().length > 10, 'without a search, the sections by theme');
  assert.equal(rows()[0]!.getAttribute('href'), '#/settings/modules', 'Módulos on top');

  await open('mailLimits', 'option=settingsMail.budget');
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
  assert.equal(nameOf(document.activeElement!), t.value('settingsMail.budget'));
  await open('network', 'option=settingsNetwork.flows');
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
  assert.equal(document.activeElement!.getAttribute('role'), 'switch');
  assert.equal(nameOf(document.activeElement!), t.value('settingsNetwork.flows'));
  assert.ok(controlOf(findOption(box, t.value('settingsNetwork.connectors'))!), 'a name leads to its control');
});

test('a block that is not the first of its page is opened on its title', async () => {
  await world('everything');
  await open('trash');
  assert.equal(document.activeElement!.id, 'st-trash-title');
  await open('backup');
  assert.notEqual(document.activeElement!.id, 'st-backup-title', 'the first one opens the page as any other');
});

test('each page of the menu ends with what «Avanzado» keeps of its theme', async () => {
  await world('everything');
  for (const [address, theme] of [['providers', 'assistant'], ['mail', 'mail'], ['connectors', 'connectors'], ['appearance', 'general'], ['permissions', 'permissions'], ['backup', 'data']] as const) {
    const body = await open(address);
    const last = body.lastElementChild!;
    assert.deepEqual([...last.querySelectorAll('a.ds-row')].map((a) => a.getAttribute('href')), sections.themeSections(theme).map((s) => `#/settings/${s.id}`), address);
    assert.ok(sections.themeSections(theme).length > 0);
  }
});
