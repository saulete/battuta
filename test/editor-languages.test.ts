import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { LEGACY_LANGUAGES, languageOf, legacyRequested, loadLegacy } from '../web/src/lib/languages.ts';
import { tempDir } from './helpers.ts';

/**
 * «Más lenguajes»: which colouring each file gets, by extension, by its whole name and
 * by its first line; the languages of `@codemirror/legacy-modes` load only when a file of theirs
 * opens, each in its own small piece, never in the page's main file or the editor's.
 */
const root = fileURLToPath(new URL('..', import.meta.url));

test('the colouring of a file: by extension, by its whole name, by the program of its first line', () => {
  const of = (p: string, first = '') => languageOf(p, first);
  // Those that come with the editor stay as they were.
  assert.deepEqual(of('src/app.ts'), { builtin: 'typescript' });
  assert.deepEqual(of('src/App.tsx'), { builtin: 'tsx' });
  assert.deepEqual(of('a/b.mjs'), { builtin: 'jsx' });
  assert.deepEqual(of('README.MD'), { builtin: 'markdown' });
  assert.deepEqual(of('x.json'), { builtin: 'json' });
  assert.deepEqual(of('s.scss'), { builtin: 'css' });
  assert.deepEqual(of('Page.vue'), { builtin: 'html' });
  assert.deepEqual(of('tool.py'), { builtin: 'python' });
  // The new ones, by extension (any case).
  const ext: [string, string][] = [
    ['ci.yml', 'yaml'], ['k8s/deploy.YAML', 'yaml'], ['pyproject.toml', 'toml'], ['db/schema.sql', 'sql'], ['run.sh', 'shell'], ['x.bash', 'shell'], ['x.zsh', 'shell'],
    ['main.go', 'go'], ['lib.rs', 'rust'], ['App.java', 'java'], ['build.gradle.kts', 'kotlin'], ['a.c', 'c'], ['a.h', 'c'], ['a.cpp', 'cpp'], ['a.hpp', 'cpp'],
    ['Program.cs', 'csharp'], ['app.rb', 'ruby'], ['View.swift', 'swift'], ['init.lua', 'lua'], ['x.pl', 'perl'], ['analysis.R', 'r'],
    ['app.properties', 'properties'], ['setup.ini', 'properties'], ['site.nginx', 'nginx'], ['x.cmake', 'cmake'], ['fix.diff', 'diff'], ['fix.patch', 'diff'],
    ['pom.xml', 'xml'], ['icon.svg', 'xml'], ['Info.plist', 'xml'], ['core.clj', 'clojure'], ['Main.hs', 'haskell'], ['x.ps1', 'powershell'],
    ['api.proto', 'protobuf'], ['x.groovy', 'groovy'], ['x.jl', 'julia'], ['x.erl', 'erlang'], ['x.ml', 'ocaml'], ['x.fsx', 'fsharp'], ['x.scala', 'scala'],
    ['x.dart', 'dart'], ['x.m', 'objectivec'], ['login.feature', 'gherkin'], ['page.j2', 'jinja2'], ['x.coffee', 'coffeescript'], ['x.vhd', 'vhdl'],
  ];
  for (const [p, l] of ext) assert.deepEqual(of(p), { legacy: l }, p);
  // By the whole name: files that say what they are without an extension.
  const names: [string, string][] = [
    ['Dockerfile', 'dockerfile'], ['deploy/Dockerfile.prod', 'dockerfile'], ['Containerfile', 'dockerfile'], ['api.dockerfile', 'dockerfile'],
    ['CMakeLists.txt', 'cmake'], ['etc/nginx.conf', 'nginx'], ['Gemfile', 'ruby'], ['Rakefile', 'ruby'], ['Jenkinsfile', 'groovy'],
    ['.bashrc', 'shell'], ['.zshrc', 'shell'], ['.envrc', 'shell'], ['.editorconfig', 'properties'], ['.env', 'properties'], ['.env.local', 'properties'],
  ];
  for (const [p, l] of names) assert.deepEqual(of(p), { legacy: l }, p);
  // Without extension: the program its first line names.
  assert.deepEqual(of('bin/deploy', '#!/usr/bin/env bash'), { legacy: 'shell' });
  assert.deepEqual(of('bin/deploy', '#!/bin/sh -e'), { legacy: 'shell' });
  assert.deepEqual(of('bin/tool', '#!/usr/bin/env python3'), { builtin: 'python' });
  assert.deepEqual(of('bin/cli', '#!/usr/bin/env -S node --no-warnings'), { builtin: 'jsx' });
  assert.deepEqual(of('bin/x', '#!/usr/bin/env ruby'), { legacy: 'ruby' });
  // Nothing known: plain text, never a guess.
  assert.equal(of('notes.txt'), null);
  assert.equal(of('Makefile'), null, 'there is no make mode in legacy-modes');
  assert.equal(of('LICENSE'), null);
  assert.equal(of('bin/x', 'echo hi'), null);
  assert.equal(of('x.unknownext'), null);
  // The first line only counts without an extension.
  assert.equal(of('notes.txt', '#!/bin/sh'), null);
});

