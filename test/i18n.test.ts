import { test } from 'node:test';
import { BATTUTA_TOOLS } from '../src/shared/mcp-tools.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { makeT, pickLang, dictionaries, type Key } from '../src/shared/i18n/t.ts';
import { listFiles } from './scan.ts';
import { PERMISSION_MODES } from '../src/core/sessions-file.ts';
import { ACTIONS } from '../src/core/access.ts';
import { EFFORTS } from '../src/shared/models.ts';
import { MODULES } from '../src/shared/modules.ts';
import { INSTALL_PROBLEMS } from '../src/shared/api.ts';
import { TASK_EVENT_ACTIONS, TASK_GROUPS, TASK_STAGES } from '../src/shared/tasks.ts';
import { DEMO_TRIES } from '../src/shared/demo-tries.ts';
import { TEMPLATE_IDS } from '../src/kit/routines.ts';
import { INCLUDED_FLOWS } from '../src/kit/flows.ts';
import { EXPORT_NOTE_CODES } from '../src/shared/export-formats.ts';
import { PROVIDER_ERROR_CODES } from '../src/core/providers/index.ts';
import { SHORT_QUESTION_CODES } from '../src/core/short-question.ts';
import { CATALOG_CATEGORIES, CONNECTOR_PROBLEMS } from '../src/shared/connectors.ts';
import { TIER_GROUPS } from '../src/shared/levels.ts';
import { TABLE_ORDERS } from '../web/src/screens/task-table.ts';

const flat = (o: Record<string, unknown>, p = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flat(v as Record<string, unknown>, p + k + '.') : [p + k]));

// The English chunks' union is the list: a key none of them has does not type as Key.
// @ts-expect-error a key no chunk has
const notAKey: Key = 'tasks.noSuchKey';
void notAKey;

/** The pieces of one language, by file name. They are the only source: nothing is generated. */
const MESSAGES = 'src/shared/i18n/messages';
const chunkFiles = async (lang: string): Promise<string[]> =>
  (await readdir(`${MESSAGES}/${lang}`)).filter((f) => f.endsWith('.json')).sort();
const chunkOf = async (lang: string, file: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(`${MESSAGES}/${lang}/${file}`, 'utf8')) as Record<string, unknown>;

test('es and en have exactly the same keys', () => {
  assert.deepEqual(flat(dictionaries.es).sort(), flat(dictionaries.en).sort());
});

/**
 * A top-level space lives in one chunk: two chunks with the same space would be joined by a spread
 * and the later one would win in silence.
 */
test('a top-level space lives in one chunk per language', async () => {
  for (const lang of ['es', 'en']) {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const file of await chunkFiles(lang)) {
      for (const space of Object.keys(await chunkOf(lang, file))) {
        const before = seen.get(space);
        if (before) twice.push(`${lang}: ${space} is in ${before} and ${file}`);
        else seen.set(space, file);
      }
    }
    assert.deepEqual(twice, []);
  }
});

test('both languages have the same chunks, and each chunk the same spaces', async () => {
  const esFiles = await chunkFiles('es');
  assert.deepEqual(esFiles, await chunkFiles('en'));
  assert.ok(esFiles.length > 0, 'no chunk was found: the move has not landed');
  for (const file of esFiles) {
    assert.deepEqual(Object.keys(await chunkOf('es', file)).sort(), Object.keys(await chunkOf('en', file)).sort(), file);
  }
});

test('t.ts imports every chunk of every language', async () => {
  const text = await readFile('src/shared/i18n/t.ts', 'utf8');
  for (const lang of ['es', 'en']) {
    for (const file of await chunkFiles(lang)) assert.ok(text.includes(`./messages/${lang}/${file}`), `${lang}/${file} is not imported in t.ts`);
  }
});

test('the whole language files are gone', () => {
  for (const lang of ['es', 'en']) assert.equal(existsSync(`src/shared/i18n/${lang}.json`), false, `src/shared/i18n/${lang}.json is back: the chunks are the only source`);
});

