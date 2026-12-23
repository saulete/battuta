import { build, type BuildOptions, type Message, type Plugin, type PluginBuild } from 'esbuild';
import { readFile, realpath } from 'node:fs/promises';
import { join, resolve as resolvePath, sep } from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import { hashFiles, writeBuildStamp, type BuiltApp, type LeftApp } from '../src/system/build-stamp.ts';
import { namedAppFolders, readAppFolder, type FoundApp } from '../src/system/app-folders.ts';
import { appCopiesRoot, readCopies } from '../src/system/app-copies.ts';
import { resolvePaths } from '../src/system/paths.ts';
import { APP_MANIFEST, checkManifest, reservedIds } from '../src/core/apps/index.ts';
import { CONTRACT_VERSION, loadExtension } from '../src/core/extension.ts';

/**
 * The page's build (docs/spec.md, «Aplicaciones»): the page into `web/dist` (app.js + app.css) with
 * the screens of the apps the installation names, the page engine beside it, and the stamp that says
 * what went in. The apps come from where the start takes them (`BATTUTA_APP_PATHS`, the extension's
 * `apps` and the copies installed from the page); each one's texts, templates and page entry are imported after the built-in apps, through
 * `web/src/apps/installed.ts`, and its templates with their views and words into the page engine,
 * through `web/src/page-engine/installed.ts`. Its screens import the page only through
 * `@battuta/app-kit/web` and `@battuta/app-kit/page`, its templates nothing of Battuta, its views only
 * `@battuta/app-kit/page`; each gets the page's own preact: one copy of each.
 */

type Env = Record<string, string | undefined>;

const inside = (p: string, folder: string) => p === folder || p.startsWith(folder + sep);
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Resolved from the core, not from the app's folder. */
const FROM_CORE = 'battuta-core';
const TEXTS = 'battuta-app-texts';

