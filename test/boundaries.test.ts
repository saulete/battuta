import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { listFiles } from './scan.ts';
import { codeOf, countAssistantNames, countReads } from './assistant-boundary.ts';
import { KNOWN_ASSISTANTS } from '../src/shared/assistants.ts';
import { screenPart } from '../scripts/check-design.ts';

const SYSTEM_ONLY = ['node:fs', 'fs', 'node:fs/promises', 'fs/promises', 'node:child_process', 'child_process', 'node:os', 'os', 'node:sqlite'];
const ENGINE_ONLY = ['@anthropic-ai/claude-agent-sdk', '@agentclientprotocol/sdk'];
const importsOf = (text: string) => [...text.matchAll(/(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => m[1] ?? m[2] ?? m[3]!);

/**
 * The imports a module evaluates when it loads. `import type`, an `import { type X }` whose names are
 * all types, and `import()` are left out: the first two vanish when compiled and the last one loads
 * later, so none of them can fail on the order two modules are initialised in.
 */
const runtimeImportsOf = (text: string): string[] =>
  [...text.matchAll(/^\s*(?:import|export)\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm)]
    .filter((m) => {
      const clause = m[1] ?? '';
      if (/^type\s/.test(clause)) return false;
      const brace = clause.match(/\{([\s\S]*)\}/);
      const outside = clause.replace(/\{[\s\S]*\}/, '').replace(/,/g, '').trim();
      if (!brace || outside) return true;
      const names = brace[1]!.split(',').map((s) => s.trim()).filter(Boolean);
      return !(names.length && names.every((n) => n.startsWith('type ')));
    })
    .map((m) => m[2] ?? m[3]!);

test('the SDK is imported only in src/engine, and fs/child_process/os/sqlite only in src/system (and an app\'s own code)', async () => {
  const files = [...(await listFiles('src')), ...(await listFiles('web/src'))].filter((f) => /\.tsx?$/.test(f));
  const bad: string[] = [];
  for (const f of files) {
    // An app keeps its own files with Node's own modules, as an installed one would (CONTRIBUTING, Architecture).
    const inSystem = f.startsWith(`src${sep}system${sep}`) || f.startsWith(`src${sep}apps${sep}`);
    const inEngine = f.startsWith(`src${sep}engine${sep}`);
    for (const spec of importsOf(await readFile(f, 'utf8'))) {
      if (SYSTEM_ONLY.includes(spec) && !inSystem) bad.push(`${f} imports ${spec}`);
      if (ENGINE_ONLY.some((p) => spec === p || spec.startsWith(p + '/')) && !inEngine) bad.push(`${f} imports ${spec}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('Postgres is a test engine only: the core never imports pg', async () => {
  const files = (await listFiles('src')).filter((f) => /\.tsx?$/.test(f));
  const bad: string[] = [];
  for (const f of files) for (const spec of importsOf(await readFile(f, 'utf8'))) if (spec === 'pg' || spec.startsWith('pg/')) bad.push(`${f} imports ${spec}`);
  assert.deepEqual(bad, []);
});

test('the system layer does not take values from the core', async () => {
  const files = (await listFiles('src/system')).filter((f) => /\.tsx?$/.test(f));
  const core = resolve('src/core') + sep;
  const bad: string[] = [];
  for (const f of files) {
    for (const spec of runtimeImportsOf(await readFile(f, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      if (resolve(dirname(f), spec).startsWith(core)) bad.push(`${f} -> ${spec}`);
    }
  }
  assert.deepEqual(bad, []);
});

/**
 * What an app's code may take (docs/spec.md, «Aplicaciones»): its own files, Node's own modules, and of
 * Battuta only types from the door of core/apps (`import type`); its page and its templates' views the
 * two page doors and preact. The test apps keep it as an app outside the core must.
 */
const APP_ROOTS = ['test/fixtures/apps/example', 'test/fixtures/apps/probe', 'test/fixtures/apps/held'];
const PAGE_DOORS = ['@battuta/app-kit/web', '@battuta/app-kit/page', 'preact', 'preact/hooks', 'preact/jsx-runtime', '@preact/signals'];

/** Why one import of an app's file is not its to take; null when it is. */
function appImportProblem(file: string, root: string, spec: string, typeOnly: boolean): string | null {
  if (spec.startsWith('node:')) return null;
  if (PAGE_DOORS.includes(spec)) return /^(page|templates)[\\/]/.test(relative(root, file)) ? null : 'a page door outside its page and views';
  if (!spec.startsWith('.')) return 'a package (its shapes come from the kit\'s `z`)';
  const at = resolve(dirname(file), spec);
  if (at === resolve(root) || at.startsWith(resolve(root) + sep)) return null;
  if (at === resolve('src/core/apps/index.ts') && typeOnly) return null;
  return 'Battuta\'s code (only types, from src/core/apps/index.ts)';
}

test('an app takes nothing of Battuta but types from the door of core/apps: the test apps', async () => {
  const bad: string[] = [];
  for (const root of APP_ROOTS) {
    for (const f of (await listFiles(root)).filter((x) => /\.tsx?$/.test(x))) {
      const text = await readFile(f, 'utf8');
      const runtime = new Set(runtimeImportsOf(text));
      for (const spec of importsOf(text)) {
        const why = appImportProblem(f, root, spec, !runtime.has(spec));
        if (why) bad.push(`${f} imports ${spec}: ${why}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('the app boundary rule catches what it must', () => {
  const root = 'test/fixtures/apps/example';
  const f = join(root, 'server/service.ts');
  const core = '../../../../../src';
  assert.equal(appImportProblem(f, root, 'node:fs/promises', false), null);
  assert.equal(appImportProblem(f, root, './lib/text.ts', false), null);
  assert.equal(appImportProblem(f, root, '../shared/types.ts', false), null);
  assert.equal(appImportProblem(f, root, `${core}/core/apps/index.ts`, true), null);
  assert.match(appImportProblem(f, root, `${core}/core/apps/index.ts`, false) ?? '', /only types/);
  assert.match(appImportProblem(f, root, `${core}/shared/text-match.ts`, false) ?? '', /Battuta's code/);
  assert.match(appImportProblem(f, root, `${core}/core/data-store.ts`, true) ?? '', /Battuta's code/);
  assert.match(appImportProblem(f, root, 'zod', false) ?? '', /package/);
  assert.match(appImportProblem(f, root, '@battuta/app-kit/web', false) ?? '', /outside its page/);
  assert.equal(appImportProblem(join(root, 'page/index.tsx'), root, '@battuta/app-kit/web', false), null);
});

test('the fake engine is pure: no system module, its disk comes in through a dependency', async () => {
  const text = await readFile('src/engine/fake.ts', 'utf8');
  const bad = importsOf(text).filter((spec) => spec.includes('/system/') || spec.startsWith('node:fs') || spec === 'fs' || spec === 'fs/promises');
  assert.deepEqual(bad, []);
});

test('the page never imports server code', async () => {  const files = (await listFiles('web/src')).filter((f) => /\.tsx?$/.test(f));
  const bad: string[] = [];
  for (const f of files) {
    for (const spec of importsOf(await readFile(f, 'utf8'))) {
      if (/src\/(system|server|engine|core)\//.test(spec) || spec.startsWith('node:')) bad.push(`${f} imports ${spec}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('no runtime import cycles in src/ or web/src/ (CONTRIBUTING, Architecture)', async () => {
  const files = [...(await listFiles('src')), ...(await listFiles('web/src'))].filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'));
  const absolute = new Map(files.map((f) => [resolve(f), f.split(sep).join('/')]));
  const known = new Set(absolute.keys());
  const targetOf = (from: string, spec: string): string | null => {
    const target = resolve(dirname(from), spec);
    return [target, `${target}.ts`, `${target}.tsx`, join(target, 'index.ts'), join(target, 'index.tsx'), target.replace(/\.js$/, '.ts'), target.replace(/\.js$/, '.tsx')].find((c) => known.has(c)) ?? null;
  };
  const graph = new Map<string, string[]>();
  for (const file of known) {
    const out: string[] = [];
    for (const spec of runtimeImportsOf(await readFile(file, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      const target = targetOf(file, spec);
      if (target) out.push(target);
    }
    graph.set(file, out);
  }
  // Tarjan's strongly connected components: one with more than one module is a cycle.
  let next = 0;
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const stacked = new Set<string>();
  const cycles: string[][] = [];
  const visit = (v: string): void => {
    order.set(v, next); low.set(v, next); next++;
    stack.push(v); stacked.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!order.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); }
      else if (stacked.has(w)) low.set(v, Math.min(low.get(v)!, order.get(w)!));
    }
    if (low.get(v) !== order.get(v)) return;
    const component: string[] = [];
    let w: string;
    do { w = stack.pop()!; stacked.delete(w); component.push(w); } while (w !== v);
    if (component.length > 1) cycles.push(component.map((f) => absolute.get(f)!).sort());
  };
  for (const file of known) if (!order.has(file)) visit(file);
  const found = cycles.map((c) => c.join(', ')).join('\n');
  assert.deepEqual(cycles, [], `runtime import cycles (CONTRIBUTING, «Architecture»: none):\n${found}`);
});

/**
 * A feature folder of src/core with a door (`index.ts`) is entered only through it, and at most its
 * error types (`errors.ts`): CONTRIBUTING, «Architecture». Its tests may reach a pure piece on its
 * own, so test/ is left out. The imports that already go behind a door are listed here; the list
 * only shrinks.
 */
const BEHIND_DOORS: readonly string[] = [
  'src/core/prefs.ts -> src/core/levels/schema.ts',
  'src/wiring/engine.ts -> src/core/levels/migrate.ts',
  'src/wiring/session-tools.ts -> src/core/team/tools.ts',
  // The team's note for the session's start, taken out of wiring.ts with the rest of that text: its
  // door would make a cycle (session-proposals imports the door, the tools import session-proposals).
  'src/wiring/session-context.ts -> src/core/team/tools.ts',
];

test('outside a src/core folder with a door, only the door is imported', async () => {
  const core = join('src', 'core');
  const doors = (await listFiles(core)).filter((f) => f.endsWith(`${sep}index.ts`) && dirname(dirname(f)) === core).map((f) => dirname(f));
  const files = [...(await listFiles('src')), ...(await listFiles('web/src')), ...(await listFiles('scripts'))].filter((f) => /\.tsx?$/.test(f));
  const behind: string[] = [];
  for (const f of files) {
    for (const spec of importsOf(await readFile(f, 'utf8'))) {
      if (!spec.startsWith('.')) continue;
      const target = resolve(dirname(f), spec);
      for (const door of doors) {
        const folder = resolve(door);
        if (resolve(f).startsWith(folder + sep) || !target.startsWith(folder + sep)) continue;
        const name = relative(folder, target);
        if (name === 'index.ts' || name === 'errors.ts') continue;
        behind.push(`${f.split(sep).join('/')} -> ${relative('.', target).split(sep).join('/')}`);
      }
    }
  }
  const added = behind.filter((b) => !BEHIND_DOORS.includes(b));
  const gone = BEHIND_DOORS.filter((b) => !behind.includes(b));
  assert.deepEqual(added, [], `imports behind a folder's door (import from its index.ts, exporting what is needed there):\n${added.join('\n')}`);
  assert.deepEqual(gone, [], `no longer behind the door, take them off BEHIND_DOORS in test/boundaries.test.ts:\n${gone.join('\n')}`);
});

test('nothing in src/core reads process.env: the environment comes from wiring, like the clock', async () => {
  const files = (await listFiles('src/core')).filter((f) => /\.tsx?$/.test(f));
  const bad: string[] = [];
  for (const f of files) {
    if (/\bprocess\s*\.\s*env\b|\bprocess\s*\[\s*['"]env['"]\s*\]/.test(codeOf(await readFile(f, 'utf8')))) bad.push(f.split(sep).join('/'));
  }
  assert.deepEqual(bad, []);
});

test('no hard-coded user or system paths in the code', async () => {
  const files = [...(await listFiles('src')), ...(await listFiles('web/src')), ...(await listFiles('scripts'))].filter((f) => /\.(tsx?|css|json)$/.test(f));
  const bad: string[] = [];
  const patterns = [/\/Users\//, /\/home\/[a-z]/, /\/private\/tmp/, /[A-Z]:\\\\/, /~\/Library/];
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    for (const p of patterns) if (p.test(text)) bad.push(`${f} matches ${p}`);
  }
  assert.deepEqual(bad, []);
});

/**
 * A screen colour written by hand in a file the page loads. The literal exceptions are declared once
 * in shell/shared.css as custom properties; print.css is loaded on screen too, so only its paper
 * part (`@media print` and the `--print-*` tokens) is left out. Everything else must use a token.
 */
const hasLooseColour = (path: string, source: string): boolean => {
  let text = path.endsWith('print.css') ? screenPart(source) : source;
  if (path.endsWith('shared.css')) text = text.replace(/^\s*--[\w-]+\s*:[^;]+;/gm, '');
  return /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/.test(text);
};

test('screen colours live in tokens.css, save the literal exceptions', async () => {
  // The scale's colours live in tokens.css. The literal exceptions that have no scale step
  // (paper, terminal, token columns, lightbox, diff, shadow, the ink on amber) are declared once in
  // shell/shared.css as custom properties; print.css keeps only its paper part out. The design brake
  // counts those exceptions.
  const files = (await listFiles('web')).filter((f) => /\.(css|tsx)$/.test(f) && !f.endsWith('tokens.css'));
  const bad: string[] = [];
  for (const f of files) if (hasLooseColour(f, await readFile(f, 'utf8'))) bad.push(f);
  assert.deepEqual(bad, []);
});

test('print.css: a screen colour fails the boundary, a paper one does not', () => {
  assert.equal(hasLooseColour('web/styles/print.css', '@media screen { .x { color: #ff0000; } }'), true);
  assert.equal(hasLooseColour('web/styles/print.css', ':root { --print-ink: #000000; } @media print { .x { color: #ff0000; } }'), false);
});

test('the Library\'s disk code receives its folders as data: no paths of its own, no environment', async () => {
  const files = ['src/system/library-files.ts', 'src/system/zip-write.ts', 'src/core/library.ts', 'src/core/library-bridge.ts', 'src/core/library-tools.ts', 'src/core/skill-format.ts'];
  const bad: string[] = [];
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    for (const spec of importsOf(text)) if (/paths\.ts$|^(node:)?os$/.test(spec)) bad.push(`${f} imports ${spec}`);
    if (/process\.env|homedir\(|BATTUTA_HOME|\.battuta\b|~\/\.claude/.test(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))) bad.push(`${f} finds a folder by itself`);
  }
  assert.deepEqual(bad, []);
});

test('Historial\'s disk code receives its folder and environment as data (in multiuser, each person\'s folder)', async () => {
  const files = [
    'src/system/history.ts', 'src/core/history.ts', 'src/server/routes/history.ts',
    // Documental: its index file, hidden git and environment come from wiring too.
    'src/system/doc-index.ts', 'src/system/doc-index-worker.ts', 'src/system/worker-host.ts', 'src/core/doc-search.ts',
    // The conversations' index: its file comes from wiring; its lines, from the reader door.
    'src/system/search-index.ts', 'src/system/search-index-worker.ts', 'src/system/search-index-thread.ts', 'src/core/search.ts',
  ];
  const bad: string[] = [];
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    for (const spec of importsOf(text)) if (/paths\.ts$|^(node:)?os$/.test(spec)) bad.push(`${f} imports ${spec}`);
    if (/process\.env|homedir\(|BATTUTA_HOME|\.battuta\b|~\/\.claude/.test(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))) bad.push(`${f} finds a folder by itself`);
  }
  assert.deepEqual(bad, []);
});


/**
 * Outside an assistant's translator (src/engine), nothing reads Claude Code's tool names or the
 * fields of a tool's own input (spec 3): the page and the server decide by the neutral view.
 * What still does is listed with how many reads it has today and the stage that takes them out;
 * the test fails if a file not listed reads one, or a listed one reads more.
 */
const STILL_READS: Record<string, { reads: number; until: string }> = {
  // «Permitir siempre» rules keep Claude Code's syntax until they are saved per assistant (1b).
  'src/core/permissions.ts': { reads: 4, until: '1b: rules per assistant' },
  'web/src/screens/SettingsModels.tsx': { reads: 1, until: '1b: rules per assistant' },
  // Questions and plans still come in Claude Code's own shape; the raw input card shows it all.
  'web/src/components/AskCard.tsx': { reads: 9, until: '1b: neutral questions and plans' },
  // Te toca's «1–n contestar» counts the options of the waiting questions (was YourTurn.tsx).
  'web/src/inbox/TurnKeyLegend.tsx': { reads: 1, until: '1b: neutral questions and plans' },
  // For a tab older than the neutral view left open across an update, the activity line's plain
  // fields (2): those go the version after the next one (moved out of sessions.ts).
  'src/core/session-runtime/events.ts': { reads: 2, until: 'legacy activity fields' },
  // The answer to a question reads its questions in Claude Code's shape (moved out of sessions.ts).
  'src/core/session-runtime/asks.ts': { reads: 2, until: '1b: neutral questions and plans' },
  // They read Claude Code's transcripts and hooks, which stay Claude Code's until the reader stage.
  'src/core/history.ts': { reads: 7, until: 'the reader behind the contract' },
  'src/core/generated.ts': { reads: 24, until: 'the reader behind the contract' },
  'src/core/activity.ts': { reads: 8, until: 'the reader behind the contract' },
  'src/core/external.ts': { reads: 1, until: 'the reader behind the contract' },
  // Cloud routines are Claude Code's own (RemoteTrigger through a hidden session): they stay so.
  'src/core/cloud.ts': { reads: 3, until: 'never: cloud routines are Claude Code\'s' },
  // Opaque: Battuta's own show_file tool, and the first text of a tool the view does not describe.
  'src/shared/show-file.ts': { reads: 1, until: 'never: Battuta\'s own tool' },
  'web/src/format.ts': { reads: 1, until: 'never: an opaque fallback' },
  // Not a read: the GenAI conventions' attribute `gen_ai.input.messages` (the person's message).
  'src/core/tracing/spans.ts': { reads: 1, until: 'never: an attribute name of the conventions' },
};

test('outside the translators, no Claude tool names and no reads of a tool\'s own input', async () => {
  const roots = ['src/core', 'src/server', 'src/shared', 'src/mcp', 'web/src', 'src/wiring'];
  const files = ['src/wiring.ts', ...(await Promise.all(roots.map((r) => listFiles(r)))).flat().filter((x) => /\.tsx?$/.test(x))];
  const bad: string[] = [];
  for (const f of files) {
    const key = f.split(sep).join('/');
    const n = countReads(await readFile(f, 'utf8'));
    const allowed = STILL_READS[key]?.reads ?? 0;
    // Exactly the count: one that goes down is written down here, so it cannot creep back up.
    if (n !== allowed) bad.push(`${key}: ${n} reads (listed ${allowed})`);
  }
  assert.deepEqual(bad, []);
});

/**
 * Outside an assistant's translator (src/engine) and the assistants' own table
 * (src/shared/assistants.ts), no code decides by an assistant's name (spec 5, CONTRIBUTING «Battuta
 * does it, not one assistant»): an assistant is a row of the capability table, a trait or a piece of
 * data, never an `if (assistant === …)`, so that a third one does not fall into another's branch.
 * What still does is listed with today's count and the stage that lowers it, or `never` and why it is
 * not a branch. A file not listed must give 0 and a listed one exactly its number: the count only
 * goes down.
 *
 * It counts a whole literal (not `opencodeVersion` nor `'claude-codex'`, nor a name quoted inside a
 * message), the switches named after an assistant, and its fields and unquoted keys. `src/engine/`,
 * the assistants' table and the tests are left out.
 */
const STILL_NAMES: Record<string, { names: number; until: string }> = {
  'scripts/container-opencode-drive.ts': { names: 7, until: 'never: a script that drives OpenCode\'s own container' },
  'src/core/assistant-settings.ts': { names: 32, until: 'Asistentes · later: each assistant\'s switch and saved choices, from the register' },
  'src/core/cloud.ts': { names: 5, until: 'never: cloud routines are Claude Code\'s' },
  'src/core/launch-commands.ts': { names: 1, until: 'never: `readsClaudeFolders` is a field of the assistant\'s own command table, read as data' },
  'src/core/library-bridge.ts': { names: 3, until: 'Asistentes · later: the bridge of each assistant' },
  'src/core/library.ts': { names: 1, until: 'Asistentes · later: the bridge of each assistant' },
  'src/core/model-choice/query.ts': { names: 1, until: 'Asistentes · later: model queries by assistant' },
  'src/core/opencode-effort.ts': { names: 2, until: 'Asistentes · later: effort by the assistant\'s trait' },
  'src/core/opencode-launch.ts': { names: 6, until: 'never: OpenCode\'s own folder and free provider' },
  'src/core/permissions.ts': { names: 1, until: 'Asistentes · later: rules per assistant' },
  'src/core/providers/presets.ts': { names: 16, until: 'Asistentes · later: providers by the assistant table' },
  'src/core/providers/service.ts': { names: 17, until: 'Asistentes · later: providers by the assistant table' },
  'src/core/recipes.ts': { names: 2, until: 'Asistentes · later: a project\'s or Claude Code\'s own recipe, only for Claude Code' },
  'src/core/routine-calendar.ts': { names: 2, until: 'Asistentes · later: the plan of each assistant' },
  'src/core/routine-templates.ts': { names: 2, until: 'Asistentes · later: templates by assistant' },
  'src/core/routines.ts': { names: 7, until: 'Asistentes · later: the plan\'s limit, which only Claude Code\'s runs spend' },
  'src/core/session-proposals.ts': { names: 4, until: 'Asistentes · later: proposals by assistant' },
  // What sessions ask of their assistant, moved out of sessions.ts.
  'src/core/session-assistants.ts': { names: 2, until: 'never: the default engine is Claude Code\'s (whose engine `engine` is, and who takes its traits), and transcripts\' value is a trait\'s value' },
  // Questions and permissions, and adopting, moved out of sessions.ts.
  'src/core/session-runtime/asks.ts': { names: 2, until: 'never: two values of the rulesSyntax trait' },
  'src/core/session-runtime/outside.ts': { names: 1, until: 'never: a session born outside is read from Claude Code\'s files (adopt)' },
  'src/core/short-question.ts': { names: 8, until: 'Asistentes · later: the short question by assistant' },
  'src/core/startup.ts': { names: 11, until: 'Asistentes · later: the readiness of each assistant from the register, Claude Code first' },
  'src/core/tasks/setup.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'src/core/tasks/tool-free.ts': { names: 2, until: 'Asistentes · later: the input schema from the assistant table' },
  'src/core/team/tools.ts': { names: 5, until: 'Asistentes · later: team tools by assistant' },
  'src/core/tenancy.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'src/core/usage.ts': { names: 1, until: 'Asistentes · later: its branch' },
  // Moved out of wiring.ts with their names (each assistant's switch in Ajustes).
  'src/server/routes/assistant-settings.ts': { names: 11, until: 'Asistentes · later: each assistant\'s switch in Ajustes, from the register' },
  'src/server/routes/connectors.ts': { names: 4, until: 'Asistentes · later: connector sources from the assistant table' },
  'src/server/routes/external.ts': { names: 9, until: 'Asistentes · later: outside sessions of each assistant, behind the reader' },
  'src/server/routes/tasks.ts': { names: 2, until: 'Asistentes · later: the input schema from the assistant table' },
  'src/shared/api/assistants.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'src/shared/api/automation.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'src/shared/api/library.ts': { names: 1, until: 'Asistentes · later: use AssistantId' },
  'src/shared/api/routines.ts': { names: 4, until: 'Asistentes · later: use AssistantId' },
  'src/shared/api/state.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'src/shared/backup-rules.ts': { names: 4, until: 'never: the backup tree of OpenCode' },
  'src/shared/chat.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'src/shared/connectors.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'src/shared/instructions.ts': { names: 8, until: 'Asistentes · later: instruction files from the assistant table' },
  'src/shared/models.ts': { names: 1, until: 'never: Claude\'s refs are the provider\'s' },
  'src/system/assistant-import.ts': { names: 3, until: 'Asistentes · later: the import of each assistant\'s own configuration' },
  'src/system/backup-read.ts': { names: 6, until: 'never: the backup tree of OpenCode' },
  'src/system/backup-write.ts': { names: 11, until: 'Asistentes · later: the backup copies OpenCode\'s folders and filters Claude\'s sessions' },
  'src/system/claude-cli.ts': { names: 1, until: 'Asistentes · later: the other assistants looked for on the PATH, from the assistant table' },
  'src/system/files.ts': { names: 2, until: 'never: OpenCode\'s sign-ins and settings in the list of credential stores no panel opens, by their folders' },
  'src/system/doctor.ts': { names: 1, until: 'Asistentes · later: the status of each assistant' },
  'src/system/opencode-erase.ts': { names: 1, until: 'never: OpenCode\'s own folder inside its data folder, where its log is' },
  'src/system/opencode-release.ts': { names: 7, until: 'never: the OpenCode release (files, sizes, hashes)' },
  'src/system/restore-apply.ts': { names: 3, until: 'never: the backup tree of OpenCode' },
  'src/system/restore-summary.ts': { names: 1, until: 'never: the backup\'s manifest of Claude\'s conversations' },
  'src/wiring.ts': { names: 5, until: 'Asistentes · later: each assistant\'s settings, start-up, models and proposals' },
  // The app's state and the assistants' switches in Ajustes, moved out of wiring.ts with their names.
  'src/wiring/app-state.ts': { names: 29, until: 'Asistentes · later: each assistant\'s switch, settings and state from the register' },
  // The table of each assistant in the wiring, as src/shared/assistants.ts is of their capabilities.
  'src/wiring/assistant-erasers.ts': { names: 6, until: 'never: where each assistant keeps its conversations, given to its own entry in the register' },
  'src/wiring/assistant-registry.ts': { names: 16, until: 'never: the register, each assistant\'s switch, engine, launch and eraser in its entry' },
  'src/wiring/assistants.ts': { names: 43, until: 'Asistentes · later: OpenCode\'s program and the short question by assistant' },
  // Moved out of wiring.ts with the start's cleanup of the automations: a session record kept aside
  // stands in as an open one, with the assistant an old record has.
  'src/wiring/automation/startup.ts': { names: 1, until: 'Asistentes · later: the stand-in session\'s assistant from the table' },
  'src/wiring/background.ts': { names: 6, until: 'never: cloud routines are Claude Code\'s; Asistentes · later: outside sessions of each assistant' },
  // Moved out of wiring.ts with the outside sessions, whose routes take in Claude Code's only while it
  // is on: the route's own key for that switch.
  'src/wiring/deliverables.ts': { names: 1, until: 'Asistentes · later: outside sessions of each assistant' },
  // The engine and the start-up, moved out of wiring.ts with their names (each assistant's switch,
  // its readiness and its default, the Anthropic key, Claude's catalog).
  'src/wiring/engine.ts': { names: 34, until: 'Asistentes · later: each assistant\'s switch, start-up and models from the register' },
  // The core's routes, moved out of wiring.ts with their names: a proposed session's assistant, and OpenCode's switch in Ajustes.
  'src/wiring/http/core-routes.ts': { names: 5, until: 'Asistentes · later: proposals by assistant, and each assistant\'s switch in Ajustes from the register' },
  // The work routes, moved out of wiring.ts with their names: Uso of the outside sessions (Claude Code's), and Calendario without Claude Code's cloud routines while it is off.
  'src/wiring/http/work-routes.ts': { names: 2, until: 'Asistentes · later: usage by assistant, and cloud routines are Claude Code\'s' },
  // Moved out of wiring.ts with its names (OpenCode's switch).
  'src/wiring/opencode-switch.ts': { names: 3, until: 'Asistentes · later: each assistant\'s switch from the register' },
  // The routines' mount, moved out of wiring.ts with their names: which assistant a routine's model fits.
  'src/wiring/routines.ts': { names: 6, until: 'Asistentes · later: a routine\'s assistant and model from the register' },
  // The session tools, moved out of wiring.ts with their names (the proposer's assistant in
  // propose_routine, the providers that serve OpenCode for the team tools).
  'src/wiring/session-tools.ts': { names: 6, until: 'Asistentes · later: each assistant\'s proposals and models' },
  // The SessionManager options and their mount, moved out of wiring.ts with their names: folder trust's
  // first look is for Claude Code's sessions, and the providers checked at start are each assistant's default's.
  'src/wiring/sessions.ts': { names: 5, until: 'Asistentes · later: folder trust by the assistant\'s trait, and each assistant\'s default from the register' },
  // The page API, split into pieces: each assistant name stays with its zone.
  'web/src/api/automation.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'web/src/api/routines.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'web/src/assistants.ts': { names: 6, until: 'Asistentes · later: the page\'s switch' },
  'web/src/builder/AutomatePanel.tsx': { names: 1, until: 'Asistentes · later: its branch' },
  'web/src/builder/form-model.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'web/src/builder/routine-builder.ts': { names: 2, until: 'Asistentes · later: use AssistantId' },
  'web/src/components/composer/launch.tsx': { names: 4, until: 'Asistentes · later: the page\'s switch' },
  'web/src/components/composer/NoAssistant.tsx': { names: 2, until: 'Asistentes · later: the page\'s switch' },
  'web/src/components/ConnectionBar.tsx': { names: 2, until: 'Asistentes · later: the plan of each assistant' },
  'web/src/components/EngineSelectors.tsx': { names: 1, until: 'Asistentes · later: the model choice in the selectors' },
  'web/src/components/ModelPicker.tsx': { names: 1, until: 'never: OpenCode\'s free-models switch' },
  'web/src/components/Pill.tsx': { names: 2, until: 'Asistentes · later: the assistant list from the table' },
  'web/src/components/ProposalCard.tsx': { names: 4, until: 'Asistentes · later: the proposal\'s assistant' },
  'web/src/components/RoutineForm.tsx': { names: 7, until: 'Asistentes · later: its branches' },
  'web/src/components/SessionProposalCard.tsx': { names: 3, until: 'Asistentes · later: the proposal\'s assistant' },
  'web/src/components/TryOpencode.tsx': { names: 9, until: 'Asistentes · later: the turn-on card from the table' },
  'web/src/events.ts': { names: 3, until: 'Asistentes · later: page on/off from the table' },
  'web/src/inbox/turn-rows.ts': { names: 2, until: 'Asistentes · later: the plan of each assistant' },
  'web/src/model-names.ts': { names: 1, until: 'never: a provider\'s name' },
  'web/src/models.ts': { names: 6, until: 'Asistentes · later: Claude Code\'s presets and providers, the first ready assistant' },
  'web/src/panels/InstructionsPanel.tsx': { names: 2, until: 'Asistentes · later: page on/off from the table' },
  'web/src/routine-calendar.ts': { names: 4, until: 'Asistentes · later: page on/off from the table' },
  'web/src/routine-draft.ts': { names: 4, until: 'Asistentes · later: the draft\'s assistant from the table' },
  'web/src/routines.ts': { names: 12, until: 'Asistentes · later: its branches' },
  'web/src/screens/automate-vista.tsx': { names: 10, until: 'Asistentes · later: the routine\'s assistant in the builder' },
  'web/src/screens/Library.tsx': { names: 4, until: 'Asistentes · later: the bridge of each assistant' },
  'web/src/screens/NewRoutine.tsx': { names: 1, until: 'Asistentes · later: its branch' },
  // Carried from «Prepara Battuta» when the first time became one screen: «Probar gratis» offered, and Claude Code's install page.
  'web/src/screens/first-run/FirstRun.tsx': { names: 1, until: 'Asistentes · later: page on/off from the table' },
  'web/src/screens/first-run/assistant.tsx': { names: 1, until: 'Asistentes · later: page on/off from the table' },
  'web/src/screens/ProjectHome.tsx': { names: 2, until: 'Asistentes · later: page on/off from the table' },
  'web/src/screens/Projects.tsx': { names: 10, until: 'Asistentes · later: page on/off from the table' },
  'web/src/screens/Recipes.tsx': { names: 11, until: 'Asistentes · later: recipes by the assistant that runs them' },
  'web/src/screens/routines/local-detail.tsx': { names: 8, until: 'Asistentes · later: routines by the assistant that runs them' },
  'web/src/screens/routines/settings/run-section.tsx': { names: 3, until: 'Asistentes · later: the assistant\'s switch in Ajustes' },
  'web/src/screens/routines/settings/run.tsx': { names: 4, until: 'Asistentes · later: the model and place of a routine\'s runs' },
  'web/src/screens/routines/screen.tsx': { names: 6, until: 'Asistentes · later: routines by the assistant that runs them' },
  'web/src/screens/routines-cloud.tsx': { names: 1, until: 'never: the cloud routines are Claude Code\'s' },
  'web/src/screens/RoutinesCalendar.tsx': { names: 4, until: 'Asistentes · later: page on/off from the table' },
  'web/src/screens/session-pane/head.tsx': { names: 1, until: 'Asistentes · later: the model label each assistant names (modelOf)' },
  'web/src/screens/session-pane/outside.tsx': { names: 2, until: 'never: a session born outside is read from Claude Code\'s files (outsideSummary); Asistentes · later: its branches' },
  'web/src/screens/settings-provider-card.tsx': { names: 8, until: 'Asistentes · later: providers by the assistant that serves them' },
  'web/src/screens/SettingsConnectors.tsx': { names: 3, until: 'Asistentes · later: connector sources from the assistant table' },
  'web/src/screens/SettingsLevels.tsx': { names: 5, until: 'Asistentes · later: levels per assistant' },
  'web/src/screens/SettingsModels.tsx': { names: 59, until: 'Asistentes · later: the page\'s switch and the default model menu' },
  'web/src/screens/Status.tsx': { names: 18, until: 'Asistentes · later: the status card from the table' },
  'web/src/screens/task-page/TaskForm.tsx': { names: 4, until: 'Asistentes · later: the task\'s assistant from the table' },
  'web/src/screens/task-page/TaskMeta.tsx': { names: 4, until: 'Asistentes · later: the task\'s assistant from the table' },
  'web/src/screens/Usage.tsx': { names: 8, until: 'Asistentes · later: usage by assistant' },
  'web/src/sessions.ts': { names: 5, until: 'Asistentes · later: page on/off from the table' },
  'web/src/startup.ts': { names: 8, until: 'Asistentes · later: the page\'s switch' },
  'web/src/status-actions.ts': { names: 2, until: 'Asistentes · later: the status of each assistant' },
  'web/src/usage.ts': { names: 7, until: 'Asistentes · later: page on/off from the table' },
  'web/src/warnings.ts': { names: 4, until: 'Asistentes · later: page on/off from the table' },
};

const nameProblems = (files: { key: string; text: string }[]): string[] => {
  const bad: string[] = [];
  for (const f of files) {
    const n = countAssistantNames(f.text);
    const allowed = STILL_NAMES[f.key]?.names ?? 0;
    // Exactly the count: a literal taken out is written down here, so it cannot creep back up.
    if (n !== allowed) bad.push(`${f.key}: ${n} names (listed ${allowed})`);
  }
  return bad;
};

test('outside the translators, no code decides by an assistant\'s name', async () => {
  const roots = ['src', 'web/src', 'scripts'];
  const files = (await Promise.all(roots.map((r) => listFiles(r)))).flat()
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
    .map((f) => f.split(sep).join('/'))
    .filter((f) => !f.startsWith('src/engine/') && f !== 'src/shared/assistants.ts');
  const bad = nameProblems(await Promise.all(files.map(async (key) => ({ key, text: await readFile(key, 'utf8') }))));
  assert.deepEqual(bad, [], `assistant names outside src/engine (take the branch to a capability or a trait, or list the file in STILL_NAMES with its number):\n${bad.join('\n')}`);
  // A file taken off the table or deleted leaves no ghost row.
  const gone = Object.keys(STILL_NAMES).filter((k) => !files.includes(k));
  assert.deepEqual(gone, [], `not a file any more, take it off STILL_NAMES:\n${gone.join('\n')}`);
});

test('the assistant-name brake fails a new file, and a count that goes down without the table', () => {
  assert.deepEqual(nameProblems([{ key: 'src/core/example.ts', text: "if (assistant === 'opencode') run();" }]), ['src/core/example.ts: 1 names (listed 0)']);
  assert.deepEqual(nameProblems([{ key: 'src/core/cloud.ts', text: 'export const x = 1;' }]), ['src/core/cloud.ts: 0 names (listed 5)']);
});

test('the assistant-name rule catches what it must, and not a comment, a key or a longer word', () => {
  assert.equal(countAssistantNames("if (assistant === 'opencode') run();"), 1);
  assert.equal(countAssistantNames("switch (assistant) { case 'claude-code': break; }"), 1);
  assert.equal(countAssistantNames("const a = x ?? 'claude-code';"), 1);
  assert.equal(countAssistantNames("if (ref.includes('opencode')) y();"), 1);
  assert.equal(countAssistantNames('const t = `opencode`;'), 1);
  assert.equal(countAssistantNames('const a = "opencode";'), 1, 'double quotes');
  assert.equal(countAssistantNames("const a = ['opencode'];"), 1, 'an element of a list');
  assert.equal(countAssistantNames('if (opencodeOn()) z();'), 1);
  assert.equal(countAssistantNames('if (claudeOn()) z();'), 1);
  assert.equal(countAssistantNames('if (isClaudeRef(ref)) z();'), 1);
  assert.equal(countAssistantNames('if (claudeReady && !opencodeAvailable()) z();'), 2, 'a switch of the pattern');
  assert.equal(countAssistantNames('appState.value?.opencode?.on'), 1);
  assert.equal(countAssistantNames('appState.value?.claudeCode?.on'), 1);
  assert.equal(countAssistantNames('o.claude.on'), 1);
  assert.equal(countAssistantNames('const x = { opencode: true };'), 1, 'an unquoted key');
  assert.equal(countAssistantNames('const { opencode, claudeCode } = s;'), 2, 'shorthand and destructuring');
  assert.equal(countAssistantNames('f({ opencode })'), 1);
  assert.equal(countAssistantNames('const s = `${assistantName(\'claude-code\')}`;'), 1, 'code inside ${…}');
  assert.equal(countAssistantNames('const s = `${appState.opencode}`;'), 1, 'a field inside ${…}');
  assert.equal(countAssistantNames('// opencode, claude-code, opencodeOn()\n/* .opencode */ ok();'), 0);
  assert.equal(countAssistantNames('const v = opencodeVersion;'), 0);
  assert.equal(countAssistantNames('const v = opencodeRelease;'), 0, 'a longer word is not a switch');
  assert.equal(countAssistantNames("tr('status.opencode.ready')"), 0, 'a translation key is not a field');
  assert.equal(countAssistantNames('const m = "use \'opencode\' here";'), 0, 'a name quoted inside a message');
  assert.equal(countAssistantNames('const s = "claude-codex";'), 0);
  assert.equal(countAssistantNames('const s = `opencode-${v}`;'), 0);
  assert.equal(countAssistantNames("const re = /'/; opencodeOn();"), 1, 'a quote in a regex does not swallow the code after it');
  assert.equal(countAssistantNames("const x = <p>Don't</p>; opencodeOn();"), 1, 'nor a quote in JSX text');
  assert.equal(countAssistantNames('<p><b>a</b>{opencodeOn() && <i>x</i>}</p>'), 1, 'nor each closing tag in JSX');
  assert.equal(countAssistantNames("<span>a</span><Pill tone='opencode'/>"), 1);
  assert.equal(countAssistantNames('setOpencodeOn(true);'), 1, 'the setter of the switch');
  assert.equal(countAssistantNames('setClaudeCodeOn(false);'), 1);
});

test('the Instrucciones tab asks the table of instruction files, never an assistant\'s name', async () => {
  const code = codeOf(await readFile('web/src/panels/InstructionsPanel.tsx', 'utf8'));
  for (const id of KNOWN_ASSISTANTS) assert.equal(code.includes(`'${id}'`) || code.includes(`"${id}"`) || code.includes(`\`${id}\``), false, `the tab names ${id}`);
  // Which assistants the person has comes from the table's module too, never read here.
  assert.doesNotMatch(code, /capabilities\??\.opencode/);
  assert.match(code, /from '\.\.\/\.\.\/\.\.\/src\/shared\/instructions\.ts'/);
});

test('the boundary rule catches what it must, and not a comment', () => {
  assert.equal(countReads("if (name === 'Bash') run();"), 1);
  assert.equal(countReads('const p = item.input.file_path;'), 2, 'a read of the input and a Claude field');
  assert.equal(countReads("const i = (w.input ?? {}) as X; i['cmd'];"), 1);
  assert.equal(countReads('const v = viewOf(item); v.detail?.command;'), 0);
  assert.equal(countReads("// Edit, 'Bash' and file_path named in a comment\n/* old_string */ ok();"), 0);
  assert.equal(countReads('JSON.stringify(item.input, null, 2)'), 0, 'showing the raw input is not reading it');
  assert.equal(countReads('const i = ask.input;\nuse(i.command);'), 1, 'an alias');
  assert.equal(countReads('const { command } = item.input;'), 1, 'destructuring');
  assert.equal(countReads('item.input!.command'), 1);
  assert.equal(countReads("const accept = 'image/*'; if (x.name === 'Edit') y();"), 1, 'a /* inside a string is not a comment');
  assert.equal(countReads("const u = 'https://x'; z('RemoteTrigger');"), 1, 'nor a // inside one');
});

test('the register of ACP extensions stays within its limit (spec 3)', async () => {
  const { ACP_EXTENSIONS, ACP_EXTENSIONS_MAX } = await import('../src/engine/acp/extensions.ts');
  assert.ok(ACP_EXTENSIONS.length <= ACP_EXTENSIONS_MAX, `${ACP_EXTENSIONS.length} extensions: look at the decision again`);
  // Every `_…` method and every `_meta` key the ACP code names, in any of its files, is in the register.
  const files = (await listFiles('src/engine/acp')).filter((f) => /\.ts$/.test(f) && !f.endsWith('extensions.ts'));
  for (const f of files) {
    const code = await readFile(f, 'utf8');
    const named = [...code.matchAll(/['"`]_([a-z][a-z/_-]*)['"`]/g), ...code.matchAll(/_meta\??\.\s*([A-Za-z_][\w]*)/g), ...code.matchAll(/_meta\??\.?\[\s*['"`]([^'"`]+)['"`]\s*\]/g)].map((m) => m[1]!);
    for (const n of named) assert.ok(ACP_EXTENSIONS.some((e) => (e.names as readonly string[]).includes(n)), `${f}: ${n} is not in the register`);
  }
});
