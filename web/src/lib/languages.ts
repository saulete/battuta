import { StreamLanguage, type StreamParser } from '@codemirror/language';
import type { Extension } from '@codemirror/state';

/**
 * Which colouring a file gets in the editor («Más lenguajes»). The languages CodeMirror
 * has its own package for come with the editor; the rest come from `@codemirror/legacy-modes`, one
 * small piece per language, loaded only when a file of that language is opened (`loadLegacy`).
 * Only colouring: no checks, no completion.
 */
export type Builtin = 'javascript' | 'jsx' | 'typescript' | 'tsx' | 'markdown' | 'json' | 'css' | 'html' | 'python';
export type Legacy =
  | 'yaml' | 'toml' | 'sql' | 'shell' | 'dockerfile' | 'go' | 'rust' | 'java' | 'kotlin' | 'scala' | 'c' | 'cpp' | 'csharp'
  | 'objectivec' | 'dart' | 'ruby' | 'swift' | 'lua' | 'perl' | 'r' | 'properties' | 'nginx' | 'cmake' | 'diff' | 'xml'
  | 'clojure' | 'haskell' | 'powershell' | 'protobuf' | 'groovy' | 'julia' | 'erlang' | 'elm' | 'ocaml' | 'fsharp'
  | 'scheme' | 'commonlisp' | 'sass' | 'stylus' | 'vb' | 'vbscript' | 'pascal' | 'fortran' | 'tcl' | 'verilog' | 'vhdl'
  | 'crystal' | 'coffeescript' | 'gherkin' | 'jinja2' | 'dtd';
export type LanguageOf = { builtin: Builtin } | { legacy: Legacy } | null;

const BUILTIN_EXT: Record<string, Builtin> = {
  js: 'jsx', mjs: 'jsx', cjs: 'jsx', jsx: 'jsx', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  md: 'markdown', markdown: 'markdown', json: 'json', css: 'css', scss: 'css', html: 'html', htm: 'html',
  // Single-file components are HTML with a script and a style inside: the HTML package colours all three.
  vue: 'html', svelte: 'html', py: 'python', pyi: 'python',
};

const LEGACY_EXT: Record<string, Legacy> = {
  yml: 'yaml', yaml: 'yaml', toml: 'toml', sql: 'sql',
  sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell', dockerfile: 'dockerfile', containerfile: 'dockerfile',
  go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', scala: 'scala', sc: 'scala',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', 'c++': 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', ino: 'cpp',
  cs: 'csharp', m: 'objectivec', mm: 'objectivec', dart: 'dart',
  rb: 'ruby', rake: 'ruby', gemspec: 'ruby', ru: 'ruby', swift: 'swift', lua: 'lua', pl: 'perl', pm: 'perl', r: 'r',
  properties: 'properties', ini: 'properties', cfg: 'properties', env: 'properties',
  nginx: 'nginx', cmake: 'cmake', diff: 'diff', patch: 'diff',
  xml: 'xml', svg: 'xml', xsd: 'xml', xsl: 'xml', xslt: 'xml', plist: 'xml', csproj: 'xml', fsproj: 'xml', vbproj: 'xml', xaml: 'xml', rss: 'xml', atom: 'xml', wsdl: 'xml', kml: 'xml', gpx: 'xml',
  clj: 'clojure', cljs: 'clojure', cljc: 'clojure', edn: 'clojure', hs: 'haskell',
  ps1: 'powershell', psm1: 'powershell', psd1: 'powershell', proto: 'protobuf', groovy: 'groovy', gradle: 'groovy',
  jl: 'julia', erl: 'erlang', hrl: 'erlang', elm: 'elm', ml: 'ocaml', mli: 'ocaml', fs: 'fsharp', fsi: 'fsharp', fsx: 'fsharp',
  scm: 'scheme', ss: 'scheme', rkt: 'scheme', lisp: 'commonlisp', cl: 'commonlisp', el: 'commonlisp',
  sass: 'sass', styl: 'stylus', vb: 'vb', vbs: 'vbscript', pas: 'pascal',
  f: 'fortran', for: 'fortran', f90: 'fortran', f95: 'fortran', f03: 'fortran', f08: 'fortran', tcl: 'tcl',
  v: 'verilog', sv: 'verilog', svh: 'verilog', vhd: 'vhdl', vhdl: 'vhdl', cr: 'crystal', coffee: 'coffeescript',
  feature: 'gherkin', j2: 'jinja2', jinja: 'jinja2', jinja2: 'jinja2', dtd: 'dtd',
};

