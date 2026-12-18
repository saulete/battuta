import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  AdoptError, BASELINE, KINDS, adopted, adoptedTotals, baselineText, countOf, lowered, measure, pendingIn, piecesOf, problems, readBaseline, scanCss, scanFile, scanTsx, screenPart,
  type Baseline, type Today,
} from '../scripts/check-design.ts';

test('the door: outside web/src/design/ only its doors are imported, in .tsx and .ts alike', () => {
  const screen = [
    "import { Button } from '../design/primitives.tsx';",
    "import { DesignIcon, type IconName } from '../design/Icon.tsx';",
    "import { NARROW_QUERY } from '../design/layout.ts';",
    "import { Button as B } from '../design/buttons.tsx';",
    "import type { Tone } from '../design/tone.ts';",
    "export { useFloating } from '../design/floating.ts';",
    "const lazy = () => import('../design/tabs.tsx');",
    "// import { X } from '../design/menus.tsx'; in a comment",
    "import '../design/tokens.css';",
  ].join('\n');
  const found = scanTsx(screen, 'web/src/screens/X.tsx').filter((f) => f.kind === 'import');
  assert.deepEqual(found.map((f) => `${f.line} ${f.text}`), [
    '4 import of web/src/design/buttons.tsx',
    '5 import of web/src/design/tone.ts',
    '6 import of web/src/design/floating.ts',
    '7 import of web/src/design/tabs.tsx',
  ]);
  assert.deepEqual(countOf(scanFile('web/src/shell/x.ts', "import { LAYOUT } from '../design/layout.ts';\nimport { raise } from '../design/floating.ts';")), { import: 1 });
  assert.deepEqual(scanTsx("import { useFloating } from './floating.ts';", 'web/src/design/menus.tsx'), [], 'behind the doors, the pieces use each other');
  const msg = problems({ loose: { 'web/src/x.tsx': { import: 1 } }, findings: { 'web/src/x.tsx': [{ kind: 'import', line: 4, text: 'import of web/src/design/buttons.tsx' }] }, notInDesign: { tokens: [], pieces: [] } }, { kinds: [...KINDS], loose: {}, notInDesign: { tokens: [], pieces: [] } });
  assert.match(msg[0]!, /^web\/src\/x\.tsx: 1 imports from behind the design system's doors, its ceiling is 0\. Use the design system's door: web\/src\/design\/primitives\.tsx/);
});

test('the pieces #/design shows are the components a door exports, not its types or constants', () => {
  const facade = [
    "export type { Tone } from './tone.ts';",
    "export { Button, IconButton, type ButtonProps } from './buttons.tsx';",
    "export { TooltipLayer, TIP_DELAY_MS } from './tooltip.tsx';",
    "export { useMedia } from './use-media.ts';",
    'export {',
    '  ColumnHead,',
    '  type ColumnHeadProps,',
    "} from './column.tsx';",
    'export function DesignIcon() {}',
  ].join('\n');
  assert.deepEqual(piecesOf(facade).sort(), ['Button', 'ColumnHead', 'DesignIcon', 'IconButton', 'TooltipLayer']);
});

/**
 * CONTRIBUTING, «Design scheme»: the page's sizes, colours, radii and page widths come from the
 * tokens and its buttons, tabs and badges from the pieces of `#/design`. The ratchet in
 * scripts/check-design.ts keeps how many loose values each file has; this test runs it on the
 * repository, and the quick check before a push always runs this test.
 */

const kinds = (findings: { kind: string }[]) => findings.map((f) => f.kind).sort();

