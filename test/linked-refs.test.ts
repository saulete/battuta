import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hrefRef, linkRefsOf, LINK_REFS_MAX, LINK_TEXT_MAX } from '../src/shared/path-refs.ts';

/**
 * The files an answer names, read from its text as the chat reads them (links, pictures, code spans,
 * paths in running text): the same paths for the page's buttons and for the copies Battuta keeps at
 * the end of a turn.
 */

test('the files an answer names: links, pictures, code spans and paths in running text, once each, in order', () => {
  const text = [
    'Listo. Mira [el informe](.battuta-tmp/informe.md) y la ![gráfica](.battuta-tmp/g.png).',
    'El plan está en `docs/plan.md` y el cambio en src/app.ts:42.',
    'Otra vez [el informe](.battuta-tmp/informe.md#resumen). Web: https://example.com/a.md y [web](https://x.org/b.pdf).',
  ].join('\n');
  assert.deepEqual(linkRefsOf(text), ['.battuta-tmp/informe.md', '.battuta-tmp/g.png', 'docs/plan.md', 'src/app.ts']);
});

test('a code block is not a mention, and an address is decoded as the page decodes it', () => {
  assert.deepEqual(linkRefsOf('```\ncat .battuta-tmp/x.md\n```\n[a](docs/Informe%20mensual.pdf)'), ['docs/Informe mensual.pdf']);
  assert.deepEqual(linkRefsOf('~~~md\n![x](a.png)\n~~~'), []);
  assert.deepEqual(linkRefsOf(''), []);
});

test('a link\'s address as a file: no scheme, no anchor alone, no query, decoded', () => {
  assert.deepEqual(hrefRef('docs/a.md#L12'), { path: 'docs/a.md', line: 12 });
  assert.equal(hrefRef('#arriba'), null);
  assert.equal(hrefRef('mailto:a@b.c'), null);
  assert.equal(hrefRef('a.md?x=1'), null);
  assert.equal(hrefRef('%E0%A4%A'), null);
});

/**
 * What linear time means here, measured so that neither the machine nor its load decides it: the same
 * text sixteen times longer costs about sixteen times as much (×16), where a quadratic reading costs
 * about 256 (×256); the line between them is ×64, four times from each. Both lengths stay within what is
 * read (LINK_TEXT_MAX).
 *
 * - **The CPU this process spent** (`process.cpuUsage`), not the clock: time other processes take while
 *   the machine is busy is not counted.
 * - **Per call, over calls repeated until they took BATCH_MS:** a system whose CPU time moves in steps
 *   of several milliseconds (Windows) still gives the cost of one short call, and a slower core for a
 *   moment is averaged in.
 * - **The best of three, interleaved:** what is left of chance goes the same way for both lengths.
 */
const FACTOR = 16;
const LINEAR_RATIO_MAX = 64;
const BATCH_MS = 30;

test('a text full of brackets, fences or backticks is read in linear time: never seconds that stop the server', () => {
  const rep = (unit: string) => (chars: number) => unit.repeat(Math.floor(chars / unit.length));
  const cases: { name: string; make: (chars: number) => string }[] = [
    { name: '[[[…', make: rep('[') },
    { name: '[a]([a](…', make: rep('[a](') },
    { name: '[a](b[a](b…', make: rep('[a](b') },
    { name: '](](…', make: rep('](') },
    { name: 'x](bbb…', make: (chars) => 'x](' + 'b'.repeat(chars - 3) },
    { name: '```\\n```\\n…', make: rep('```\n') },
    { name: '```…', make: rep('`') },
    { name: '[x](a.md) …', make: rep('[x](a.md) ') },
  ];
  /** CPU time per call of this process, in ms, over calls repeated until they took BATCH_MS. */
  const perCall = (text: string) => {
    const start = process.cpuUsage();
    let calls = 0;
    let used = 0;
    do {
      linkRefsOf(text);
      calls++;
      const d = process.cpuUsage(start);
      used = (d.user + d.system) / 1000;
    } while (used < BATCH_MS);
    return used / calls;
  };
  for (const c of cases) {
    const short = c.make(LINK_TEXT_MAX / FACTOR);
    const long = c.make(LINK_TEXT_MAX);
    let s = Infinity;
    let b = Infinity;
    for (let i = 0; i < 3; i++) { s = Math.min(s, perCall(short)); b = Math.min(b, perCall(long)); }
    const ratio = b / s;
    assert.ok(ratio < LINEAR_RATIO_MAX, `${c.name}: ${short.length} characters in ${s.toFixed(3)} ms of CPU, ${long.length} in ${b.toFixed(3)} ms: ×${ratio.toFixed(1)} (linear is about ×${FACTOR}, quadratic about ×${FACTOR * FACTOR}; at most ×${LINEAR_RATIO_MAX})`);
  }
  // Past the most read, nothing more: a link far down is not taken.
  assert.deepEqual(linkRefsOf(`${' '.repeat(LINK_TEXT_MAX)}[x](docs/a.md)`), []);
  assert.equal(linkRefsOf(Array.from({ length: LINK_REFS_MAX + 50 }, (_, i) => `\`d/f${i}.md\``).join(' ')).length, LINK_REFS_MAX);
});
