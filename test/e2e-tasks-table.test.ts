import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';
import { until } from './until.ts';

/**
 * La tabla de Tareas en un navegador de verdad: es la vista por defecto, enseña sus columnas, la
 * fila y el título abren la ficha, las subtareas se despliegan con su propio «0/2», los filtros y
 * el orden cambian las filas, «···» mueve y deshace, y el tablero sigue siendo la otra vista.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const headers = (page: Page): Promise<string[]> =>
  page.eval<string[]>(`[...document.querySelectorAll('.tk-table')[0].querySelectorAll('thead th')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())`);
/** The table's rows: the done ones live after it, inside their own fold, and are not counted here. */
const titles = (page: Page): Promise<string[]> =>
  page.eval<string[]>(`[...document.querySelectorAll('.tk-table')[0].querySelectorAll('tbody .tk-table-row > th .tk-text')].map((x) => x.innerText.trim())`);
const has = (page: Page, id: string): Promise<boolean> =>
  page.eval<boolean>(`!!document.querySelectorAll('.tk-table')[0].querySelector('[data-task="${id}"]')`);
/** «Filtros»: the table's one button for project, state, when and the order, each a group of options. */
type FilterKind = 'stage' | 'project' | 'when' | 'order';
const TRIGGER = '.tk-table-tools .ds-filter-trigger';
const openFilters = async (page: Page): Promise<void> => {
  await page.waitFor(`!!document.querySelector('${TRIGGER}')`, 'the «Filtros» button');
  if (await page.eval<boolean>(`document.querySelector('${TRIGGER}').getAttribute('aria-expanded') === 'true'`)) return;
  await page.mouseClick(TRIGGER);
  await page.waitFor(`!!document.querySelector('.ds-filter-pop fieldset')`, 'the filters open');
};
const closeFilters = async (page: Page): Promise<void> => {
  await page.mouseClick('.ds-filter-pop-head button');
  await page.waitFor(`!document.querySelector('.ds-filter-pop')`, 'the filters closed');
};
/** Clicks the option's own label, as a person does, and waits until it is the one chosen. */
const setFilter = async (page: Page, kind: FilterKind, value: string): Promise<void> => {
  await openFilters(page);
  const input = `.ds-filter-pop fieldset[data-filter="${kind}"] input[value=${JSON.stringify(value)}]`;
  await page.mouseClick(`.ds-filter-pop fieldset[data-filter="${kind}"] label:has(> input[value=${JSON.stringify(value)}])`);
  await page.waitFor(`document.querySelector(${JSON.stringify(input)})?.checked === true`, `${kind} = ${value}`);
  await closeFilters(page);
};
/** The option the page shows as chosen in a group, read with «Filtros» open. */
const shownFilter = async (page: Page, kind: FilterKind): Promise<string> => {
  await openFilters(page);
  const value = await page.eval<string>(`document.querySelector('.ds-filter-pop fieldset[data-filter="${kind}"] input:checked')?.value ?? ''`);
  await closeFilters(page);
  return value;
};

/** Tareas as the server has it in ui.json, read by the API (not by what the page shows). */
interface SavedTasks { view: string; filters: { stage: string; project: string; when: string }; order: string }
const savedTasks = async (app: { get: <T>(path: string) => Promise<T> }): Promise<SavedTasks> =>
  (await app.get<{ ui: { tasks: SavedTasks } }>('/api/state')).ui.tasks;