/** Files known by their whole name (any case), with no extension that tells. */
const LEGACY_NAME: Record<string, Legacy> = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile', 'cmakelists.txt': 'cmake', 'nginx.conf': 'nginx',
  '.bashrc': 'shell', '.bash_profile': 'shell', '.bash_aliases': 'shell', '.bash_logout': 'shell', '.profile': 'shell',
  '.zshrc': 'shell', '.zshenv': 'shell', '.zprofile': 'shell', '.zlogin': 'shell', '.envrc': 'shell',
  gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby', vagrantfile: 'ruby', guardfile: 'ruby', jenkinsfile: 'groovy',
  '.editorconfig': 'properties', '.npmrc': 'properties', '.gitconfig': 'properties', '.env': 'properties',
};

/** The program a script without extension names on its first line (`#!/usr/bin/env bash`). */
const SHEBANG: [RegExp, LanguageOf][] = [
  [/^(ba|z|k|da)?sh$/, { legacy: 'shell' }], [/^python[\d.]*$/, { builtin: 'python' }], [/^(node|deno|bun)$/, { builtin: 'jsx' }],
  [/^ruby$/, { legacy: 'ruby' }], [/^perl[\d.]*$/, { legacy: 'perl' }], [/^lua[\d.]*$/, { legacy: 'lua' }],
];

/**
 * The colouring of `path`: by its extension, then by its whole name (Dockerfile, Makefile has none:
 * there is no make mode), then for a file without extension by the program its first line names.
 */