/** The names of the page's icon set (web/src/design/Icon.tsx), read from the file the page draws them with. */
async function iconNames(root: string): Promise<Set<string>> {
  const out = await build({
    absWorkingDir: root, entryPoints: ['web/src/design/Icon.tsx'], bundle: true, write: false, format: 'esm',
    jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'silent',
    plugins: [{
      name: 'no-drawing',
      setup(b) {
        b.onResolve({ filter: /^preact(\/.*)?$/ }, (a) => ({ path: a.path, namespace: 'no-drawing' }));
        b.onLoad({ filter: /.*/, namespace: 'no-drawing' }, () => ({ contents: 'export const jsx = () => null, jsxs = () => null, Fragment = null;', loader: 'js' }));
      },
    }],
  });
  const mod = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.text).toString('base64')}`)) as { ICON_NAMES: string[] };
  return new Set(mod.ICON_NAMES);
}

/** An app the build takes: every file its screens read (by real path, all inside its folder), its manifest too. */
export type ToBuild = FoundApp & { files: string[] };

/** Why an app is left out, with the files of it read so far (a change in them may change that). */
class LeftOut extends Error {
  readonly files: readonly string[];
  constructor(message: string, files: readonly string[]) { super(message); this.files = files; }
}

const DOOR = /^@battuta\/app-kit\/web$/;
/** The box's door: what an app's template views draw with (web/src/page-engine/kit.ts). */
const BOX_DOOR = /^@battuta\/app-kit\/page$/;
const PAGE_PREACT = /^(preact|@preact\/signals)(\/.*)?$/;
/** A door as an app is read alone against it: its names, with nothing behind them. */
const DOOR_NAMES = 'battuta-door';
const LOADERS = { '.json': 'json', '.woff2': 'file', '.woff': 'file', '.ttf': 'file' } as const;
const PAGE: BuildOptions = { bundle: true, target: 'es2022', jsx: 'automatic', jsxImportSource: 'preact' };

/** The names each door has today, as a module that only has them. */
async function doorNames(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [name, file] of [['@battuta/app-kit/web', pageDoor(root)], ['@battuta/app-kit/page', boxDoor(root)]] as const) {
    const r = await build({ entryPoints: [file], outdir: root, write: false, metafile: true, format: 'esm', logLevel: 'silent' });
    const names = Object.values(r.metafile.outputs).flatMap((o) => o.exports);
    out.set(name, `const x = null; export { ${names.map((n) => `x as ${n}`).join(', ')} };`);
  }
  return out;
}

/**
 * Every file an app's screens read: its page entry and its texts bundled alone, with the door and
 * preact left to the page. Each must be inside its folder by its real path (as its entries are,
 * src/system/app-folders.ts): one outside it (another folder, a link that leads out, a package above
 * its folder) would go into the page without the stamp seeing it change, so the app is left out.
 */
/**
 * The files one part of an app reads, bundled alone with only `left` to the page: its screens take
 * both doors and preact; its templates nothing (they also run on the server); its views the box's door
 * and preact. Anything else from Battuta does not resolve, and the app is left out; so is one that
 * takes a name a door no longer has (a newer contract), which would fail the whole page's build.
 */
async function partFiles(a: FoundApp, entries: readonly string[], left: readonly RegExp[], doors: ReadonlyMap<string, string>): Promise<string[]> {
  try {
    const out = await build({
      ...PAGE, absWorkingDir: a.folder, outdir: join(a.folder, 'dist'), write: false, metafile: true, format: 'esm', loader: LOADERS, logLevel: 'silent',
      stdin: { contents: entries.map((f) => `import ${JSON.stringify(f)};`).join('\n'), resolveDir: a.folder, loader: 'js' },
      plugins: [{
        name: 'app-alone',
        setup(b) {
          for (const filter of left) b.onResolve({ filter }, (x) => (doors.has(x.path) ? { path: x.path, namespace: DOOR_NAMES } : { path: x.path, external: true }));
          b.onLoad({ filter: /.*/, namespace: DOOR_NAMES }, (x) => ({ contents: doors.get(x.path)!, loader: 'js' }));
        },
      }],
    });
    return Object.keys(out.metafile.inputs).filter((k) => k !== '<stdin>' && !k.startsWith(`${DOOR_NAMES}:`)).map((k) => resolvePath(a.folder, k));
  } catch (e) {
    const where = ((e as { errors?: Message[] }).errors ?? []).flatMap((m) => (m.location?.file ? [resolvePath(a.folder, m.location.file)] : []));
    throw new LeftOut(said(e), [...entries, ...where.filter((f) => inside(f, a.folder))]);
  }
}

async function appFiles(a: FoundApp, doors: ReadonlyMap<string, string>): Promise<string[]> {
  const texts = a.messages ? [join(a.messages, 'es.json'), join(a.messages, 'en.json')] : [];
  const inputs = [
    ...(a.page ? await partFiles(a, [a.page, ...texts], [DOOR, BOX_DOOR, PAGE_PREACT], doors) : texts),
    ...(a.templates ? await partFiles(a, [a.templates], [], doors) : []),
    ...(a.views ? await partFiles(a, [a.views], [BOX_DOOR, PAGE_PREACT], doors) : []),
  ];
  const real = await Promise.all(inputs.map((f) => realpath(f).catch(() => f)));
  const away = real.find((f) => !inside(f, a.folder));
  const mine = real.filter((f) => inside(f, a.folder));
  if (away) throw new LeftOut(`its screens read ${away}, outside its folder: from Battuta it takes only @battuta/app-kit/web, @battuta/app-kit/page and preact`, mine);
  return [...new Set([join(a.folder, APP_MANIFEST), ...mine])].sort();
}

/**
 * The apps the installation names that have screens, as the build takes them; the ones it leaves out,
 * with why. Where an app folder may be is the start's rule (src/wiring/apps.ts): outside the data
 * folder and the projects folder of this environment.
 */
export async function appsToBuild(root: string, env: Env): Promise<{ apps: ToBuild[]; left: LeftApp[] }> {
  const paths = resolvePaths(env);
  const extension = env.BATTUTA_EXTENSION
    ? await loadExtension({ env, paths, version: pkg.version, contractVersion: CONTRACT_VERSION, isolatesPeople: true })
    : null;
  const { folders, refused } = namedAppFolders(env, extension?.apps ?? []);
  const left: LeftApp[] = refused.map((r) => ({ folder: r.folder, problem: r.problem }));
  // The copies installed from the page, after the installation's own (an unreadable record: Estado says it at start).
  const copies = appCopiesRoot(paths.battutaHome);
  for (const id of Object.keys(await readCopies(copies).catch(() => ({})))) if (!folders.includes(join(copies, id))) folders.push(join(copies, id));
  if (!folders.length) return { apps: [], left };
  const icons = await iconNames(root);
  const doors = await doorNames(root);
  const reserved = reservedIds();
  const apps: ToBuild[] = [];
  for (const named of folders) {
    try {
      const app = await readAppFolder(named, { manifestFile: APP_MANIFEST, check: (raw) => checkManifest(raw, reserved), outside: [paths.battutaHome, paths.cloneDir] });
      if (!app.page && !app.templates) continue;
      if (apps.some((a) => a.manifest.id === app.manifest.id)) throw new Error(`another folder already brings the app «${app.manifest.id}»`);
      if (!icons.has(app.manifest.icon)) throw new Error(`its icon «${app.manifest.icon}» is not one of Battuta's (web/src/design/Icon.tsx)`);
      apps.push({ ...app, files: await appFiles(app, doors) });
    } catch (e) {
      const folder = await realpath(named).catch(() => named);
      const files = [...new Set([join(folder, APP_MANIFEST), ...(e instanceof LeftOut ? e.files : [])])].sort();
      left.push({ folder, problem: said(e), files, hash: await hashFiles(files) });
    }
  }
  return { apps, left };
}

