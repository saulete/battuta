import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

/**
 * The box that draws a page carries the templates' rules, never what they say to the sessions: a
 * guide is long, names web addresses as examples, and has no place inside a page or its download.
 */
test('the page engine never carries a template\'s guide', async () => {
  const r = await build({
    entryPoints: ['web/src/page-engine/main.tsx'], bundle: true, write: false, metafile: true, format: 'iife', minify: true, target: 'es2022',
    jsx: 'automatic', jsxImportSource: 'preact', loader: { '.json': 'json', '.woff2': 'empty', '.css': 'empty' }, outdir: 'out', logLevel: 'silent',
  });
  const out = Object.values(r.metafile.outputs).find((o) => o.entryPoint)!;
  const texts = Object.entries(out.inputs).filter(([f, v]) => /pages\/templates\/(texts\.ts|[^/]+\/texts\.ts)$/.test(f) && v.bytesInOutput > 0).map(([f]) => f);
  assert.deepEqual(texts, []);
});