test('a key is found by its name, whichever chunk holds it', () => {
  const t = makeT('es');
  // Routines and Settings show a `files.*` text: the key rules, not the theme of the screen.
  for (const key of ['files.failed', 'tasks.stage.backlog', 'rail.yourTurn']) assert.notEqual(t(key as never), key, key);
});

test('t() fills variables and falls back to the key', () => {
  const t = makeT('es');
  assert.equal(t('rail.yourTurn'), 'Te toca');
  assert.equal(makeT('en')('rail.yourTurn'), 'Your turn');
  assert.equal(t('cap.continued', { name: 'Ana' }), 'Ana sigue: el contador vuelve a cero.');
  assert.equal(t('missing.key' as never), 'missing.key');
});

test('pickLang chooses es or en from locale candidates', () => {
  assert.equal(pickLang(['es-ES']), 'es');
  assert.equal(pickLang(['fr-FR', 'es-MX']), 'es');
  assert.equal(pickLang(['de-DE']), 'en');
  assert.equal(pickLang([]), 'en');
});

test('the hint of Mi Espacio says what the workspace is for, in both languages', () => {
  assert.equal(makeT('es')('firstTime.spaceHint'), 'Una carpeta para lo que no es de ningún proyecto: preguntas sueltas, borradores, pruebas.');
  assert.equal(makeT('en')('firstTime.spaceHint'), 'A folder for what belongs to no project: loose questions, drafts, tries.');
});

test('Mi Espacio points at the first steps in Settings', () => {
  assert.match(makeT('es')('projects.description.space'), /\[Primeros pasos\]\(#\/settings\/firstSteps\)/);
  assert.match(makeT('en')('projects.description.space'), /\[First steps\]\(#\/settings\/firstSteps\)/);
});

test('Claude Code is named as the engine, never as Battuta\'s, and no text sells a subscription', () => {
  const values = (o: Record<string, unknown>, p = ''): [string, string][] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? values(v as Record<string, unknown>, p + k + '.') : [[p + k, String(v)] as [string, string]]));
  const banned = [
    /Claude Code de Battuta/i, /que trae Battuta/i, /la copia de Battuta/i, /Battuta usa su propia copia/i,
    /Battuta's (Claude Code|copy)/i, /bundled with Battuta/i, /Battuta ships/i, /Battuta uses its own copy/i, /comes with Battuta/i,
    /incluido en (tu|el) plan/i, /included in (your|the) plan/i, /va con tu plan/i, /con tu plan/i, /your plan does not/i,
  ];
  const hits = (['es', 'en'] as const).flatMap((lang) => values(dictionaries[lang])
    .filter(([, v]) => banned.some((re) => re.test(v)))
    .map(([k, v]) => `${lang} ${k}: ${v}`));
  assert.deepEqual(hits, []);
  // The plan's name is not shown anywhere: no key takes it.
  assert.equal([...values(dictionaries.es), ...values(dictionaries.en)].some(([, v]) => v.includes('{plan}')), false);
});

test('Tareas says Subtareas and Tarea principal; the first stage is «Por empezar», and Tabla and Tablero stay', () => {
  const values = (o: Record<string, unknown>, p = ''): [string, string][] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? values(v as Record<string, unknown>, p + k + '.') : [[p + k, String(v)] as [string, string]]));
  const hits = (['es', 'en'] as const).flatMap((lang) => values(dictionaries[lang].tasks as unknown as Record<string, unknown>)
    .filter(([, v]) => /rebanada|feature/i.test(v))
    .map(([k, v]) => `${lang} ${k}: ${v}`));
  assert.deepEqual(hits, [], 'the technical words stay in the plan and the code');
  assert.equal(makeT('es')('tasks.stage.backlog'), 'Por empezar');
  assert.equal(makeT('en')('tasks.stage.backlog'), 'To start');
  assert.equal(makeT('es')('tasks.viewTable'), 'Tabla');
  assert.equal(makeT('es')('tasks.viewBoard'), 'Tablero');
  assert.equal(makeT('es')('tasks.slices'), 'Subtareas');
  assert.equal(makeT('es')('tasks.featureLive', { done: 1, total: 2 }), 'Tarea principal: 1/2 subtareas');
});