/**
 * The module the page imports after its built-in apps: each app's texts, its templates (a page of
 * them is known as its own and checked by its rules), then its page entry.
 */
function installedModule(root: string, apps: readonly FoundApp[]): string {
  const add = JSON.stringify(join(root, 'src', 'shared', 'pages', 'templates', 'index.ts'));
  return apps.map((a, i) => [
    `import ${JSON.stringify(`${TEXTS}:${i}`)};`,
    ...(a.templates ? [`import { addTemplates as add${i} } from ${add};`, `import { templates as t${i} } from ${JSON.stringify(a.templates)};`, `add${i}(${JSON.stringify(a.manifest.id)}, t${i});`] : []),
    ...(a.page ? [`import ${JSON.stringify(a.page)};`] : []),
  ].join('\n') + '\n').join('') || 'export {};\n';
}

/**
 * The `<id>.pages.*` words of an app, the only part of its texts the box carries: for each of its
 * top-level keys, its `pages`.
 */
async function pageWords(a: FoundApp): Promise<Record<'es' | 'en', Record<string, { pages: unknown }>>> {
  const out = { es: {}, en: {} } as Record<'es' | 'en', Record<string, { pages: unknown }>>;
  if (!a.messages) return out;
  for (const lang of ['es', 'en'] as const) {
    const dict = JSON.parse(await readFile(join(a.messages, `${lang}.json`), 'utf8')) as Record<string, unknown>;
    const id = a.manifest.id;
    for (const [k, v] of Object.entries(dict)) {
      // Only keys of its own, as the start reads its messages (src/system/app-folders.ts).
      if (!k.startsWith(id) && !k.startsWith(id.replace(/-/g, ''))) continue;
      const pages = v && typeof v === 'object' ? (v as { pages?: unknown }).pages : undefined;
      if (pages !== undefined) out[lang][k] = { pages };
    }
  }
  return out;
}