test('a subtask running without its principal on screen is a row of its own and names it', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    // A subtask starts in its own worktree: the project has to be a repository Battuta may write in.
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: project });
    const trust = await s.get<{ trusted: boolean; fingerprint: string }>(`/api/routines/repo-trust/state?path=${encodeURIComponent(project)}`);
    if (!trust.trusted) assert.equal((await s.post('/api/routines/repo-trust', { projectPath: project, fingerprint: trust.fingerprint })).ok, true, 'the repository is trusted');
    const main = (await (await s.post('/api/tasks', { text: 'La tarea principal', project })).json()) as { id: string };
    const { slice } = (await (await s.post(`/api/tasks/${main.id}/slices`, { text: 'La subtarea' })).json()) as { slice: { id: string } };
    const started = await s.post(`/api/tasks/${slice.id}/start`, { project });
    assert.equal(started.ok, true, `the subtask starts and goes to En marcha: ${await started.text()}`);

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table');
    await setFilter(page, 'stage', 'running');
    await page.waitFor(`!!document.querySelector('.tk-table [data-task="${slice.id}"]')`, 'the running subtask');
    assert.equal(await has(page, main.id), false, 'its principal is Backlog and the filter hides it');
    assert.equal(await page.eval<boolean>(`document.querySelector('[data-task="${slice.id}"]')?.classList.contains('tk-table-row--child')`), false, 'it is not drawn indented');
    assert.equal(await page.eval<string>(`document.querySelector('[data-task="${slice.id}"] .tk-table-parent')?.textContent?.trim()`), 'De «La tarea principal»');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('the table: default view, columns, the row, «···», subtasks, filters and the board as the other view', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const json = async (path: string, body: unknown) => (await (await s.post(path, body)).json()) as { id: string };
    const main = await json('/api/tasks', { text: 'Prepara el informe', project, group: 'today' });
    const { slice } = (await (await s.post(`/api/tasks/${main.id}/slices`, { text: 'Las cifras' })).json()) as { slice: { id: string } };
    await s.post(`/api/tasks/${main.id}/slices`, { text: 'La portada' });
    const done = await json('/api/tasks', { text: 'Revisar el correo', project });
    await s.post(`/api/tasks/${done.id}`, { done: true });
    const extra = await json('/api/tasks', { text: 'Otra tarea' });
    const gone = await json('/api/tasks', { text: 'Apartada', project });
    await s.post(`/api/tasks/${gone.id}/discard`, {});

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table, the default view');
    assert.equal(await page.eval<boolean>('!!document.querySelector(".tk-board")'), false, 'the board is not the default');
    assert.deepEqual(await headers(page), ['Tarea', 'Proyecto', 'Estado', 'Asistente', 'Cuándo', 'Subtareas', 'Entrega', 'Acciones']);
    assert.equal(await page.eval<boolean>('!!document.querySelector(".tk-table input[type=\\"checkbox\\"]")'), false, 'no checkbox in the table');
    assert.equal(await has(page, slice.id), false, 'a subtask waits closed');
    assert.equal(await has(page, extra.id), true);
    // Each main task has its own tbody: the line belongs to every row but the table's real last one.
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('.tk-table tbody:not([hidden]) > tr.tk-table-row')].map((r) => getComputedStyle(r.querySelector('td')).borderBottomWidth)`), ['1px', '0px'], 'the row separators survive one tbody per main task');

    // Its own «0/2» unfolds the subtasks; the title opens the task.
    await page.mouseClick(`[data-task="${main.id}"] .tk-subtasks-toggle`);
    await page.waitFor(`!!document.querySelector('.tk-table [data-task="${slice.id}"]')`, 'the subtask indented under its main task');
    assert.equal(await page.eval<boolean>(`document.querySelector('[data-task="${slice.id}"]')?.classList.contains('tk-table-row--child')`), true);
    await page.mouseClick(`[data-task="${main.id}"] .tk-open`);
    await page.waitFor('document.querySelector(".bt-task-page")', 'the task page');
    await page.mouseClick('.bt-task-page .ds-page-back');
    await page.waitFor('document.querySelector(".tk-table")', 'the table again');

    // Filters by stage and project, and the order.
    await setFilter(page, 'stage', 'done');
    await page.waitFor(`!!document.querySelector('.tk-table [data-task="${done.id}"]') && !document.querySelector('.tk-table [data-task="${main.id}"]')`, 'only the done stage');
    await setFilter(page, 'stage', 'all');
    await setFilter(page, 'project', project);
    await page.waitFor(`!!document.querySelector('.tk-table [data-task="${main.id}"]') && !document.querySelector('.tk-table [data-task="${gone.id}"]')`, 'the project filter');
    await setFilter(page, 'project', 'all');
    await page.mouseClick(`[data-task="${main.id}"] .tk-subtasks-toggle`);
    await page.waitFor(`!document.querySelector('.tk-table [data-task="${slice.id}"]')`, 'the subtasks folded again');
    await setFilter(page, 'order', 'project');
    assert.deepEqual(await titles(page), ['Prepara el informe', 'Otra tarea'], 'the project order puts the open task first and «Sin proyecto» last, the done one folded');

    // «···» marks done: the row leaves the table for the done fold, and comes back with Deshacer.
    await page.mouseClick(`[data-task="${main.id}"] .ds-action-trigger`);
    await page.waitFor(`[...document.querySelectorAll('[data-task="${main.id}"] [role="menuitem"]')].some((b) => b.textContent.trim() === 'Marcar hecha')`, 'the «···» menu');
    await page.click('Marcar hecha', `[data-task="${main.id}"]`);
    await page.waitFor(`!document.querySelectorAll('.tk-table')[0].querySelector('[data-task="${main.id}"]')`, 'the task gone from the table');
    assert.equal(await page.eval<boolean>(`!!document.querySelector('.tk-done-fold')`), true, 'the done fold takes it');
    await page.eval(`document.querySelector('.tk-done-fold-toggle').focus()`);
    await page.waitFor(`document.activeElement === document.querySelector('.tk-done-fold-toggle')`, 'the fold takes the focus');
    await page.key('Enter');
    await page.waitFor(`document.querySelector('.tk-done-fold-toggle')?.getAttribute('aria-expanded') === 'true'`, 'the fold opened with the keyboard');
    await page.waitFor(`document.querySelectorAll('.tk-table')[1]?.querySelector('[data-task="${main.id}"]')?.dataset.stage === 'done'`, 'the task inside the fold');
    await page.mouseClick(`[data-task="${main.id}"] .ds-action-trigger`);
    await page.click('Deshacer', `[data-task="${main.id}"]`);
    await page.waitFor(`document.querySelectorAll('.tk-table')[0]?.querySelector('[data-task="${main.id}"]')?.dataset.stage === 'backlog'`, 'the task undone, back in the table');

    // The discarded stays behind its fold, not among the rows.
    assert.equal(await has(page, gone.id), false, 'a discarded task is not a row');
    await page.mouseClick('.tk-discarded-toggle');
    await page.waitFor(`document.querySelector('.tk-discarded-toggle')?.getAttribute('aria-expanded') === 'true'`, 'the discarded fold');

    // The board is the other view; the choice survives a reload.
    await page.click('Tablero');
    await page.waitFor('document.querySelector(".tk-board")', 'the board');
    await until(async () => (await savedTasks(s)).view === 'board', 'the board saved on the server');
    assert.ok(await page.eval<boolean>(`document.querySelector('[data-task="${main.id}"] .tk-card-subtasks')?.textContent?.includes('0/2')`), 'the board keeps the main task with its progress');
    await page.goto(s.base);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-board")', 'the board after reloading');
    await page.click('Tabla');
    await page.waitFor('document.querySelector(".tk-table")', 'the table again');
    await until(async () => (await savedTasks(s)).view === 'table', 'the table saved on the server');
    await page.goto(s.base);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table after reloading');

    // A phone: the table scrolls sideways inside a region that takes the focus, and its controls are 44 px.
    await page.setViewport(390, 844);
    await page.waitFor('document.querySelector(".tk-table-scroll")', 'the table on a phone');
    const mobile = await page.eval<{ scroll: boolean; tab: string; action: number; title: number }>(`(() => {
      const wrap = document.querySelector('.tk-table-scroll');
      const action = document.querySelector('[data-task="${main.id}"] .ds-action-trigger').getBoundingClientRect();
      const title = document.querySelector('[data-task="${main.id}"] .tk-open').getBoundingClientRect();
      return { scroll: wrap.scrollWidth > wrap.clientWidth, tab: wrap.getAttribute('tabindex'), action: Math.min(action.width, action.height), title: title.height };
    })()`);
    assert.equal(mobile.scroll, true, 'the table scrolls sideways, nothing is cut');
    assert.equal(mobile.tab, '0', 'the scroll region takes the keyboard');
    assert.ok(mobile.action >= 44 && mobile.title >= 44, 'the row controls are 44 px on a phone');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('one option of the table\'s «···» unfolds every visible main task, says how many, and folds them again', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const json = async (path: string, body: unknown) => (await (await s.post(path, body)).json()) as { id: string };
    const first = await json('/api/tasks', { text: 'Primera principal', project });
    const { slice: firstSlice } = (await (await s.post(`/api/tasks/${first.id}/slices`, { text: 'Primera subtarea' })).json()) as { slice: { id: string } };
    const second = await json('/api/tasks', { text: 'Segunda principal', project });
    const { slice: secondSlice } = (await (await s.post(`/api/tasks/${second.id}/slices`, { text: 'Segunda subtarea' })).json()) as { slice: { id: string } };
    await json('/api/tasks', { text: 'Sin subtareas', project });

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table');
    // «Expandir todas» is an option of the table's «···», one menu for the whole table.
    const ITEM = '.tk-table-more [role="menuitem"]';
    await page.waitFor(`!!document.querySelector('${ITEM}')`, 'the one control over the subtasks');
    const label = (): Promise<string | null> => page.eval<string | null>(`document.querySelector('${ITEM}').textContent.trim()`);
    assert.equal(await label(), 'Expandir todas', 'some main task is folded');
    assert.equal(await page.eval<string | null>(`document.querySelector('${ITEM}').getAttribute('aria-pressed')`), null, 'the text says what it will do');
    assert.equal(await has(page, firstSlice.id), false, 'the subtasks wait folded');
    const choose = async (): Promise<void> => {
      const words = await label();
      await page.mouseClick('.tk-table-more .ds-action-trigger');
      await page.waitFor(`document.querySelector('.tk-table-more')?.open === true`, 'the table\'s «···» open');
      await page.click(words!, '.tk-table-more');
    };

    // Chosen, the live region says what happened.
    await choose();
    await page.waitFor(`!!document.querySelector('[data-task="${firstSlice.id}"]') && !!document.querySelector('[data-task="${secondSlice.id}"]')`, 'both main tasks unfolded');
    assert.equal(await page.eval<string>(`document.querySelector('.tk-expand-live').textContent.trim()`), 'Subtareas desplegadas: 2 tareas.');
    assert.equal(await label(), 'Contraer todas');

    await choose();
    await page.waitFor(`!document.querySelector('[data-task="${firstSlice.id}"]') && !document.querySelector('[data-task="${secondSlice.id}"]')`, 'both folded again');
    assert.equal(await page.eval<string>(`document.querySelector('.tk-expand-live').textContent.trim()`), 'Subtareas plegadas: 2 tareas.');
    assert.equal(await label(), 'Expandir todas');

    // A search that leaves no main task with subtasks turns it off with its reason, never hides it.
    await page.type('Buscar', 'zzzz');
    await page.waitFor(`document.querySelector('${ITEM}')?.getAttribute('aria-disabled') === 'true'`, 'off with no main task to unfold');
    assert.equal(await page.eval<boolean>(`document.querySelector('${ITEM}').getAttribute('data-tip') === 'Ninguna tarea principal visible tiene subtareas.'`), true, 'its reason is on it');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('the done fold counts, opens and follows the search; Estado = Hecha shows them without it', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const json = async (path: string, body: unknown) => (await (await s.post(path, body)).json()) as { id: string };
    await json('/api/tasks', { text: 'Seguir con el informe' });
    const acta = await json('/api/tasks', { text: 'Cerrar el acta', brief: 'Las cifras del trimestre' });
    await s.post(`/api/tasks/${acta.id}`, { done: true });
    const other = await json('/api/tasks', { text: 'Ordenar las fotos' });
    await s.post(`/api/tasks/${other.id}`, { done: true });

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table');
    assert.deepEqual(await titles(page), ['Seguir con el informe'], 'the table keeps only the open one');
    assert.equal(await page.eval<string>(`document.querySelector('.tk-done-fold-toggle')?.textContent.replace(/\\s+/g, ' ').trim()`), 'Hechas 2', 'the fold counts the done ones');
    assert.equal(await page.eval<string>(`document.querySelector('.tk-done-fold-toggle')?.getAttribute('aria-expanded')`), 'false', 'closed by default');

    // The search reaches the done ones too: only the fold's own table is redrawn, with the same field.
    await page.type('Buscar', 'acta');
    await page.waitFor(`document.querySelectorAll('.tk-table')[0].querySelectorAll('.tk-table-row').length === 0`, 'the open one hidden by the search');
    assert.equal(await page.eval<string>(`document.querySelector('.tk-done-fold-toggle .tk-count')?.textContent`), '1', 'the fold counts the matches');
    assert.ok((await page.text()).includes('Ninguna tarea en la tabla coincide; 1 en Hechas.'), 'the empty notice points to the fold');
    await page.mouseClick('.tk-done-fold-toggle');
    await page.waitFor(`[...document.querySelectorAll('.tk-table')[1].querySelectorAll('.tk-text')].map((x) => x.textContent.trim()).join('|') === 'Cerrar el acta'`, 'only the done task that matches the search');
    await page.click('Limpiar la búsqueda');
    await page.waitFor(`document.querySelectorAll('.tk-table')[1]?.querySelectorAll('.tk-table-row').length === 2`, 'both done tasks back');
    assert.equal(await page.eval<string>(`document.querySelector('.tk-done-fold-toggle .tk-count')?.textContent`), '2', 'cleared, the count is every done task');

    // Estado = Hecha: the same rows in the table itself, with no fold to open.
    await setFilter(page, 'stage', 'done');
    await page.waitFor(`!document.querySelector('.tk-done-fold') && document.querySelectorAll('.tk-table').length === 1`, 'no fold with the done stage');
    assert.deepEqual((await titles(page)).sort(), ['Cerrar el acta', 'Ordenar las fotos'], 'the done ones are rows of the table');
    assert.equal(await page.eval<boolean>(`document.body.innerText.includes('Se ven las últimas')`), false, 'the count line is only for what is not loaded');

    // Back to every stage, a reload comes back to the table with the fold closed and the open one first.
    await setFilter(page, 'stage', 'all');
    await until(async () => (await savedTasks(s)).filters.stage === 'all', 'the stage filter saved on the server');
    await page.goto(s.base);
    await goTo(page, '#/tasks');
    assert.equal(await shownFilter(page, 'stage'), 'all', 'the stage filter kept as every stage after a reload');
    await page.waitFor(`document.querySelector('.tk-done-fold-toggle')?.getAttribute('aria-expanded') === 'false'`, 'the fold closed after a reload');
    assert.deepEqual(await titles(page), ['Seguir con el informe'], 'and the table with only the open tasks');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('the search filters the table as you type, with «/» to reach it and Esc to clear it', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    await s.post('/api/tasks', { text: 'Informe de ventas', brief: 'Las cifras del trimestre' });
    await s.post('/api/tasks', { text: 'Preparar el acta' });

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-search-slot input")', 'the search field');

    // The focus goes to the table's region without a click: a click in the middle of it may land
    // on a row and open the task.
    await page.eval(`document.querySelector('.tk-table-scroll').focus()`);
    await page.waitFor('document.activeElement === document.querySelector(".tk-table-scroll")', 'the table region takes the focus');
    // The table's listener is attached after its first render: under load the key can arrive first,
    // so it is pressed again until the search has the focus (once it has it, the handler ignores it).
    await until(async () => {
      await page.key('/');
      return page.eval<boolean>('document.activeElement === document.querySelector(".tk-search-slot input")');
    }, '«/» takes the focus to the search', 20_000, 100);
    await page.type('Buscar', 'cifras');
    await page.waitFor(`[...document.querySelectorAll('.tk-table-row .tk-text')].map((x) => x.textContent.trim()).join('|') === 'Informe de ventas'`, 'only the task with that word in its brief');
    assert.equal(await page.eval<string>(`document.querySelector('.tk-search-count')?.textContent?.trim()`), 'En la tabla: 1.', 'the count says how many are left');

    await page.key('Escape');
    await page.waitFor(`document.querySelector('.tk-search-slot input').value === '' && document.querySelectorAll('.tk-table-row').length === 2`, 'Esc clears the search and every row comes back');
    assert.equal(await page.eval<boolean>(`document.activeElement === document.querySelector('.tk-table-scroll')`), true, 'the focus returns to the table');

    await page.type('Buscar', 'nada');
    await page.waitFor(`document.querySelectorAll('.tk-table-row').length === 0`, 'no rows');
    assert.ok((await page.text()).includes('Ninguna tarea coincide con «nada».'), 'the empty state names the search');

    await page.type('Buscar', 'acta');
    await page.waitFor(`document.querySelectorAll('.tk-table-row').length === 1`, 'one row again');
    await page.click('Limpiar la búsqueda');
    await page.waitFor(`document.querySelector('.tk-search-slot input').value === '' && document.querySelectorAll('.tk-table-row').length === 2`, 'the clear button empties the search');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('a reload keeps the table filters and order; a project that is gone opens on every project', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const other = await s.project('otro');
    const json = async (path: string, body: unknown) => (await (await s.post(path, body)).json()) as { id: string };
    await json('/api/tasks', { text: 'Alfa hoy', project, group: 'today' });
    await json('/api/tasks', { text: 'Alfa próxima', project, group: 'next' });
    await json('/api/tasks', { text: 'Beta hoy', project: other, group: 'today' });

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table');
    await setFilter(page, 'stage', 'backlog');
    await setFilter(page, 'project', project);
    await setFilter(page, 'when', 'today');
    await setFilter(page, 'order', 'activity');
    // Each option shown chosen is not enough: wait until the server has the whole preference saved.
    await until(async () => {
      const saved = await savedTasks(s);
      return saved.view === 'table' && saved.filters.stage === 'backlog' && saved.filters.project === project && saved.filters.when === 'today' && saved.order === 'activity';
    }, 'the view, filters and order saved on the server');

    // A reload reads ui.json and opens on the same view, filters and order.
    await page.goto(s.base);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table after a reload');
    assert.deepEqual(
      [await shownFilter(page, 'stage'), await shownFilter(page, 'project'), await shownFilter(page, 'when'), await shownFilter(page, 'order')],
      ['backlog', project, 'today', 'activity'],
      'the saved filters and order after a reload',
    );
    assert.deepEqual(await titles(page), ['Alfa hoy'], 'and the same rows');

    // Another tab saves a project that no longer exists: it opens on every project, not on nothing,
    // and the saved value is not written over.
    assert.equal((await s.post('/api/ui', { tasks: { filters: { stage: 'all', project: '/proyecto-que-no-existe', when: 'all' } } })).ok, true);
    await until(async () => (await savedTasks(s)).filters.project === '/proyecto-que-no-existe', 'the gone project saved on the server');
    await page.goto(s.base);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table after a reload');
    assert.equal(await shownFilter(page, 'project'), 'all', 'the gone project back to every project');
    assert.deepEqual(await titles(page), ['Beta hoy', 'Alfa próxima', 'Alfa hoy'], 'every task is back');
    assert.equal((await savedTasks(s)).filters.project, '/proyecto-que-no-existe', 'the saved project survives the reload');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('the filters that are on are chips above the table: each leaves on its own, «Quitar todos» clears them, and they wrap on a phone', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const json = async (path: string, body: unknown) => (await (await s.post(path, body)).json()) as { id: string };
    await json('/api/tasks', { text: 'Informe de hoy', project, group: 'today' });
    await json('/api/tasks', { text: 'Preparar el acta', group: 'next' });

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table');
    assert.equal(await page.eval<boolean>('document.querySelector(".tk-active-chips") === null'), true, 'with no filters there are no chips');
    assert.equal(await page.eval<boolean>('document.querySelector(".tk-chips-clear") === null'), true, 'and no «Quitar todos»');

    // One chip per filter, the search included, in the selectors' order.
    await setFilter(page, 'stage', 'backlog');
    await setFilter(page, 'project', project);
    await setFilter(page, 'when', 'today');
    await page.type('Buscar', 'informe');
    await page.waitFor(`document.querySelectorAll('.tk-active-chips .ds-chip').length === 4`, 'the four chips');
    assert.deepEqual(
      await page.eval<string[]>(`[...document.querySelectorAll('.tk-active-chips .ds-chip-label')].map((x) => x.textContent)`),
      ['Estado: Por empezar', 'Proyecto: proyecto', 'Cuándo: Hoy', 'Búsqueda: informe'],
    );

    // The keyboard leaves the stage chip on Enter; the focus goes to the chip next to it.
    await page.eval(`document.querySelector('.tk-active-chips .ds-chip-remove').focus()`);
    await page.waitFor('document.activeElement === document.querySelector(".tk-active-chips .ds-chip-remove")', 'the first chip takes the focus');
    await page.key('Enter');
    await page.waitFor(`document.querySelectorAll('.tk-active-chips .ds-chip').length === 3`, 'the stage chip gone');
    assert.equal(await page.eval<boolean>(`document.activeElement === document.querySelector('.tk-active-chips .ds-chip-remove')`), true, 'the focus stays in the row, on the next chip');
    await page.key('Enter');
    await page.waitFor(`document.querySelectorAll('.tk-active-chips .ds-chip').length === 2`, 'the project chip gone');
    await page.key('Enter');
    await page.waitFor(`document.querySelectorAll('.tk-active-chips .ds-chip').length === 1`, 'the Cuándo chip gone');
    await page.key('Enter');
    await page.waitFor(`document.querySelectorAll('.tk-active-chips .ds-chip').length === 0 && document.querySelector(".tk-active-chips") === null`, 'the search chip gone');
    await page.waitFor(`document.activeElement === document.querySelector('${TRIGGER}')`, 'with no chips left, «Filtros» takes the focus');
    assert.equal(await page.eval<string>(`document.querySelector('.tk-search-slot input').value`), '', 'the search went with its chip');
    assert.equal(await shownFilter(page, 'stage'), 'all', 'the stage chip took its filter back to every state');
    await until(async () => {
      const f = (await savedTasks(s)).filters;
      return f.stage === 'all' && f.project === 'all' && f.when === 'all';
    }, 'the filters saved as they came');
    assert.deepEqual(page.errors, []);

    // «Quitar todos» leaves every selector and the search as they come.
    await setFilter(page, 'stage', 'backlog');
    await setFilter(page, 'project', project);
    await setFilter(page, 'when', 'today');
    await page.type('Buscar', 'informe');
    await page.waitFor(`document.querySelectorAll('.tk-active-chips .ds-chip').length === 4`, 'the four chips again');
    await page.click('Quitar todos');
    await page.waitFor(`document.querySelectorAll('.tk-active-chips .ds-chip').length === 0 && document.querySelector(".tk-active-chips") === null`, '«Quitar todos» clears the row');
    assert.equal(await shownFilter(page, 'stage'), 'all');
    assert.equal(await shownFilter(page, 'project'), 'all');
    assert.equal(await shownFilter(page, 'when'), 'all');
    assert.equal(await page.eval<string>(`document.querySelector('.tk-search-slot input').value`), '');
    await until(async () => {
      const f = (await savedTasks(s)).filters;
      return f.stage === 'all' && f.project === 'all' && f.when === 'all';
    }, '«Quitar todos» saved the defaults');

    // A phone: the chips wrap, a long search with quotes stays inside, and «Quitar todos» is 44 px.
    await page.setViewport(390, 844);
    await page.waitFor('window.innerWidth === 390', 'the phone width');
    await setFilter(page, 'stage', 'backlog');
    await setFilter(page, 'project', project);
    await setFilter(page, 'when', 'today');
    await page.type('Buscar', `informe "raro" ${'palabra '.repeat(18)}`);
    await page.waitFor(`document.querySelectorAll('.tk-active-chips .ds-chip').length === 4`, 'the four chips on a phone');
    const layout = await page.eval<{ wraps: boolean; clear: number; overflow: number; inside: boolean; quoted: boolean }>(`(() => {
      const row = document.querySelector('.tk-active-chips');
      const chips = [...row.querySelectorAll('.ds-chip')];
      const tops = new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top)));
      const search = chips.at(-1).getBoundingClientRect();
      return {
        wraps: tops.size > 1,
        clear: document.querySelector('.tk-chips-clear').getBoundingClientRect().height,
        overflow: row.scrollWidth - row.clientWidth,
        inside: search.right <= row.getBoundingClientRect().right + 1,
        quoted: [...row.querySelectorAll('.ds-chip-label')].some((l) => l.textContent.includes('"raro"')),
      };
    })()`);
    assert.equal(layout.wraps, true, 'the chips wrap on a phone');
    assert.ok(layout.clear >= 44, `«Quitar todos» is a finger's target: ${JSON.stringify(layout)}`);
    assert.ok(layout.overflow <= 1, `the row does not overflow: ${JSON.stringify(layout)}`);
    assert.equal(layout.inside, true, 'the long search chip stays inside the row');
    assert.equal(layout.quoted, true, 'the chip keeps the quotes of the search');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('«Quitar todos» leaves a saved project the select does not offer, also after a reload', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    await s.post('/api/tasks', { text: 'Una tarea', project });
    // Another tab saved a stage and a project that no task names: the project has no chip and the
    // select shows every project, but its value stays in ui.json.
    await s.post('/api/ui', { tasks: { filters: { stage: 'backlog', project: '/proyecto-que-no-existe', when: 'all' } } });

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table');
    assert.equal(await shownFilter(page, 'project'), 'all', 'the gone project shows every project');
    assert.deepEqual(
      await page.eval<string[]>(`[...document.querySelectorAll('.tk-active-chips .ds-chip-label')].map((x) => x.textContent)`),
      ['Estado: Por empezar'],
      'only the filter with a chip is on',
    );

    await page.click('Quitar todos');
    await page.waitFor(`document.querySelectorAll('.tk-active-chips .ds-chip').length === 0`, 'the chip row gone');
    await until(async () => {
      const saved = await savedTasks(s);
      return saved.filters.stage === 'all' && saved.filters.project === '/proyecto-que-no-existe';
    }, 'the stage cleared and the saved project kept');

    await page.goto(s.base);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table after a reload');
    assert.equal(await shownFilter(page, 'project'), 'all', 'the gone project still shows every project after a reload');
    assert.equal((await savedTasks(s)).filters.project, '/proyecto-que-no-existe', 'the saved project survives the reload');
    assert.deepEqual(
      await page.eval<string[]>(`[...document.querySelectorAll('.tk-active-chips .ds-chip-label')].map((x) => x.textContent)`),
      [],
      'no chip comes back for the hidden project',
    );
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('a long title wraps inside its column and does not run over the project', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const text = `Notas del primer arranque: navegador, idioma de código, HOME y ${'palabra '.repeat(12)}${'x'.repeat(80)}`;
    const task = (await (await s.post('/api/tasks', { text, project })).json()) as { id: string };

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor(`document.querySelector('.tk-table [data-task="${task.id}"]')`, 'the long task');
    const box = await page.eval<{ titleRight: number; cellRight: number; projectLeft: number; height: number }>(`(() => {
      const row = document.querySelector('[data-task="${task.id}"]');
      const title = row.querySelector('.tk-table-title').getBoundingClientRect();
      const cell = row.querySelector('.tk-table-task').getBoundingClientRect();
      const project = row.children[1].getBoundingClientRect();
      return { titleRight: title.right, cellRight: cell.right, projectLeft: project.left, height: title.height };
    })()`);
    assert.ok(box.titleRight <= box.cellRight + 0.5, `the title stays inside its cell: ${JSON.stringify(box)}`);
    assert.ok(box.titleRight <= box.projectLeft + 0.5, `the title does not run over the project: ${JSON.stringify(box)}`);
    assert.ok(box.height > 28, `the long title wraps: ${JSON.stringify(box)}`);
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});