test('CSS: a value written by hand counts, a token does not', () => {
  const css = [
    '/* font-size: 99px in a comment */',
    '.a { font-size: 12px; color: var(--s-muted); }',
    '.b { font-size: var(--s-text-ui); font-size: inherit; font-size: 1em; }',
    '.c:hover { font: 600 12.5px/1.4 var(--brand-font-sans); }',
    '.d { box-shadow: 0 1px 2px rgba(0,0,0,.1), 0 0 0 1px #fff; background: var(--fill, rgba(1,1,1,.1)); }',
    '.e { border-radius: 7px; border-top-left-radius: calc(var(--brand-radius) * .6); }',
    '.f { border-radius: var(--brand-radius); border-radius: 0; border-radius: 50%; border-radius: var(--a) var(--a) 0 0; }',
    '.i { border-top-left-radius: calc(var(--s-radius-lg) - 1px); }',
    '@media (max-width: 899.98px) {',
    '  .g { max-width: 1044px; width: min(620px, 100%); min-width: 240px; } }',
    '.h { max-width: var(--s-measure-doc, 740px); width: 100%; background: url(#mask); color: white; }',
  ].join('\n');
  const found = scanCss(css);
  assert.deepEqual(countOf(found), { 'font-size': 2, color: 3, radius: 2, width: 2 });
  assert.equal(found.find((f) => f.kind === 'width')!.line, 10, 'the line of the declaration, not of its media query');
  assert.ok(!found.some((f) => f.text.includes('99px')), 'a comment is not counted');
});

test('CSS: a property name with a digit is read too', () => {
  const found = scanCss(':root { --term-line-2: #3A4150; --x2: #ff0000; }');
  assert.deepEqual(countOf(found), { color: 2 });
  assert.deepEqual(found.map((f) => f.text), ['--term-line-2: #3A4150', '--x2: #ff0000']);
});