/** The module the box imports before it draws: each app's templates, their views and their words. */
async function boxModule(root: string, apps: readonly FoundApp[]): Promise<string> {
  const lines: string[] = [];
  const engine = join(root, 'web', 'src', 'page-engine');
  lines.push(`import { addAppTemplates } from ${JSON.stringify(join(engine, 'templates', 'index.ts'))};`);
  lines.push(`import { addPageTexts } from ${JSON.stringify(join(engine, 'i18n.ts'))};`);
  for (const [i, a] of apps.entries()) {
    if (!a.templates || !a.views) continue;
    const words = await pageWords(a);
    lines.push(`import { templates as t${i} } from ${JSON.stringify(a.templates)};`, `import { views as v${i} } from ${JSON.stringify(a.views)};`);
    const id = JSON.stringify(a.manifest.id);
    lines.push(`addPageTexts(${id}, 'es', ${JSON.stringify(words.es)});`, `addPageTexts(${id}, 'en', ${JSON.stringify(words.en)});`);
    lines.push(`addAppTemplates(${JSON.stringify(a.manifest.id)}, t${i}, v${i});`);
  }
  return lines.join('\n') + '\n';
}

function textsModule(root: string, a: FoundApp): string {
  const add = JSON.stringify(join(root, 'src', 'shared', 'i18n', 't.ts'));
  const lines = [`import { addAppTexts } from ${add};`];
  for (const lang of ['es', 'en'] as const) {
    const named = { name: a.manifest.names[lang], description: a.manifest.descriptions[lang] };
    if (a.messages) lines.push(`import ${lang} from ${JSON.stringify(join(a.messages, `${lang}.json`))};`);
    lines.push(`addAppTexts(${JSON.stringify(a.manifest.id)}, '${lang}', ${a.messages ? lang : '{}'}, ${JSON.stringify(named)});`);
  }
  return lines.join('\n') + '\n';
}

/** An app's imports of the page's own preact, resolved from the core: one copy of each. */
function corePreact(b: PluginBuild, root: string, apps: readonly FoundApp[]): void {
  b.onResolve({ filter: PAGE_PREACT }, async (a) => {
    if (a.pluginData === FROM_CORE || !apps.some((x) => inside(a.importer, x.folder))) return undefined;
    const r = await b.resolve(a.path, { resolveDir: root, kind: a.kind, pluginData: FROM_CORE });
    return r.errors.length ? { errors: r.errors } : { path: r.path, ...(r.sideEffects === false ? { sideEffects: false } : {}) };
  });
}

const pageDoor = (root: string) => join(root, 'web', 'src', 'app-kit', 'index.ts');
const boxDoor = (root: string) => join(root, 'web', 'src', 'page-engine', 'kit.ts');

/** The apps' screens in the page: the doors, the page's own preact, and the module that imports them. */
function appsPlugin(root: string, apps: readonly FoundApp[]): Plugin {
  const installed = join(root, 'web', 'src', 'apps', 'installed.ts');
  return {
    name: 'battuta-apps',
    setup(b) {
      b.onResolve({ filter: DOOR }, () => ({ path: pageDoor(root) }));
      b.onResolve({ filter: BOX_DOOR }, () => ({ path: boxDoor(root) }));
      corePreact(b, root, apps);
      b.onResolve({ filter: new RegExp(`^${TEXTS}:\\d+$`) }, (a) => ({ path: a.path, namespace: TEXTS }));
      b.onLoad({ filter: /.*/, namespace: TEXTS }, (a) => ({ contents: textsModule(root, apps[Number(a.path.split(':')[1])]!), loader: 'js', resolveDir: root }));
      b.onLoad({ filter: /[\\/]installed\.ts$/ }, (a) => (a.path === installed ? { contents: installedModule(root, apps), loader: 'ts', resolveDir: root } : undefined));
    },
  };
}