test('the table marks the task a session wrote and names it, and its long name stays inside the cell', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const longName = 'revisa-el-carrito-con-un-nombre-que-no-cabe-en-la-celda-de-la-tabla-de-tareas';
    const { id: proposer } = (await (await s.post('/api/sessions', { cwd: project, text: 'proposetask', permissionMode: 'default', name: longName })).json()) as { id: string };
    await until(async () => (await s.get<{ id: string }[]>('/api/tasks/proposals')).length === 1, 'the proposal');
    const named = (await s.get<{ summary: { name: string } }>(`/api/sessions/${proposer}`)).summary.name;
    assert.ok(named.length > 40, `the session keeps a long name: ${named}`);
    const [proposal] = await s.get<{ id: string }[]>('/api/tasks/proposals');
    const written = (await (await s.post(`/api/tasks/proposals/${proposal!.id}/accept`, {})).json()) as { id: string };
    const mine = (await (await s.post('/api/tasks', { text: 'La escribí yo', project })).json()) as { id: string };
    const { id: convertedSession } = (await (await s.post('/api/sessions', { cwd: project, text: 'hola', permissionMode: 'default', name: 'convertida' })).json()) as { id: string };
    await until(async () => !!(await s.get<{ summary?: unknown }>(`/api/sessions/${convertedSession}`)).summary, 'the session to convert');
    const converted = (await (await s.post('/api/tasks/from-session', { sessionId: convertedSession, text: 'La convertí yo' })).json()) as { id: string };
    assert.ok(proposer && written.id && mine.id && converted.id);

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor(`document.querySelector('.tk-table [data-task="${written.id}"] .tk-table-origin')?.textContent?.includes(${JSON.stringify(named)})`, 'the mark of the session-written task, with its name');
    const geometry = () => page.eval<{ text: string; fits: boolean; ellipsis: string; scroll: number; client: number; title: string }>(`(() => {
      const row = document.querySelector('[data-task="${written.id}"]');
      const mark = row.querySelector('.tk-table-origin');
      const cell = row.querySelector('.tk-table-task').getBoundingClientRect();
      const box = mark.getBoundingClientRect();
      return {
        text: mark.textContent.trim(), fits: box.right <= cell.right + 1,
        ellipsis: getComputedStyle(mark).textOverflow, scroll: mark.scrollWidth, client: mark.clientWidth,
        title: row.querySelector('.tk-table-title').textContent.trim(),
      };
    })()`);
    const desk = await geometry();
    assert.equal(desk.text, `Creada por ${named}`);
    assert.ok(desk.fits, `the mark stays inside its cell: ${JSON.stringify(desk)}`);
    assert.equal(desk.ellipsis, 'ellipsis', 'a long name is cut with an ellipsis, never widens the row');
    assert.ok(desk.scroll > desk.client, 'the whole name does not fit: it is truncated, not wrapped');
    assert.equal(desk.title, 'Revisar los precios del carrito', 'the title is still whole and is the row\'s control');
    assert.equal(await page.eval<string | null>(`document.querySelector('[data-task="${mine.id}"] .tk-table-origin')?.textContent ?? null`), null, 'the person\'s task carries no mark');
    assert.equal(await page.eval<string | null>(`document.querySelector('[data-task="${converted.id}"] .tk-table-origin')?.textContent ?? null`), null, 'converting a session stays the person\'s task');

    await page.setViewport(390, 844);
    const phone = await geometry();
    assert.ok(phone.fits, `on a phone the mark stays inside its cell too: ${JSON.stringify(phone)}`);
    assert.equal(phone.ellipsis, 'ellipsis');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