test('a legacy language loads only when asked for, once, and every one of them loads', async () => {
  assert.equal(legacyRequested('yaml'), false, 'nothing is fetched before a file of it opens');
  const a = loadLegacy('yaml');
  assert.equal(legacyRequested('yaml'), true);
  assert.equal(loadLegacy('yaml'), a, 'asked once, kept');
  for (const id of LEGACY_LANGUAGES) {
    const ext = await loadLegacy(id);
    assert.ok(ext && typeof ext === 'object', `${id} gives an extension`);
  }
  // No other module of the page imports a mode by itself: only languages.ts, with import().
  const src = await readFile(join(root, 'web/src/lib/languages.ts'), 'utf8');
  assert.doesNotMatch(src, /^import[^;]*legacy-modes/m, 'never a static import');
  assert.equal([...src.matchAll(/import\('@codemirror\/legacy-modes\/mode\/[a-z0-9]+'\)/g)].length, LEGACY_LANGUAGES.length);
  const editor = await readFile(join(root, 'web/src/lib/editor.ts'), 'utf8');
  assert.doesNotMatch(editor, /(from |import\()'@codemirror\/legacy-modes/);
});

test('the bundler gives each mode its own piece: none of them in the editor\'s chunk', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const r = await build({
      absWorkingDir: root, entryPoints: { editor: 'web/src/lib/editor.ts' }, outdir: dir, bundle: true, format: 'esm', splitting: true,
      minify: true, target: 'es2022', metafile: true, write: false, logLevel: 'silent',
    });
    const outputs = Object.entries(r.metafile.outputs);
    const entry = outputs.find(([, o]) => o.entryPoint === 'web/src/lib/editor.ts')!;
    const modeIn = (o: (typeof outputs)[number][1]) => Object.keys(o.inputs).filter((i) => i.includes('@codemirror/legacy-modes/mode/'));
    assert.deepEqual(modeIn(entry[1]), [], 'the editor does not carry any mode');
    // Each mode file in a chunk of its own (clike has C, Java, Kotlin…, all one file), but for the
    // helpers some of them share (simple-mode for Dockerfile and Rust; css's words for Sass).
    const helper = (i: string) => /\/mode\/(simple-mode|css)\.js$/.test(i);
    const withModes = outputs.filter(([, o]) => modeIn(o).length);
    for (const [name, o] of withModes) assert.ok(modeIn(o).filter((i) => !helper(i)).length <= 1, `${name}: ${modeIn(o).join(', ')}`);
    const files = new Set(withModes.flatMap(([, o]) => modeIn(o)));
    for (const m of ['yaml', 'toml', 'sql', 'shell', 'dockerfile', 'go', 'rust', 'clike']) assert.ok([...files].some((f) => f.endsWith(`/mode/${m}.js`)), `${m} has its piece`);
    // A small piece each: YAML is a few KB, never the whole package.
    const yaml = withModes.find(([, o]) => modeIn(o)[0]!.endsWith('/yaml.js'))!;
    assert.ok(yaml[1].bytes < 20_000, `yaml: ${yaml[1].bytes} bytes`);
  } finally { await cleanup(); }
});