test('print.css: its paper part is left out, its screen part is read', () => {
  const source = [
    ':root { --print-ink: #000000; }',
    '@media screen { .x { color: #ff0000; } }',
    '@media print { .y { color: #00ff00; background: #123456; } }',
  ].join('\n');
  const screen = screenPart(source);
  assert.doesNotMatch(screen, /#000000|#00ff00|#123456/);
  assert.deepEqual(scanFile('web/styles/print.css', source).filter((f) => f.kind === 'color').map((f) => f.text), ['color: #ff0000']);
});

test('a var() is a token only when the token files define its name', () => {
  const known = new Set(['--s-text-doc', '--s-measure-doc', '--brand-radius', '--fill']);
  const css = [
    '.a { font-size: var(--s-text-doc, 14.5px); max-width: var(--s-measure-doc, 740px); border-radius: var(--brand-radius); }',
    '.b { --x: 12.5px; font-size: var(--x); }',
    '.c { font-size: var(--made-up, 12.5px); border-radius: var(--made-up-r); max-width: var(--made-up-w); }',
    '.d { background: var(--fill, rgba(1,1,1,.1)); color: var(--made-up-c, #fff); }',
  ].join('\n');
  const found = scanCss(css, known);
  assert.deepEqual(found.map((f) => `${f.line} ${f.kind}`), ['2 font-size', '3 font-size', '3 radius', '3 width', '4 color']);
  assert.deepEqual(scanTsx("const s = { fontSize: 'var(--made-up)' };", 'web/src/x.tsx', known).map((f) => f.kind), ['font-size']);
});

test('TSX: inline styles, colours and the old classes count; the rest of the code does not', () => {
  const tsx = [
    '// #139 in a comment, and class="btn" in another',
    'const a = <div style={{ fontSize: 12, maxWidth: 760, width: 24, borderRadius: \'var(--brand-radius)\' }} />;',
    'const b = <span style="font-size: 11px; color: #a84d08">x</span>;',
    'const c = <button class="btn btn-primary" onClick={go}>ok</button>;',
    'const d = <button class={`btnlink ${on ? \'is-on\' : \'\'}`} />;',
    'const e = <span class={[\'chip\', tone].join(\' \')} role="tab" />;',
    'const f = el.addEventListener(\'input\', go); const g = <input class="segbtn" />;',
    'const h = { pillClass: \'xbtn\', fontSize: \'var(--s-text-meta)\', width: `${w}px` };',
  ].join('\n');
  assert.deepEqual(kinds(scanTsx(tsx, 'web/src/screens/X.tsx')), ['badge', 'button', 'button', 'button', 'button', 'color', 'control', 'font-size', 'font-size', 'tabs', 'tabs', 'width']);
  const inDesign = kinds(scanTsx('const t = <button role="tab" />;', 'web/src/design/Tabs.tsx'));
  assert.deepEqual(inDesign, [], 'the design system builds its tabs; everyone else uses them');
});

test('TSX: a form control written by hand counts whatever its class; hidden, file and radio inputs do not', () => {
  const tsx = [
    'const a = <input class="bt-task-input" value={v} onInput={(e) => set(e.currentTarget.value)} />;',
    'const b = (',
    '  <select',
    '    class="whatever"',
    '    onChange={(e) => { if (x > 1) go(); }}',
    '    value={stage}',
    '  >',
    '    <option value="a">A</option>',
    '  </select>',
    ');',
    'const c = <textarea rows={4} />;',
    'const d = <input type={kind} />;',
    'const e = <input',
    '  onChange={(e) => pick(e.currentTarget.files)}',
    '  type="file" hidden />;',
    'const f = <input type="hidden" name="x" />;',
    'const g = <input type=\'radio\' name="r" />;',
    'const h = <input type={"checkbox"} />;',
    '// <input class="in-a-comment" />',
  ].join('\n');
  const found = scanTsx(tsx, 'web/src/screens/task-page/TaskForm.tsx').filter((f) => f.kind === 'control');
  assert.deepEqual(found.map((f) => `${f.line} ${f.text}`), [
    '1 <input>',
    '3 <select>',
    '11 <textarea>',
    '12 <input>',
    '18 <input type="checkbox">',
  ]);
  assert.deepEqual(kinds(scanTsx('const a = <input class="ds-input" />;', 'web/src/design/fields.tsx')), [], 'the pieces draw the controls');
});

test('TSX: a control\'s type is read only as a whole attribute; the image slider is left out', () => {
  const tsx = [
    'const a = <input data-type="radio" />;',
    'const b = <input aria-type="hidden" class="x" />;',
    'const c = <input title="choose type=\'file\'" />;',
    'const d = <input onChange={() => set({ type: \'hidden\' })} />;',
    'const e = <input type="range" min={0} max={100} />;',
    'const f = <input class="a" type="radio" data-type="text" />;',
  ].join('\n');
  const found = scanTsx(tsx, 'web/src/panels/ImageChanges.tsx').filter((x) => x.kind === 'control');
  assert.deepEqual(found.map((x) => x.line), [1, 2, 3, 4], 'an attribute ending in type, or a type inside a value or an expression, is not the type');
});

test('the page and empty old classes count under the piece that replaces them', () => {
  const found = scanTsx('<div class="page screen-head screen-title empty" />', 'web/src/x.tsx');
  assert.deepEqual(countOf(found), { page: 3, empty: 1 });
  assert.deepEqual(countOf(scanTsx('<div class="page" />', 'web/src/design/DesignScreen.tsx')), { page: 1 }, 'the design folder is not exempt from old classes');
});

test('a token leaving the scale counts as retired, in CSS and TSX, but not in a comment or a longer name', () => {
  const css = 'a { font-size: var(--s-text-group); border-radius: var(--s-sheet-radius, 14px); }\n/* var(--s-text-title) */\nb { font-size: var(--s-text-title-lg); c: var(--s-text-titles); }';
  assert.deepEqual(scanCss(css).filter((f) => f.kind === 'retired').map((f) => f.text), ['var(--s-text-group)', 'var(--s-sheet-radius)', 'var(--s-text-title-lg)']);
  assert.deepEqual(countOf(scanTsx('<b style={{ fontSize: \'var(--s-text-bar-title)\' }} />', 'web/src/x.tsx')), { retired: 1 });
  assert.deepEqual(countOf(scanCss('a { font-size: var(--s-text-label); }')), {}, 'a token of the scale is not retired');
});

test('the field family counts input, field, every *-field and switch under field', () => {
  const found = scanTsx('<div class="input field st-field switch mail-field ds-field design-field" />', 'web/src/x.tsx');
  assert.deepEqual(countOf(found), { field: 5 }, 'a new *-field counts; the design system and gallery classes do not');
  assert.deepEqual(pendingIn('<div class="st-field input" />'), {}, 'with the family adopted, nothing is pending');
});

const today = (loose: Today['loose'], tokens: string[] = [], pieces: string[] = []): Today => ({
  loose,
  findings: Object.fromEntries(Object.entries(loose).map(([f, c]) => [f, Object.entries(c).flatMap(([kind, n]) => Array.from({ length: n }, (_, i) => ({ kind: kind as never, line: i + 1, text: `${kind} here` })))])),
  notInDesign: { tokens, pieces },
});
const base: Baseline = { kinds: [...KINDS], loose: { 'web/a.css': { 'font-size': 3, radius: 1 }, 'web/b.tsx': { button: 2 } }, notInDesign: { tokens: ['--s-old'], pieces: ['Old'] } };
/** The same baseline before `tabs` was watched: a kind still to adopt. */
const beforeTabs: Baseline = { ...base, kinds: KINDS.filter((k) => k !== 'tabs') };

test('the ratchet: the same numbers pass; one more fails and says what to use', () => {
  assert.deepEqual(problems(today(base.loose, ['--s-old'], ['Old']), base), []);
  const up = problems(today({ 'web/a.css': { 'font-size': 4, radius: 1 }, 'web/b.tsx': { button: 2 } }, ['--s-old'], ['Old']), base);
  assert.equal(up.length, 1);
  assert.match(up[0]!, /^web\/a\.css: 4 font-size written by hand, its ceiling is 3\. Use a size of the scale: var\(--s-text-label\), -meta, -ui, -heading, -col-title or -page-title \(docs\/design\/pieces\.md\) \(line 1: font-size here/);
  assert.match(up[0]!, /CONTRIBUTING, «Design scheme»/);
  const fresh = problems(today({ ...base.loose, 'web/new.css': { color: 1 } }, ['--s-old'], ['Old']), base);
  assert.deepEqual(fresh.map((p) => p.split(':')[0]), ['web/new.css'], 'a new file starts at zero');
  assert.match(fresh[0]!, /Use a colour token/);
});

test('the ratchet: a number that goes down is lowered in the same change, and a file that goes leaves', () => {
  const down = today({ 'web/a.css': { 'font-size': 2, radius: 1 } }, ['--s-old'], ['Old']);
  const found = problems(down, base);
  assert.equal(found.length, 2);
  assert.match(found[0]!, /web\/a\.css: 2 font-size .* ceiling is 3: lower it in the same change \(npm run check:design -- --lower\)/);
  assert.match(found[1]!, /web\/b\.tsx: 0 button/);
  const low = lowered(down, base);
  assert.deepEqual(low.loose, { 'web/a.css': { 'font-size': 2, radius: 1 } });
  assert.deepEqual(problems(down, low), []);
  // A number that went up keeps its ceiling: --lower never raises one.
  const mixed = lowered(today({ 'web/a.css': { 'font-size': 1, radius: 5 }, 'web/b.tsx': { button: 2 } }, ['--s-old'], ['Old']), base);
  assert.deepEqual(mixed.loose, { 'web/a.css': { 'font-size': 1, radius: 1 }, 'web/b.tsx': { button: 2 } });
});

test('#/design: a new token or piece is shown there; one shown leaves the list', () => {
  const found = problems(today(base.loose, ['--s-old', '--s-new'], ['Old', 'Fresh']), base);
  assert.deepEqual(found.map((p) => p.split(' ')[0]), ['--s-new', 'Fresh']);
  assert.match(found[0]!, /is not shown in #\/design: show it in web\/src\/design\/DesignScreen\.tsx/);
  const shown = problems(today(base.loose, [], ['Old']), base);
  assert.match(shown[0]!, /^--s-old is shown in #\/design now: take it off notInDesign\.tokens/);
  assert.deepEqual(lowered(today(base.loose, [], ['Old']), base).notInDesign, { tokens: [], pieces: ['Old'] });
});

test('--adopt: a kind the baseline never watched enters with today\'s counts; nothing else moves', () => {
  // Today a new file and an old one use the kind just enforced, and one number went up meanwhile.
  const now = today({ 'web/a.css': { 'font-size': 5, radius: 1, tabs: 2 }, 'web/b.tsx': { button: 2 }, 'web/c.tsx': { tabs: 1 } }, ['--s-old'], ['Old']);
  assert.match(problems(now, beforeTabs)[0]!, /^tabs is a kind the brake enforces that the baseline does not watch: adopt it in the same change \(npm run check:design -- --adopt tabs\)/);
  const took = adopted(now, beforeTabs, ['tabs']);
  assert.deepEqual(took.loose, { 'web/a.css': { 'font-size': 3, radius: 1, tabs: 2 }, 'web/b.tsx': { button: 2 }, 'web/c.tsx': { tabs: 1 } });
  assert.deepEqual(took.kinds, [...KINDS], 'the kind is watched from now on');
  assert.deepEqual(took.notInDesign, base.notInDesign);
  assert.equal(adoptedTotals(now, ['tabs']), 'tabs 3', 'the total adopted, to compare with --report on main');
  assert.match(problems(now, took)[0]!, /^web\/a\.css: 5 font-size written by hand, its ceiling is 3\./, 'the number that went up still fails');
  // A kind already watched only goes down; a kind the brake does not know cannot be written.
  assert.throws(() => adopted(now, beforeTabs, ['font-size']), (e: Error) => e instanceof AdoptError && /font-size is already watched by the baseline: it can only go down/.test(e.message));
  assert.throws(() => adopted(now, beforeTabs, ['nope']), (e: Error) => e instanceof AdoptError && /nope is not a kind of the brake/.test(e.message));
  // Two kinds, one of them wrong: nothing is adopted, the valid one neither.
  assert.throws(() => adopted(now, beforeTabs, ['tabs', 'nope']), AdoptError);
  assert.deepEqual(beforeTabs.kinds, KINDS.filter((k) => k !== 'tabs'), 'the baseline given is left as it was');
});

test('--adopt: a kind lowered to zero everywhere stays watched and cannot be adopted again', () => {
  // The last colour written by hand is cleaned: --lower takes it out of the counts, not off the list.
  const withColour: Baseline = { ...base, loose: { ...base.loose, 'web/b.tsx': { button: 2, color: 1 } } };
  const clean = lowered(today(base.loose, ['--s-old'], ['Old']), withColour);
  assert.deepEqual(clean.loose['web/b.tsx'], { button: 2 });
  assert.ok(clean.kinds.includes('color'));
  // Fifty colours come back: they fail, and --adopt refuses to let them in.
  const back = today({ ...base.loose, 'web/a.css': { 'font-size': 3, radius: 1, color: 40 }, 'web/new.css': { color: 12 } }, ['--s-old'], ['Old']);
  assert.equal(problems(back, clean).length, 2);
  assert.throws(() => adopted(back, clean, ['color']), (e: Error) => e instanceof AdoptError && /color is already watched by the baseline: it can only go down \(--lower\), even from zero/.test(e.message));
});

test('the baseline keeps one line per file, in a fixed format', () => {
  const text = baselineText(base);
  assert.match(text, /\n {4}"web\/a\.css": \{"font-size":3,"radius":1\},\n/);
  assert.deepEqual(JSON.parse(text), base);
});

test('the repository: no file has more loose values than its baseline, and the baseline is in its own format', async () => {
  const root = process.cwd();
  const saved = readBaseline(root);
  assert.equal(await readFile(BASELINE, 'utf8'), baselineText(saved), `${BASELINE} is written as baselineText writes it (npm run check:design -- --lower)`);
  assert.deepEqual(problems(await measure(root), saved), []);
});