/** The apps' templates in the box: its door, the page's own preact, and the module that adds them. */
function boxPlugin(root: string, apps: readonly FoundApp[]): Plugin {
  const installed = join(root, 'web', 'src', 'page-engine', 'installed.ts');
  return {
    name: 'battuta-box-apps',
    setup(b) {
      b.onResolve({ filter: BOX_DOOR }, () => ({ path: boxDoor(root) }));
      corePreact(b, root, apps);
      b.onLoad({ filter: /[\\/]installed\.ts$/ }, async (a) => (a.path === installed ? { contents: await boxModule(root, apps), loader: 'ts', resolveDir: root } : undefined));
    },
  };
}

/** Each app in the page, with the hash of the files its screens read. */
const builtApps = (apps: readonly ToBuild[]): Promise<BuiltApp[]> =>
  Promise.all(apps.map(async (a) => ({ id: a.manifest.id, folder: a.folder, files: a.files, hash: await hashFiles(a.files) })));

/** Only the stamp of the apps, for a page built some other way (the test kit's). */
export async function writeAppsStamp(root: string, outdir: string, env: Env): Promise<void> {
  const { apps, left } = await appsToBuild(root, env);
  await writeBuildStamp(root, outdir, { built: await builtApps(apps), left });
}

/**
 * The page engine (spec 6, «Páginas»): one script and one style sheet with nothing loaded from
 * elsewhere (the interface face as `data:`), written inside the closed box a page is drawn in
 * (`/page-frame`) and inside a downloaded page. It takes Battuta's pieces through their door; the
 * page's own modules behind them (its store, its toasts) are left out when nothing the engine draws
 * uses them, so the box carries neither Battuta's state nor its requests.
 */
const pageOnly: Plugin = {
  name: 'page-engine-pure',
  setup(b) {
    b.onResolve({ filter: /^\.\.?\// }, (args) => {
      const abs = resolvePath(args.resolveDir, args.path);
      const keep = abs.includes(`${sep}page-engine${sep}`) || abs.includes(`${sep}design${sep}`) || abs.includes(`${sep}shared${sep}`) || abs.endsWith('.css') || abs.endsWith('.json');
      return keep ? undefined : { path: abs, sideEffects: false };
    });
  },
};

/** Bundles the page, its apps and the page engine into `outdir` (web/dist), and writes the stamp. */
export async function buildWeb(o: { root: string; outdir?: string; env?: Env }): Promise<{ built: BuiltApp[]; left: LeftApp[] }> {
  const { root } = o;
  const outdir = o.outdir ?? join(root, 'web', 'dist');
  const { apps, left } = await appsToBuild(root, o.env ?? process.env);
  await build({
    ...PAGE,
    absWorkingDir: root,
    entryPoints: { app: 'web/src/main.tsx' },
    outdir,
    format: 'esm',
    splitting: true,
    minify: process.env.NODE_ENV === 'production',
    sourcemap: true,
    loader: LOADERS,
    assetNames: 'fonts/[name]-[hash]',
    logLevel: 'warning',
    plugins: [appsPlugin(root, apps)],
  });
  await build({
    ...PAGE,
    absWorkingDir: root,
    entryPoints: { 'page-engine': 'web/src/page-engine/main.tsx' },
    outdir,
    format: 'iife',
    minify: true,
    loader: { '.json': 'json', '.woff2': 'dataurl' },
    resolveExtensions: ['.tsx', '.ts', '.js'],
    plugins: [boxPlugin(root, apps), pageOnly],
    logLevel: 'warning',
  });
  // The commit this page was built from («Actualizar Battuta» compares it with the checkout), and its apps.
  const built = await builtApps(apps);
  await writeBuildStamp(root, outdir, { built, left });
  for (const l of left) console.warn(`build-web: the app in ${l.folder} is left out of the page: ${l.problem}`);
  return { built, left };
}