test('English asks for changes one way, as the glossary says: “Ask for changes”', () => {
  const values = (o: Record<string, unknown>, p = ''): [string, string][] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? values(v as Record<string, unknown>, p + k + '.') : [[p + k, String(v)] as [string, string]]));
  const hits = values(dictionaries.en as unknown as Record<string, unknown>).filter(([, v]) => /\brequest(ing)? changes\b/i.test(v)).map(([k, v]) => `${k}: ${v}`);
  assert.deepEqual(hits, []);
  assert.equal(makeT('en')('tasks.reviewChanges'), 'Ask for changes');
  assert.equal(makeT('en')('ask.revise'), makeT('en')('tasks.reviewChanges'), 'the plan\'s button and the task\'s say the same');
});

const codeFiles = async () => [...(await listFiles('src')), ...(await listFiles('web/src'))].filter((f) => /\.tsx?$/.test(f));

/**
 * Every way the code names a key literally: the translator under each of its names (t, tr,
 * t.value, makeT(lang)) and a string cast to Key. tsc already checks a literal handed to a typed
 * translator; this also covers the casts, which tsc takes on trust.
 */
const LITERAL_KEYS = [
  /\b(?:t|tr|t\.value|makeT\(\w+\))\(\s*['"]([a-zA-Z0-9_.]+)['"]/g,
  /['"]([a-zA-Z0-9_.]+)['"]\s+as\s+Key\b/g,
];

test('every literal key used in the code exists, under any name of the translator', async () => {
  const keys = new Set(flat(dictionaries.en));
  const missing = new Set<string>();
  let seen = 0;
  for (const f of await codeFiles()) {
    const text = await readFile(f, 'utf8');
    for (const re of LITERAL_KEYS) {
      for (const m of text.matchAll(re)) {
        seen++;
        if (!keys.has(m[1]!)) missing.add(`${f}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual([...missing], []);
  assert.ok(seen > 1000, `only ${seen} literal keys found: the scan has stopped seeing the code`);
});

/** The quoted strings of the first `[...]` after `anchor` in a source file (for lists kept in .tsx, which Node cannot import). */
async function listIn(file: string, anchor: string): Promise<string[]> {
  const text = await readFile(file, 'utf8');
  const at = text.indexOf(anchor);
  assert.ok(at >= 0, `${anchor} is no longer in ${file}`);
  const open = text.indexOf('[', at);
  const body = text.slice(open, text.indexOf(']', open));
  const out = [...body.matchAll(/'([^']*)'/g)].map((m) => m[1]!);
  assert.ok(out.length > 0, `${anchor} in ${file} lists nothing`);
  return out;
}

/** Every quoted string in a file that matches `re` (its first group). */
async function quotedIn(file: string, re: RegExp): Promise<string[]> {
  const out = [...(await readFile(file, 'utf8')).matchAll(re)].map((m) => m[1]!);
  assert.ok(out.length > 0, `nothing matches ${re} in ${file}`);
  return out;
}

/**
 * The keys the code builds at run time (a template cast to Key: tsc cannot check it), by shape:
 * each `${...}` is a `*`. For each shape, the values its `*` takes, from where the code defines
 * them. A shape the code builds from codes the server sends with no list in one place gets only
 * the shape check (some key has it), so a mistyped prefix still fails.
 * Where the placeholder has a union type, leave the cast out instead: tsc then checks every value.
 */
const DYNAMIC: Record<string, () => Promise<readonly string[]>> = {
  'modes.*': async () => PERMISSION_MODES,
  'rulePlain.action.*': async () => [...ACTIONS],
  'rulePlain.actor.*': async () => ['person', 'session', 'agent', 'app', 'routine'],
  // What a repository brings on a git write (repo-runners.ts RunnerKind).
  'git.trust.kind.*': async () => ['hook', 'filter', 'signing', 'other'],
  'projects.demo.tries.*.title': async () => DEMO_TRIES.map((x) => x.id),
  'projects.demo.tries.*.line': async () => DEMO_TRIES.map((x) => x.id),
  'projects.demo.tries.*.prompt': async () => DEMO_TRIES.filter((x) => !x.recipe).map((x) => x.id),
  'modeHelp.*': async () => PERMISSION_MODES,
  'effort.*': async () => EFFORTS,
  'effortShort.*': async () => EFFORTS,
  'modules.name.*': async () => MODULES.map((m) => m.id),
  'tools.battuta.*': async () => [...BATTUTA_TOOLS],
  'modules.desc.*': async () => MODULES.map((m) => m.id),
  // Why an app was not installed from Ajustes › Módulos (web/src/screens/ModulesAppInstall.tsx).
  'modules.installProblem.*': async () => [...INSTALL_PROBLEMS, 'alreadyNamed', 'failed'],
  // Tareas' groups, named on their headings and their buttons.
  'tasks.group.*': async () => [...TASK_GROUPS],
  'tasks.stage.*': async () => [...TASK_STAGES],
  'tasks.event.*': async () => [...TASK_EVENT_ACTIONS],
  'tasks.orderBy.*': async () => [...TABLE_ORDERS],
  'routines.days.*': async () => ['0', '1', '2', '3', '4', '5', '6'],
  'routines.templates.*.title': async () => TEMPLATE_IDS,
  'routines.templates.*.line': async () => TEMPLATE_IDS,
  // «Incluidos en Battuta»: the kit's flows, named by their id (src/kit/flows.ts).
  'flows.included.*.title': async () => INCLUDED_FLOWS.map((f) => f.id),
  'flows.included.*.line': async () => INCLUDED_FLOWS.map((f) => f.id),
  'export.note.*': async () => EXPORT_NOTE_CODES,
  'export.error.*': () => listIn('web/src/export.ts', 'const ERRORS ='),
  'recipes.error.*': () => listIn('web/src/recipes.ts', 'const known ='),
  'life.parentWhy.*': () => listIn('web/src/screens/session-pane/head.tsx', 'const PARENT_WHY'),
  'usage.limitType.*': async () => [...(await listIn('web/src/screens/Usage.tsx', 'const known =')), 'unknown'],
  'files.repeat*': async () => (await listIn('web/src/panels/FileViews.tsx', 'const known =')).flatMap((f) => [f, `${f}n`]),
  'library.problem.*': () => listIn('src/core/library.ts', 'BLOCKING_PROBLEMS ='),
  'recipes.problem.*': async () => [...new Set(await quotedIn('src/shared/recipes.ts', /'(schema-[a-z-]+)'/g))],
  // The codes a provider error carries, and the ones a provider test returns (`error: '…'`).
  'providers.error.*': async () => [...new Set([...PROVIDER_ERROR_CODES, ...(await quotedIn('src/core/providers/service.ts', /error: '([a-z-]+)'/g))])],
  'shortQuestion.error.*': async () => SHORT_QUESTION_CODES,
  // The codes an AI step of a flow can leave on a failed case (ai-step.ts, `SAID`).
  'flows.aiStep.error.*': () => listIn('src/core/flows/ai-step.ts', 'const SAID ='),
  'connectors.trouble.*.title': async () => [...CONNECTOR_PROBLEMS],
  'connectors.trouble.*.body': async () => [...CONNECTOR_PROBLEMS],
  'connectors.category.*': async () => [...CATALOG_CATEGORIES],
  'levels.family.*': async () => [...TIER_GROUPS],
};


test('every key the code builds at run time exists, for every value it can take', async () => {
  const keys = flat(dictionaries.en);
  const has = new Set(keys);
  const unknown: string[] = [];
  const unchecked: string[] = [];
  const shapes = new Set<string>();
  for (const f of await codeFiles()) {
    const text = await readFile(f, 'utf8');
    for (const m of text.matchAll(/`([^`]*)`\s+as\s+Key\b/g)) {
      const shape = m[1]!.replace(/\$\{[^}]*\}/g, '*').replace(/\*+/g, '*');
      shapes.add(shape);
      if (!(shape in DYNAMIC)) unknown.push(`${f}: ${shape}`);
    }
    // A cast of anything else (a variable, a call) hides a key from both checks: type it as Key instead.
    for (const m of text.matchAll(/([^\s(])\s*\bas\s+Key\b/g)) if (!/['"`]/.test(m[1]!)) unchecked.push(`${f}: …${text.slice(Math.max(0, m.index - 30), m.index + m[0].length)}`);
  }
  assert.deepEqual(unknown, [], 'a new key shape: add it to DYNAMIC with the values its placeholder takes');
  assert.deepEqual(unchecked, []);

  const missing: string[] = [];
  for (const shape of shapes) {
    const re = new RegExp(`^${shape.split('*').map((s) => s.replace(/[.]/g, '\\.')).join('.+')}$`);
    if (!keys.some((k) => re.test(k))) missing.push(`${shape} (no key has this shape)`);
    for (const v of await DYNAMIC[shape]!()) {
      const key = shape.replace('*', v);
      if (!has.has(key)) missing.push(key);
    }
  }
  assert.deepEqual(missing, []);
});

/**
 * Keys the code never names whole nor builds, kept on purpose: each with its reason. Keep it short;
 * a key that is no longer used goes from both language files instead.
 */
const UNUSED_ON_PURPOSE: readonly string[] = [];

/**
 * Every key of the language files is used: named whole somewhere in the code (the page, the
 * server, the scripts), or built by a template of the code whose fixed part names it, each `${…}`
 * standing for one part of a key (`modes.${m}` covers `modes.plan`, never `modes.a.b`). The keys of
 * a template come from the code itself, so a template that stops building keys stops covering them.
 */
test('every key in the language files is used', async () => {
  const files = [...(await codeFiles()), ...(await listFiles('scripts')).filter((f) => /\.tsx?$/.test(f))]
    .filter((f) => !f.replaceAll('\\', '/').includes('/i18n/'));
  let code = '';
  for (const f of files) code += `\n${await readFile(f, 'utf8')}`;
  const named = new Set([...code.matchAll(/['"`]([a-zA-Z0-9_.-]+)['"`]/g)].map((m) => m[1]!));
  // `a.b.${x}.c`: a template whose fixed part starts with a key's first part.
  const part = String.raw`(?:[a-zA-Z0-9_.-]|\$\{[^}]*\})`;
  const template = new RegExp(String.raw`\x60([a-zA-Z][a-zA-Z0-9_]*\.${part}*\$\{[^}]*\}${part}*)\x60`, 'g');
  const built = [...new Set([...code.matchAll(template)].map((m) => m[1]!))]
    .map((s) => new RegExp(`^${s.split(/\$\{[^}]*\}/).map((x) => x.replace(/[.+?()[\]{}|^$\\]/g, '\\$&')).join('[a-zA-Z0-9_-]+')}$`));
  const unused = flat(dictionaries.es).filter((k) => !named.has(k) && !built.some((re) => re.test(k)) && !UNUSED_ON_PURPOSE.includes(k));
  assert.deepEqual(unused, [], 'keys no code uses: take them out of the chunks');
  assert.ok(named.size > 3000 && built.length > 30, `the scan saw ${named.size} names and ${built.length} templates: it has stopped seeing the code`);
});

test('no loose UI text in JSX (it belongs in the language files)', async () => {
  const files = (await listFiles('web/src')).filter((f) => f.endsWith('.tsx'));
  const loose: string[] = [];
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    // JSX text: between a tag's '>' and the next '<' on one line, with no code characters in it.
    // Not an arrow's '>': `() => content.querySelector<T>('…')` is code, not text after a tag.
    for (const m of text.matchAll(/(?<!=)>([^<>{}\n]*)</g)) {
      const s = m[1]!.trim();
      if (/[;=()'"&|]/.test(s)) continue;
      if (/[A-Za-zÁÉÍÓÚáéíóúñÑ]{2,}/.test(s)) loose.push(`${f}: ${s}`);
    }
  }
  assert.deepEqual(loose, []);
});

/**
 * Text in an attribute that does not change with the language: a URL, a host, a port or a GUID
 * example. Each one is listed here so the list cannot grow without a decision; a text that does
 * change goes to `src/shared/i18n/messages/`.
 */
const TECHNICAL_ATTRIBUTES = new Set([
  'https://', 'imap.example.com', 'smtp.example.com', 'mx.example.com',
  '587', '993', '00000000-0000-0000-0000-000000000000',
]);

test('no loose UI text in the attributes that show text (it belongs in the language files)', async () => {
  const files = (await listFiles('web/src')).filter((f) => f.endsWith('.tsx'));
  const loose: string[] = [];
  const used = new Set<string>();
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    // A literal in an attribute the person reads: placeholder, tooltip, accessible name or alt.
    for (const m of text.matchAll(/\b(?:placeholder|title|aria-label|aria-description|alt|label)\s*=\s*(["'])([^"']*)\1/g)) {
      const value = m[2]!;
      if (!value.trim()) continue;
      if (TECHNICAL_ATTRIBUTES.has(value)) { used.add(value); continue; }
      loose.push(`${f}: ${value}`);
    }
  }
  assert.deepEqual(loose, []);
  assert.deepEqual([...TECHNICAL_ATTRIBUTES].filter((v) => !used.has(v)), [], 'a technical example in the list is no longer used: take it out');
});

/**
 * Keys repeated inside the same object of a language file. JSON.parse keeps the last one without a
 * word, so the first text is lost and the code that uses it shows the other one.
 */
function duplicateKeys(text: string): string[] {
  const stack: (Set<string> | null)[] = [];
  const path: string[] = [];
  const found: string[] = [];
  let i = 0;
  const readString = (): string => {
    const start = i;
    i++;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      const s = readString();
      let j = i;
      while (/\s/.test(text[j] ?? '')) j++;
      const keys = stack.at(-1);
      if (text[j] === ':' && keys) {
        if (keys.has(s)) found.push([...path.slice(0, stack.length - 1), s].join('.'));
        keys.add(s);
        path[stack.length - 1] = s;
      }
      continue;
    }
    if (c === '{') stack.push(new Set());
    else if (c === '[') {
      stack.push(null);
      path[stack.length - 1] = '[]';
    }
    else if (c === '}' || c === ']') stack.pop();
    i++;
  }
  return found;
}

test('no language file repeats a key in the same object', async () => {
  assert.deepEqual(duplicateKeys('{"a": {"b": 1, "c": [{"b": 2}], "b": 3}, "d": {"b": 4}}'), ['a.b']);
  assert.deepEqual(duplicateKeys('{"p": {"q": {"r": 1}}, "s": [{"t": 1, "t": 2}]}'), ['s.[].t']);
  for (const lang of ['es', 'en']) {
    for (const file of await chunkFiles(lang)) {
      const text = await readFile(`${MESSAGES}/${lang}/${file}`, 'utf8');
      assert.deepEqual(duplicateKeys(text), [], `${lang}/${file}`);
    }
  }
});

test('a provider 400 that carries no known field has words, not its code', () => {
  assert.doesNotMatch(makeT('es')('providers.error.invalid'), /^providers\.error\./);
  assert.doesNotMatch(makeT('en')('providers.error.invalid'), /^providers\.error\./);
});