export function languageOf(path: string, firstLine = ''): LanguageOf {
  const name = (path.split('/').pop() ?? path).toLowerCase();
  const byName = LEGACY_NAME[name];
  if (byName) return { legacy: byName };
  // Dockerfile.dev, Dockerfile.prod; .env.local, .env.example.
  if (/^(docker|container)file\./.test(name)) return { legacy: 'dockerfile' };
  if (/^\.env\./.test(name)) return { legacy: 'properties' };
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  if (ext) {
    const b = BUILTIN_EXT[ext];
    if (b) return { builtin: b };
    const l = LEGACY_EXT[ext];
    if (l) return { legacy: l };
    return null;
  }
  const m = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(firstLine);
  if (!m) return null;
  // `#!/usr/bin/env -S node --flags` and `#!/usr/bin/env python3`: the program after env.
  const prog = (m[1]!.endsWith('/env') ? (m[2] === '-S' ? /^#!\s*\S+\s+-S\s+(\S+)/.exec(firstLine)?.[1] : m[2]) : m[1])?.split('/').pop() ?? '';
  return SHEBANG.find(([re]) => re.test(prog))?.[1] ?? null;
}

/**
 * One loader per piece of `@codemirror/legacy-modes`, each a dynamic import with its own literal
 * path, so the bundler makes one small chunk per mode file and nothing of it goes in the page's
 * main file or in the editor's.
 */
const LOADERS: Record<Legacy, () => Promise<StreamParser<unknown>>> = {
  yaml: () => import('@codemirror/legacy-modes/mode/yaml').then((m) => m.yaml),
  toml: () => import('@codemirror/legacy-modes/mode/toml').then((m) => m.toml),
  sql: () => import('@codemirror/legacy-modes/mode/sql').then((m) => m.standardSQL),
  shell: () => import('@codemirror/legacy-modes/mode/shell').then((m) => m.shell),
  dockerfile: () => import('@codemirror/legacy-modes/mode/dockerfile').then((m) => m.dockerFile),
  go: () => import('@codemirror/legacy-modes/mode/go').then((m) => m.go),
  rust: () => import('@codemirror/legacy-modes/mode/rust').then((m) => m.rust),
  java: () => import('@codemirror/legacy-modes/mode/clike').then((m) => m.java),
  kotlin: () => import('@codemirror/legacy-modes/mode/clike').then((m) => m.kotlin),
  scala: () => import('@codemirror/legacy-modes/mode/clike').then((m) => m.scala),
  c: () => import('@codemirror/legacy-modes/mode/clike').then((m) => m.c),
  cpp: () => import('@codemirror/legacy-modes/mode/clike').then((m) => m.cpp),
  csharp: () => import('@codemirror/legacy-modes/mode/clike').then((m) => m.csharp),
  objectivec: () => import('@codemirror/legacy-modes/mode/clike').then((m) => m.objectiveC),
  dart: () => import('@codemirror/legacy-modes/mode/clike').then((m) => m.dart),
  ruby: () => import('@codemirror/legacy-modes/mode/ruby').then((m) => m.ruby),
  swift: () => import('@codemirror/legacy-modes/mode/swift').then((m) => m.swift),
  lua: () => import('@codemirror/legacy-modes/mode/lua').then((m) => m.lua),
  perl: () => import('@codemirror/legacy-modes/mode/perl').then((m) => m.perl),
  r: () => import('@codemirror/legacy-modes/mode/r').then((m) => m.r),
  properties: () => import('@codemirror/legacy-modes/mode/properties').then((m) => m.properties),
  nginx: () => import('@codemirror/legacy-modes/mode/nginx').then((m) => m.nginx),
  cmake: () => import('@codemirror/legacy-modes/mode/cmake').then((m) => m.cmake),
  diff: () => import('@codemirror/legacy-modes/mode/diff').then((m) => m.diff),
  xml: () => import('@codemirror/legacy-modes/mode/xml').then((m) => m.xml),
  clojure: () => import('@codemirror/legacy-modes/mode/clojure').then((m) => m.clojure),
  haskell: () => import('@codemirror/legacy-modes/mode/haskell').then((m) => m.haskell),
  powershell: () => import('@codemirror/legacy-modes/mode/powershell').then((m) => m.powerShell),
  protobuf: () => import('@codemirror/legacy-modes/mode/protobuf').then((m) => m.protobuf),
  groovy: () => import('@codemirror/legacy-modes/mode/groovy').then((m) => m.groovy),
  julia: () => import('@codemirror/legacy-modes/mode/julia').then((m) => m.julia),
  erlang: () => import('@codemirror/legacy-modes/mode/erlang').then((m) => m.erlang),
  elm: () => import('@codemirror/legacy-modes/mode/elm').then((m) => m.elm),
  ocaml: () => import('@codemirror/legacy-modes/mode/mllike').then((m) => m.oCaml),
  fsharp: () => import('@codemirror/legacy-modes/mode/mllike').then((m) => m.fSharp),
  scheme: () => import('@codemirror/legacy-modes/mode/scheme').then((m) => m.scheme),
  commonlisp: () => import('@codemirror/legacy-modes/mode/commonlisp').then((m) => m.commonLisp),
  sass: () => import('@codemirror/legacy-modes/mode/sass').then((m) => m.sass),
  stylus: () => import('@codemirror/legacy-modes/mode/stylus').then((m) => m.stylus),
  vb: () => import('@codemirror/legacy-modes/mode/vb').then((m) => m.vb),
  vbscript: () => import('@codemirror/legacy-modes/mode/vbscript').then((m) => m.vbScript),
  pascal: () => import('@codemirror/legacy-modes/mode/pascal').then((m) => m.pascal),
  fortran: () => import('@codemirror/legacy-modes/mode/fortran').then((m) => m.fortran),
  tcl: () => import('@codemirror/legacy-modes/mode/tcl').then((m) => m.tcl),
  verilog: () => import('@codemirror/legacy-modes/mode/verilog').then((m) => m.verilog),
  vhdl: () => import('@codemirror/legacy-modes/mode/vhdl').then((m) => m.vhdl),
  crystal: () => import('@codemirror/legacy-modes/mode/crystal').then((m) => m.crystal),
  coffeescript: () => import('@codemirror/legacy-modes/mode/coffeescript').then((m) => m.coffeeScript),
  gherkin: () => import('@codemirror/legacy-modes/mode/gherkin').then((m) => m.gherkin),
  jinja2: () => import('@codemirror/legacy-modes/mode/jinja2').then((m) => m.jinja2),
  dtd: () => import('@codemirror/legacy-modes/mode/dtd').then((m) => m.dtd),
};

/** Every language from `@codemirror/legacy-modes` the editor knows (for the tests). */
export const LEGACY_LANGUAGES = Object.keys(LOADERS) as Legacy[];

const loaded = new Map<Legacy, Promise<Extension>>();
/**
 * The colouring of a legacy language, fetched the first time a file of it opens and kept for the
 * page's life. A piece that fails to load (the server went away) is asked for again next time:
 * the file opens without colours meanwhile, never with an error.
 */
export function loadLegacy(id: Legacy): Promise<Extension> {
  let p = loaded.get(id);
  if (!p) {
    p = LOADERS[id]().then((parser) => StreamLanguage.define(parser));
    p.catch(() => loaded.delete(id));
    loaded.set(id, p);
  }
  return p;
}

/** Whether that language's piece has been asked for (the tests: nothing loads before a file of it opens). */
export const legacyRequested = (id: Legacy) => loaded.has(id);
