import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  listFolders, listFilesEnding, readTextCapped, readSkillText, readPlainText, withRealPaths, isLink, safeBase, folderExists, makeFolder, writeFileAtomic, copyFolder, copyFile,
  removeFolder, removeFile, readTree, writeUnder, childNames, safeSkillFolder, folderFits,
} from '../system/library-files.ts';
import { listZip, readZipEntry } from '../system/zip.ts';
import { zipFiles } from '../system/zip-write.ts';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { parseSkill, checkSkill, recipeMarks, recipeDetails, withMetadata, withoutKey, text, validSkillName, newSkillText, changeSkillText, recipeMetadata, NO_RECIPE_MARKS, MAX_DESCRIPTION, RECIPE_KIND, RECIPE_MODEL_INVOCATION, RECIPE_ATTACHMENTS, RECIPE_TITLE } from './skill-format.ts';
import { KIT_LAYER, copyIntoOwn } from './kit.ts';
import { checkFields, schemaOf, parseFormSchema, fieldDraft, SCHEMA_FILE, MAX_TITLE, type RecipeForm } from '../shared/recipes.ts';
import type { StoredProposal } from './proposal-store.ts';
import type {
  LibraryView, LibraryLayerView, LibraryPieceView, LibraryLayerKind, LibraryPieceKind, SkillDraft, SkillProposalView, LibraryImportResult, LibraryBridgeView, RecipeDraft,
} from '../shared/api.ts';

/**
 * The Library: a folder in Battuta's own area, by layer, in open
 * formats only: Agent Skills (`skills/<name>/SKILL.md`, recipes marked in `metadata`, E2),
 * agents and commands as Markdown, `hooks/` reserved, and `battuta.json` for what has no
 * standard. The merge accepts several layers; this app uses the person's and the project's.
 *
 *   <dir>/user-local/
 *     battuta.json            { "version": 1, "disabled": [...] }
 *     skills/<name>/SKILL.md
 *     agents/<name>.md · commands/<name>.md · hooks/
 *
 * Every folder comes in as data: nothing here knows where Battuta's home is.
 */

export const LIBRARY_FORMAT = 1;
/** Bigger SKILL.md files are cut when read: the standard asks for short ones (< 5 000 tokens). */
const MAX_SKILL_BYTES = 256 * 1024;
const MAX_INSTRUCTIONS = 100_000;
/** «Exportar» and «Importar»: at most this many files and bytes, and this much per file. */
const ZIP_LIMITS = { files: 2000, bytes: 50 * 1024 * 1024, perFile: 5 * 1024 * 1024 };
/** Copies kept of each piece before it is changed or removed (Historial keeps the earlier versions of files). */
const KEPT_COPIES = 20;
/** Proposals that wait per session. */
const MAX_PROPOSALS = 20;

/**
 * `battuta.json`: the format's version and only what no standard covers. Unknown keys are kept
 * (so a later version may add profiles, routine templates or Battuta hooks).
 */
export const ManifestSchema = z.looseObject({
  version: z.literal(LIBRARY_FORMAT),
  /** Pieces kept but turned off, as `skills/<name>`, `agents/<name>`, `commands/<name>`. */
  disabled: z.array(z.string().max(200)).max(5000).optional(),
  /** Pieces a nearer layer may not replace (a farther layer's fixed pieces). */
  fixed: z.array(z.string().max(200)).max(5000).optional(),
});
export type Manifest = z.infer<typeof ManifestSchema>;

export interface Piece {
  kind: LibraryPieceKind;
  name: string;
  description: string;
  problems: string[];
  recipe: boolean;
  modelMayUse: boolean;
  enabled: boolean;
  /** The skill's folder, or the agent's or command's file. */
  from: string;
  /** «Tuya» holds a link here: handed over, but never written through nor copied. */
  linked?: boolean;
  /** A recipe's marks besides `recipe`: title, files required; and `disable-model-invocation: true`. */
  title?: string;
  needsFiles?: boolean;
  manualOnly?: boolean;
}
const pieceKey = (p: { kind: LibraryPieceKind; name: string }) => `${p.kind}s/${p.name}`;

/** A piece of «Tuya» Battuta must not write through nor copy: a link, or one refused as unsafe (a hard link). */
const untouchable = (p: Piece | undefined): boolean => !!p && (!!p.linked || p.problems.includes('unsafe-link'));
/** What the sessions get, in short: when it changes, their packages are made again. */
const keyOf = (w: { kind: LibraryPieceKind; name: string; from: string }[]) => JSON.stringify(w.map((x) => [x.kind, x.name, x.from]));
const FOLDER: Record<LibraryPieceKind, string> = { skill: 'skills', agent: 'agents', command: 'commands' };

export interface MergeLayer { id: string; pieces: Piece[]; fixed: Set<string> }
export interface Merged { winners: (Piece & { layer: string; replaces: string[] })[]; replaced: { key: string; layer: string; by: string }[] }

/**
 * One package of winners: the nearest layer's piece wins, unless a farther layer marked it fixed.
 * A piece turned off takes no part.
 * `layers`: nearest first.
 */
export function mergeLayers(layers: MergeLayer[]): Merged {
  const win = new Map<string, Piece & { layer: string; replaces: string[]; fixed: boolean }>();
  const replaced: Merged['replaced'] = [];
  for (const layer of [...layers].reverse()) {
    for (const p of layer.pieces) {
      if (!p.enabled) continue;
      const key = pieceKey(p);
      const before = win.get(key);
      if (before?.fixed) { replaced.push({ key, layer: layer.id, by: before.layer }); continue; }
      if (before) replaced.push({ key, layer: before.layer, by: layer.id });
      win.set(key, { ...p, layer: layer.id, replaces: before ? [before.layer, ...before.replaces] : [], fixed: layer.fixed.has(key) });
    }
  }
  return { winners: [...win.values()].map(({ fixed: _f, ...w }) => w).sort((a, b) => pieceKey(a).localeCompare(pieceKey(b))), replaced };
}

/** Problems that keep a piece out of the packages (the engine would refuse it, or it is not safe to read). */
export const BLOCKING_PROBLEMS = new Set(['bad-name', 'no-name', 'name-not-folder', 'no-front-matter', 'unsafe-link']);

/**
 * Reads the skills of one `skills/` folder (any layer). A SKILL.md that is a link, or a skill
 * folder linked into settings or credentials, is listed as `unsafe-link` and never read.
 */
async function readSkills(dir: string, disabled: Set<string>, forbidden: string[], allowed: string[]): Promise<Piece[]> {
  const out: Piece[] = [];
  // A skills folder that is itself a link into (or around) settings or keys: nothing in it is listed.
  if (!(await safeBase(dir, forbidden))) return out;
  for (const name of await listFolders(dir)) {
    const raw = await readSkillText(dir, name, MAX_SKILL_BYTES, forbidden, allowed);
    if (raw === null) continue;
    const linked = (await isLink(join(dir, name))) ? { linked: true } : {};
    if (raw === 'unsafe') {
      out.push({ kind: 'skill', name, description: '', problems: ['unsafe-link'], recipe: false, modelMayUse: true, enabled: !disabled.has(`skills/${name}`), from: join(dir, name), ...linked });
      continue;
    }
    const p = parseSkill(raw);
    const marks = recipeMarks(p);
    const details = recipeDetails(p);
    out.push({ kind: 'skill', name, description: text(p.front.description), problems: checkSkill(p, name), ...marks, ...details, enabled: !disabled.has(`skills/${name}`), from: join(dir, name), ...linked });
  }
  return out;
}

/** Agents and commands: one Markdown file each, with a description in its front matter. */
async function readFiles(dir: string, kind: 'agent' | 'command', disabled: Set<string>): Promise<Piece[]> {
  const out: Piece[] = [];
  for (const file of await listFilesEnding(dir, '.md')) {
    const name = file.slice(0, -3);
    const raw = await readPlainText(join(dir, file), MAX_SKILL_BYTES);
    if (raw === null) continue;
    const p = parseSkill(raw);
    const problems = validSkillName(name) ? p.problems : [...p.problems, 'bad-name'];
    out.push({ kind, name, description: text(p.front.description), problems, recipe: false, modelMayUse: true, enabled: !disabled.has(`${FOLDER[kind]}/${name}`), from: join(dir, file) });
  }
  return out;
}

/** How `save` writes from the page: `expected` null for a new one (none may be there), or the fingerprint a change was opened with. */
export interface SaveOptions { expected?: string | null; asSkill?: boolean }
/** What «Nueva receta» and «Editar» send, and what the editor starts from (spec 6). */
export type PageSave = import('../shared/api.ts').PageSaveBody;
export type PageEditView = import('../shared/api.ts').PageEditView;
export type ProposeError = 'invalid' | 'bad-name' | 'no-description' | 'long-description' | 'empty-instructions' | 'too-long' | 'linked'
  | 'too-many-fields' | 'bad-field-id' | 'duplicate-field' | 'bad-field-title' | 'bad-field-description' | 'bad-options' | 'long-title' | 'kit-name';
export const SkillArgsSchema = z.object({
  name: z.string().max(200),
  description: z.string().max(4000),
  instructions: z.string().max(MAX_INSTRUCTIONS * 2),
  why: z.string().max(300).optional(),
});
/**
 * propose_recipe: a skill plus its recipe part. The fields are given plainly and Battuta
 * writes their JSON Schema (`inputs.schema.json`), so a session never has to get the schema right.
 */
export const RecipeArgsSchema = SkillArgsSchema.extend({
  title: z.string().max(400).optional(),
  fields: z.array(z.object({
    id: z.string().max(100),
    title: z.string().max(400),
    description: z.string().max(2000).optional(),
    // A text (value and label at once), or a stable value and its label (kept when the label is translated).
    options: z.array(z.union([z.string().max(1000), z.object({ value: z.string().max(1000), label: z.string().max(1000) })])).max(200).optional(),
    /** False: optional. Fields are required unless they say so (as read_skill gives them back). */
    required: z.boolean().optional(),
  })).max(100).optional(),
  needsFiles: z.boolean().optional(),
  modelMayUse: z.boolean().optional(),
});
/** inputs.schema.json is read up to this size (a form of twenty fields is a few KB). */
const MAX_SCHEMA_BYTES = 64 * 1024;

export interface LibraryDeps {
  /** `<BATTUTA_HOME>/library`. */
  dir: string;
  /** Where the copies of what is changed or removed go (`<BATTUTA_HOME>/library-history`). */
  historyDir: string;
  /** A folder of Battuta's own for the files of an import, removed after it. */
  workDir: string;
  /** The person's `~/.claude/skills`, read only: folder names and SKILL.md, never settings (E3). */
  claudeSkillsDir: string;
  /** The projects whose `.claude/skills` are shown, read only. */
  projects: () => Promise<{ path: string; name: string }[]>;
  /** Settings, credentials and keys (`forbiddenPaths`): a linked skill folder may never end there. */
  forbidden?: string[];
  newId: () => string;
  now?: () => number;
  /**
   * The kit's recipes for the person's language now (`src/kit/recipes/<lang>`), read only; null when
   * Recetas is off (the kit is not listed nor handed over). Asked at each read.
   */
  kit?: () => string | null;
}

export class Library {
  private readonly d: LibraryDeps;
  private readonly listeners: ((what: 'pieces' | 'proposals') => void)[] = [];
  private readonly waiting = new Map<string, SkillProposalView>();
  private bridge: LibraryBridgeView = { state: 'unknown', claude: { version: null, min: '', tooOld: false, usingBundled: false } };
  private chain: Promise<unknown> = Promise.resolve();
  /** The forbidden roots, as given and as real paths. */
  private forbidden: string[] = [];

  constructor(d: LibraryDeps) { this.d = d; }

  /** The person's layer: the only writable one (fixed id). */
  get userLayer(): string { return 'user-local'; }
  get userDir(): string { return join(this.d.dir, this.userLayer); }
  private get now(): number { return (this.d.now ?? Date.now)(); }

  /** Creates the person's layer the first time: it is there without doing anything. */
  async init(): Promise<void> {
    const dir = this.userDir;
    this.forbidden = await withRealPaths(this.d.forbidden ?? []);
    for (const f of ['skills', 'agents', 'commands', 'hooks']) await makeFolder(join(dir, f));
    if ((await readTextCapped(join(dir, 'battuta.json'), 1)) === null) await writeJsonAtomic(join(dir, 'battuta.json'), { version: LIBRARY_FORMAT });
    // Read once now, so the first launch does not wait for the disk.
    await this.packageSource();
  }

  /** `pieces`: what the sessions get changed (their packages are made again); `proposals`: only what waits. */
  onChange(fn: (what: 'pieces' | 'proposals') => void): void { this.listeners.push(fn); }
  private changed(what: 'pieces' | 'proposals' = 'pieces'): void {
    if (what === 'pieces') { this.source = null; this.sourceKey = null; }
    for (const fn of this.listeners) { try { fn(what); } catch (e) { console.error('library:', e); } }
  }
  /** One change at a time: two saves never interleave their copies and writes. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => {}).then(fn);
    this.chain = next;
    return next;
  }

  /** The language or Recetas changed: the kit is another one now, and the sessions' packages are made again. */
  kitChanged(): void { this.changed(); }

  private get kitDir(): string | null { return this.d.kit?.() ?? null; }

  /** The kit's recipes in the language of now (none with Recetas off). */
  private async kitPieces(): Promise<Piece[]> {
    const dir = this.kitDir;
    return dir ? readSkills(dir, new Set(), this.forbidden, this.allowed) : [];
  }

  setBridge(v: LibraryBridgeView): void { this.bridge = v; }
  bridgeState(): LibraryBridgeView['state'] { return this.bridge.state; }

  private async manifest(dir = this.userDir): Promise<Manifest> {
    return readJson(join(dir, 'battuta.json'), ManifestSchema, () => ({ version: LIBRARY_FORMAT }));
  }

  /** The pieces of a library layer (skills, agents, commands), as they are on disk. */
  async layerPieces(dir = this.userDir): Promise<Piece[]> {
    const m = await this.manifest(dir);
    const off = new Set(m.disabled ?? []);
    return [...(await readSkills(join(dir, 'skills'), off, this.forbidden, this.allowed)), ...(await readFiles(join(dir, 'agents'), 'agent', off)), ...(await readFiles(join(dir, 'commands'), 'command', off))];
  }

  /**
   * What the box that starts a session can offer with «/» for one project: the skills and
   * commands of `~/.claude` and of that project's `.claude`, read now and only those (no other
   * project), and what the bridge hands the sessions from «Tuya». The commands folders by the same
   * safe base as the skills (never through a link into settings or keys).
   */
  async launchPieces(projectPath: string): Promise<{ personal: Piece[]; project: Piece[]; library: Merged['winners'] }> {
    const read = async (base: string) => [
      ...(await readSkills(join(base, 'skills'), new Set(), this.forbidden, this.allowed)),
      ...((await safeBase(join(base, 'commands'), this.forbidden)) ? await readFiles(join(base, 'commands'), 'command', new Set()) : []),
    ];
    return { personal: await read(dirname(this.d.claudeSkillsDir)), project: await read(join(projectPath, '.claude')), library: await this.packageSource() };
  }

  /**
   * What the bridges hand to the engines: the merged winners, turned on and well formed. Kept in
   * memory between changes, so a launch reads no disk for it (the package itself copies the files
   * fresh); opening the Library reads the folder again and notices what was changed by hand.
   */
  packageSource(): Promise<Merged['winners']> {
    this.source ??= this.readSource();
    return this.source;
  }
  private source: Promise<Merged['winners']> | null = null;
  private sourceKey: string | null = null;
  private async readSource(): Promise<Merged['winners']> {
    const m = await this.manifest();
    // The kit is the farthest layer: a piece of «Tuya» with its name wins (the person's copy, or their own skill).
    const merged = mergeLayers([{ id: this.userLayer, pieces: await this.layerPieces(), fixed: new Set(m.fixed ?? []) }, { id: KIT_LAYER, pieces: await this.kitPieces(), fixed: new Set() }]);
    // A piece whose name the engine would refuse is not handed over (it shows its problem on screen).
    const winners = merged.winners.filter((w) => !w.problems.some((p) => BLOCKING_PROBLEMS.has(p)));
    this.sourceKey ??= keyOf(winners);
    return winners;
  }

  async view(): Promise<LibraryView> {
    // Changed on disk by hand since: the sessions get it too.
    const fresh = await this.readSource();
    if (keyOf(fresh) !== this.sourceKey) { this.sourceKey = keyOf(fresh); this.changed(); }
    const own = await this.layerPieces();
    const projects = await this.d.projects();
    const projectLayers: { project: { path: string; name: string }; folder: string; pieces: Piece[] }[] = [];
    for (const p of projects) {
      const folder = join(p.path, '.claude', 'skills');
      if (!(await folderExists(folder))) continue;
      const pieces = await readSkills(folder, new Set(), this.forbidden, this.allowed);
      if (pieces.length) projectLayers.push({ project: p, folder, pieces });
    }
    const claudeUser = await readSkills(this.d.claudeSkillsDir, new Set(), this.forbidden, this.allowed);
    const kitDir = this.kitDir;
    const kit = kitDir ? await readSkills(kitDir, new Set(), this.forbidden, this.allowed) : null;
    const all: { id: string; kind: LibraryLayerKind; label: string; pieces: Piece[] }[] = [
      { id: this.userLayer, kind: 'library', label: '', pieces: own },
      ...(kit ? [{ id: KIT_LAYER, kind: 'builtin' as const, label: '', pieces: kit }] : []),
      ...projectLayers.map((l) => ({ id: `project:${l.project.path}`, kind: 'project' as const, label: l.project.name, pieces: l.pieces })),
      { id: 'claude-user', kind: 'claude-user', label: '', pieces: claudeUser },
    ];
    const userSkillNames = new Set(claudeUser.map((p) => p.name));
    const viewOf = (layer: (typeof all)[number], p: Piece): LibraryPieceView => {
      const sameNameIn = all.filter((o) => o.id !== layer.id && o.pieces.some((x) => x.kind === p.kind && x.name === p.name)).map((o) => ({ layer: o.id, kind: o.kind, label: o.label }));
      return {
        kind: p.kind, name: p.name, description: p.description, enabled: p.enabled, recipe: p.recipe, modelMayUse: p.modelMayUse, problems: p.problems,
        ...(layer.kind === 'library' && p.linked ? { linked: true } : {}),
        ...(p.title ? { title: p.title } : {}), ...(p.needsFiles ? { needsFiles: true } : {}), ...(p.manualOnly ? { manualOnly: true } : {}),
        invocation: layer.kind === 'library' || layer.kind === 'builtin' ? `/battuta:${p.name}` : `/${p.name}`,
        sameNameIn,
        ...(layer.kind === 'project' && p.kind === 'skill' && userSkillNames.has(p.name) ? { hiddenByClaudeUser: true } : {}),
      };
    };
    const off = kit ? 2 : 1;
    const layers: LibraryLayerView[] = [
      { id: this.userLayer, kind: 'library', writable: true, folder: this.userDir, pieces: own.map((p) => viewOf(all[0]!, p)) },
      // The kit's folder is Battuta's own installation: not shown (the page says «Incluida en Battuta»).
      ...(kit ? [{ id: KIT_LAYER, kind: 'builtin' as const, writable: false, folder: '', pieces: kit.map((p) => viewOf(all[1]!, p)) }] : []),
      ...projectLayers.map((l, i) => ({ id: all[i + off]!.id, kind: 'project' as const, writable: false, folder: l.folder, project: l.project, pieces: l.pieces.map((p) => viewOf(all[i + off]!, p)) })),
      { id: 'claude-user', kind: 'claude-user', writable: false, folder: this.d.claudeSkillsDir, pieces: claudeUser.map((p) => viewOf(all[all.length - 1]!, p)) },
    ];
    return { layers, proposals: [...this.waiting.values()], bridge: this.bridge };
  }

  /**
   * The text of one piece, to read it on screen: only pieces the view lists (a project's, only of a
   * project Battuta knows), so no other file can be asked for.
   */
  async pieceText(layer: string, kind: LibraryPieceKind, name: string): Promise<string | null> {
    if (layer === this.userLayer) {
      if (kind === 'skill') return this.ownSkillText(name);
      const p = (await this.layerPieces()).find((x) => x.kind === kind && x.name === name);
      return p ? readPlainText(p.from, MAX_SKILL_BYTES) : null;
    }
    if (kind !== 'skill') return null;
    const dir = await this.skillsDirOf(layer);
    if (!dir || !(await listFolders(dir)).includes(name)) return null;
    const t = await readSkillText(dir, name, MAX_SKILL_BYTES, this.forbidden, this.allowed);
    return t === 'unsafe' ? null : t;
  }

  /** The skills folder of a layer the view lists (a project's, only of a project Battuta knows); null for any other. */
  private async skillsDirOf(layer: string, known?: { path: string }[]): Promise<string | null> {
    if (layer === this.userLayer) return join(this.userDir, 'skills');
    if (layer === 'claude-user') return this.d.claudeSkillsDir;
    if (layer === KIT_LAYER) return this.kitDir;
    if (layer.startsWith('project:')) {
      const path = layer.slice('project:'.length);
      if ((known ?? (await this.d.projects())).some((p) => p.path === path)) return join(path, '.claude', 'skills');
    }
    return null;
  }

  /**
   * A recipe's form: its fields from `inputs.schema.json` next to SKILL.md, by the same
   * safe read (the folder checked right before; the file a plain one, never a link), and «necesita al
   * menos un fichero» from its metadata. Null when that skill is not listed in that layer.
   * `known`: the projects, when the caller has just read them (Recetas' list reads them once).
   */
  async recipeForm(layer: string, name: string, known?: { path: string }[]): Promise<RecipeForm | null> {
    const dir = await this.skillsDirOf(layer, known);
    if (!dir || !(await listFolders(dir)).includes(name)) return null;
    const real = await safeSkillFolder(dir, name, this.forbidden, this.allowed);
    if (real === null || real === 'unsafe') return null;
    const md = await readTextCapped(join(real, 'SKILL.md'), MAX_SKILL_BYTES);
    if (md === null) return null;
    const schema = await readPlainText(join(real, SCHEMA_FILE), MAX_SCHEMA_BYTES);
    // There, but not a plain file (a link): not read, and said.
    const odd = schema === null && (await isLink(join(real, SCHEMA_FILE)));
    const form = parseFormSchema(schema);
    return { fields: form.fields, needsFiles: recipeDetails(parseSkill(md)).needsFiles, problems: odd ? ['schema-unreadable'] : form.problems };
  }

  /**
   * What a recipe gives an assistant with no `/battuta:` of its own: its SKILL.md body (no front
   * matter) and the names of the other files of its folder (besides its form), which that assistant
   * does not get. By the same safe read as its form; null when that skill is not listed there.
   */
  async recipeForLaunch(layer: string, name: string): Promise<{ body: string; otherFiles: string[]; folder: string } | null> {
    const dir = await this.skillsDirOf(layer);
    if (!dir || !(await listFolders(dir)).includes(name)) return null;
    const real = await safeSkillFolder(dir, name, this.forbidden, this.allowed);
    if (real === null || real === 'unsafe') return null;
    const md = await readTextCapped(join(real, 'SKILL.md'), MAX_SKILL_BYTES);
    if (md === null) return null;
    const otherFiles = (await childNames(real)).filter((n) => n !== 'SKILL.md' && n !== SCHEMA_FILE).sort();
    return { body: parseSkill(md).body.trim(), otherFiles, folder: real };
  }

  /** A skill of «Tuya», by the same safe read. */
  private async ownSkillText(name: string): Promise<string | null> {
    const dir = join(this.userDir, 'skills');
    if (!(await listFolders(dir)).includes(name)) return null;
    const t = await readSkillText(dir, name, MAX_SKILL_BYTES, this.forbidden, this.allowed);
    return t === 'unsafe' ? null : t;
  }

  /** A link may point into ~/.claude/skills (a project's skill kept there): that is no secret. */
  private get allowed(): string[] { return [this.d.claudeSkillsDir]; }

  /** A copy of a piece before it changes or goes, the newest `KEPT_COPIES` kept. */
  private async keepCopy(p: Piece): Promise<void> {
    // A link (or a hard link) is not Battuta's to copy: what it points at stays where it is.
    if (untouchable(p) || (await isLink(p.from))) return;
    const base = join(this.d.historyDir, this.userLayer, FOLDER[p.kind], p.name);
    const stamp = new Date(this.now).toISOString().replace(/[:.]/g, '-');
    if (p.kind === 'skill') await copyFolder(p.from, join(base, stamp));
    else await copyFile(p.from, join(base, stamp, `${p.name}.md`));
    const all = await childNames(base);
    for (const old of all.slice(0, Math.max(0, all.length - KEPT_COPIES))) await removeFolder(join(base, old));
  }

  /** Checks a skill a session proposes against the standard; the draft, or why not. */
  async check(args: unknown): Promise<SkillDraft | ProposeError> {
    const a = SkillArgsSchema.safeParse(args);
    if (!a.success) return 'invalid';
    const name = a.data.name.trim();
    const description = a.data.description.trim().replace(/\s+/g, ' ');
    const instructions = a.data.instructions.trim();
    if (!validSkillName(name)) return 'bad-name';
    if (!description) return 'no-description';
    if (description.length > MAX_DESCRIPTION) return 'long-description';
    if (!instructions) return 'empty-instructions';
    if (instructions.length > MAX_INSTRUCTIONS) return 'too-long';
    const existing = (await this.layerPieces()).find((p) => p.kind === 'skill' && p.name === name);
    // A linked skill folder in «Tuya» is changed where it points, never through Battuta.
    if (untouchable(existing)) return 'linked';
    // A kit recipe's name, with no copy of it in «Tuya»: a new skill there would hide the included one unseen.
    if (!existing && (await this.kitPieces()).some((p) => p.name === name)) return 'kit-name';
    const replaces = !!existing;
    const now = replaces ? await this.ownSkillText(name) : null;
    const was = now === null ? null : parseSkill(now);
    return {
      name, description, instructions, replaces, ...(a.data.why?.trim() ? { why: a.data.why.trim() } : {}),
      ...(was ? { before: { description: text(was.front.description), instructions: was.body.trim() } } : {}),
    };
  }

  /**
   * A recipe a session proposes (propose_recipe): the skill's own checks, then its form,
   * whose fields become the JSON Schema of `inputs.schema.json` when it is saved.
   */
  async checkRecipe(args: unknown): Promise<SkillDraft | ProposeError> {
    const a = RecipeArgsSchema.safeParse(args);
    if (!a.success) return 'invalid';
    const base = await this.check({ name: a.data.name, description: a.data.description, instructions: a.data.instructions, ...(a.data.why !== undefined ? { why: a.data.why } : {}) });
    if (typeof base === 'string') return base;
    const fields = (a.data.fields ?? []).map((f) => ({
      id: f.id.trim(), title: f.title.trim(),
      ...(f.description?.trim() ? { description: f.description.trim() } : {}),
      ...(f.options ? { options: f.options.map((o) => (typeof o === 'string' ? o.trim() : { value: o.value.trim(), label: o.label.trim() })) } : {}),
      ...(f.required === false ? { required: false } : {}),
    }));
    const bad = checkFields(fields);
    if (bad) return bad as ProposeError;
    const title = a.data.title?.trim().replace(/\s+/g, ' ');
    if (title && title.length > MAX_TITLE) return 'long-title';
    const recipe: RecipeDraft = { ...(title ? { title } : {}), fields, needsFiles: a.data.needsFiles === true, modelMayUse: a.data.modelMayUse === true };
    // A change of a recipe: its form as it is now too, so the card shows what goes.
    const was = base.replaces ? (await this.layerPieces()).find((p) => p.kind === 'skill' && p.name === base.name) : undefined;
    const form = was?.recipe ? await this.recipeForm(this.userLayer, base.name) : null;
    if (base.before && was?.recipe && form) {
      base.before.recipe = {
        ...(was.title ? { title: was.title } : {}), needsFiles: form.needsFiles,
        fields: form.fields.map(fieldDraft),
      };
    }
    return { ...base, recipe };
  }

  /**
   * A piece of «Tuya»'s fingerprint, for «Editar»: its SKILL.md and its form (`inputs.schema.json`)
   * together, so a change to either since it was opened is seen. Null when there is none.
   */
  async pieceEtag(name: string): Promise<string | null> {
    if (!validSkillName(name)) return null;
    const md = await this.ownSkillText(name);
    if (md === null) return null;
    const schema = (await readPlainText(join(this.userDir, 'skills', name, SCHEMA_FILE), MAX_SCHEMA_BYTES)) ?? '';
    return createHash('sha256').update(md).update('\0').update(schema).digest('hex').slice(0, 32);
  }

  /**
   * «Editar» (spec 6): a skill or recipe of «Tuya» as the editor shows it, with its fingerprint. Null
   * for one that is not there, not a skill, or a link (changed where it points).
   */
  async editView(name: string): Promise<PageEditView | null> {
    const p = (await this.layerPieces()).find((x) => x.kind === 'skill' && x.name === name);
    if (!p || untouchable(p) || (await isLink(p.from))) return null;
    const md = await this.ownSkillText(name);
    const etag = await this.pieceEtag(name);
    if (md === null || etag === null) return null;
    const parsed = parseSkill(md);
    const base = { name, description: text(parsed.front.description), instructions: parsed.body.trim(), etag };
    if (!p.recipe) return { ...base, kind: 'skill' };
    const form = await this.recipeForm(this.userLayer, name);
    // A form the editor cannot show whole (written by hand, more than it takes): said, never rewritten.
    return { ...base, kind: 'recipe', ...(form?.problems.length ? { problems: form.problems } : {}), recipe: { ...(p.title ? { title: p.title } : {}), fields: (form?.fields ?? []).map(fieldDraft), needsFiles: !!form?.needsFiles, modelMayUse: !!p.modelMayUse } };
  }

  /**
   * «Nueva receta» and «Editar» save (spec 6): the same checks as a proposal (`check`, `checkRecipe`) and
   * the same `save`. A new one never replaces one there; a change keeps the name, goes only over the
   * piece as it was opened, and turns a recipe into a skill (or back) explicitly. Field titles are one
   * of a kind, so the form is never ambiguous.
   */
  async saveFromPage(x: PageSave): Promise<{ name: string; etag?: string } | ProposeError | 'exists' | 'not-found' | 'changed' | 'duplicate-title' | 'no-etag' | 'form-unsupported'> {
    const args = { name: x.name, description: x.description, instructions: x.instructions };
    // A change: always over the piece as it was opened, and only of one that is there (looked at again in the write).
    let wasRecipe = false;
    if (x.mode === 'change') {
      if (!x.etag) return 'no-etag';
      const now = await this.editView(x.name);
      if (!now) return 'not-found';
      if (now.problems?.length) return 'form-unsupported';
      wasRecipe = now.kind === 'recipe';
    }
    const draft = x.kind === 'recipe'
      ? await this.checkRecipe({ ...args, ...(x.title !== undefined ? { title: x.title } : {}), fields: x.fields ?? [], needsFiles: x.needsFiles === true, modelMayUse: x.modelMayUse === true })
      : await this.check(args);
    if (typeof draft === 'string') return draft;
    if (draft.recipe) {
      const titles = draft.recipe.fields.map((f) => f.title.normalize('NFC').toLowerCase());
      if (new Set(titles).size !== titles.length) return 'duplicate-title';
    }
    let etag: string | null;
    try {
      // To a skill only from a recipe: a plain skill keeps whatever else its folder holds.
      etag = await this.save(draft, { expected: x.mode === 'new' ? null : x.etag, asSkill: x.kind === 'skill' && wasRecipe });
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      if (code === 'exists' || code === 'not-found' || code === 'changed' || code === 'linked' || code === 'bad-name') return code;
      throw e;
    }
    return { name: draft.name, ...(etag ? { etag } : {}) };
  }

  /** propose_skill (like propose_routine): it waits for the user's yes; nothing is written yet. */
  async propose(sessionId: string, args: unknown, kind: 'skill' | 'recipe' = 'skill'): Promise<SkillProposalView | ProposeError> {
    const draft = kind === 'recipe' ? await this.checkRecipe(args) : await this.check(args);
    if (typeof draft === 'string') return draft;
    // A newer proposal for the same skill from the same session replaces the waiting one.
    for (const [id, p] of this.waiting) if (p.sessionId === sessionId && p.draft.name === draft.name) this.waiting.delete(id);
    const p: SkillProposalView = { id: this.d.newId(), sessionId, draft, createdAt: this.now };
    this.waiting.set(p.id, p);
    // A session that keeps proposing: its newest MAX_PROPOSALS wait, the oldest go.
    const mine = [...this.waiting.values()].filter((x) => x.sessionId === sessionId);
    for (const old of mine.slice(0, Math.max(0, mine.length - MAX_PROPOSALS))) this.waiting.delete(old.id);
    this.changed('proposals');
    return p;
  }

  proposal(id: string): SkillProposalView | null { return this.waiting.get(id) ?? null; }
  /** What waits for the user's yes, now. */
  proposals(): SkillProposalView[] { return [...this.waiting.values()]; }

  /**
   * What is kept on disk: what the session proposed, never the snapshot of the skill as it
   * was (`before`, `replaces`), which is worked out again when it comes back.
   */
  stored(): StoredProposal[] {
    return [...this.waiting.values()].map((p) => {
      const { before: _b, replaces: _r, recipe, ...rest } = p.draft;
      return { kind: recipe ? 'recipe' as const : 'skill' as const, id: p.id, sessionId: p.sessionId, createdAt: p.createdAt, draft: { ...rest, ...(recipe ? { recipe } : {}) } };
    });
  }

  /**
   * Brings back what was kept on disk, checked again against the Library as it is now (a
   * change shows over the skill as it is; one that no longer passes stays out), with its id and date.
   * An id already waiting is not doubled. Returns how many came back.
   */
  async restore(entries: readonly StoredProposal[]): Promise<number> {
    let n = 0;
    for (const e of entries) {
      if ((e.kind !== 'skill' && e.kind !== 'recipe') || this.waiting.has(e.id)) continue;
      const d = e.draft as Record<string, unknown>;
      const recipe = (d.recipe ?? {}) as Record<string, unknown>;
      const base = { name: d.name, description: d.description, instructions: d.instructions, ...(d.why !== undefined ? { why: d.why } : {}) };
      // A disk error reading «Tuya» leaves that one out, never the start.
      const draft = await (e.kind === 'recipe'
        ? this.checkRecipe({ ...base, title: recipe.title, fields: recipe.fields, needsFiles: recipe.needsFiles, modelMayUse: recipe.modelMayUse })
        : this.check(base)).catch((err: unknown) => { console.error('proposals: a skill proposal could not be checked:', err); return 'invalid' as const; });
      if (typeof draft === 'string') continue;
      this.waiting.set(e.id, { id: e.id, sessionId: e.sessionId, draft, createdAt: e.createdAt });
      n++;
    }
    if (n) this.changed('proposals');
    return n;
  }

  /** A deleted session takes its skill and recipe proposals with it. */
  dropForSession(sessionId: string): void {
    let any = false;
    for (const [id, p] of this.waiting) if (p.sessionId === sessionId) { this.waiting.delete(id); any = true; }
    if (any) this.changed('proposals');
  }

  /** «Guardar en la Biblioteca»: the draft written to «Tuya» (the old version copied first). */
  async accept(id: string): Promise<SkillProposalView> {
    const p = this.waiting.get(id);
    if (!p) throw new Error('not-found');
    await this.save(p.draft);
    this.waiting.delete(id);
    this.changed('proposals');
    return p;
  }

  discard(id: string): SkillProposalView {
    const p = this.waiting.get(id);
    if (!p) throw new Error('not-found');
    this.waiting.delete(id);
    this.changed('proposals');
    return p;
  }

  /**
   * Writes a skill in «Tuya»: a new one in the standard form; a change keeps its other front matter.
   * A recipe gets its marks in `metadata` and its form in `inputs.schema.json` (none
   * without fields); a skill saved without `recipe` keeps whatever marks and form it had.
   */
  save(d: Pick<SkillDraft, 'name' | 'description' | 'instructions' | 'recipe'>, o: SaveOptions = {}): Promise<string | null> {
    // The fingerprint of what this save wrote, read in the same turn: nothing written after it counts.
    return this.serial(async () => {
      if (!validSkillName(d.name)) throw new Error('bad-name');
      const dir = join(this.userDir, 'skills', d.name);
      if (await isLink(dir)) throw new Error('linked');
      if (untouchable((await this.layerPieces()).find((p) => p.kind === 'skill' && p.name === d.name))) throw new Error('linked');
      const before = (await this.layerPieces()).find((p) => p.kind === 'skill' && p.name === d.name);
      // From the page: looked at here, in the same turn as the write, so nothing slips in between. A
      // new one only where there is none; a change only over the piece as it was opened (its fingerprint).
      if (o.expected === null && before) throw new Error('exists');
      if (typeof o.expected === 'string') {
        if (!before) throw new Error('not-found');
        if ((await this.pieceEtag(d.name)) !== o.expected) throw new Error('changed');
      }
      let next = newSkillText(d);
      if (before) {
        const old = await this.ownSkillText(d.name);
        if (old !== null) next = changeSkillText(old, d);
        await this.keepCopy(before);
      }
      if (d.recipe) next = withMetadata(next, recipeMetadata(d.recipe));
      // A recipe turned into a skill: its marks go, and its form with them.
      if (!d.recipe && o.asSkill) next = withMetadata(next, NO_RECIPE_MARKS);
      await writeFileAtomic(join(dir, 'SKILL.md'), next);
      if (!d.recipe && o.asSkill) await removeFile(join(dir, SCHEMA_FILE)).catch(() => {});
      if (d.recipe) {
        const schema = schemaOf(d.recipe.fields);
        const file = join(dir, SCHEMA_FILE);
        if (schema) await writeFileAtomic(file, `${JSON.stringify(schema, null, 2)}\n`);
        else await removeFile(file).catch(() => {});
      }
      const etag = await this.pieceEtag(d.name);
      this.changed();
      return etag;
    });
  }

  /**
   * «Claude también puede usarla por su cuenta», on a recipe of «Tuya»: its mark in
   * `metadata`, the old version copied first. Not on a link (changed where it points).
   */
  setModelMayUse(name: string, on: boolean): Promise<void> {
    return this.serial(async () => {
      const p = (await this.layerPieces()).find((x) => x.kind === 'skill' && x.name === name);
      if (!p || !p.recipe) throw new Error('not-found');
      if (untouchable(p) || (await isLink(p.from))) throw new Error('linked');
      const old = await this.ownSkillText(name);
      if (old === null) throw new Error('not-found');
      const next = withMetadata(old, { [RECIPE_MODEL_INVOCATION]: on ? 'allowed' : null });
      if (next === old) return;
      await this.keepCopy(p);
      await writeFileAtomic(join(p.from, 'SKILL.md'), next);
      this.changed();
    });
  }

  /**
   * «Convertir en mía»: a skill of a read-only layer (a project's, or «Tuyas en Claude
   * Code») copied into «Tuya», where it can be changed. By the same safe read as the bridge's package
   * (the folder checked right before; plain files only, from its real path). Never over one of «Tuya».
   */
  copyToOwn(layer: string, name: string): Promise<void> {
    return this.serial(async () => {
      if (layer === this.userLayer || !validSkillName(name)) throw new Error('not-found');
      const dir = await this.skillsDirOf(layer);
      if (!dir || !(await listFolders(dir)).includes(name)) throw new Error('not-found');
      const dest = join(this.userDir, 'skills', name);
      if ((await this.layerPieces()).some((p) => p.kind === 'skill' && p.name === name) || (await isLink(dest)) || (await folderExists(dest))) throw new Error('exists');
      const real = await safeSkillFolder(dir, name, this.forbidden, this.allowed);
      if (real === null) throw new Error('not-found');
      if (real === 'unsafe') throw new Error('unsafe');
      if (!(await folderFits(real, ZIP_LIMITS))) throw new Error('too-big');
      await copyIntoOwn(real, dest, this.userDir, layer, name);
      // A skill only the user launched (a hint): in «Tuya» it is a recipe, in the standard form; Claude
      // Code's own key is the bridge's to add. Its inputs.schema.json stays.
      const md = await readTextCapped(join(dest, 'SKILL.md'), MAX_SKILL_BYTES);
      if (md !== null && recipeDetails(parseSkill(md)).manualOnly) {
        await writeFileAtomic(join(dest, 'SKILL.md'), withMetadata(withoutKey(md, 'disable-model-invocation'), { [RECIPE_KIND]: 'recipe' }));
      }
      this.changed();
    });
  }

  /** On or off: kept in `battuta.json` (no standard says it). */
  setEnabled(kind: LibraryPieceKind, name: string, on: boolean): Promise<void> {
    return this.serial(async () => {
      if (!(await this.layerPieces()).some((p) => p.kind === kind && p.name === name)) throw new Error('not-found');
      const m = await this.manifest();
      const key = `${FOLDER[kind]}/${name}`;
      const disabled = new Set(m.disabled ?? []);
      if (on) disabled.delete(key); else disabled.add(key);
      await writeJsonAtomic(join(this.userDir, 'battuta.json'), { ...m, disabled: [...disabled].sort() });
      this.changed();
    });
  }

  /** «Quitar»: a copy is kept first (nothing goes without a way back, spec 2). */
  remove(kind: LibraryPieceKind, name: string): Promise<void> {
    return this.serial(async () => {
      const p = (await this.layerPieces()).find((x) => x.kind === kind && x.name === name);
      if (!p) throw new Error('not-found');
      await this.keepCopy(p);
      // A link is only unlinked: what it points at is not Battuta's.
      if (kind === 'skill' && !(await isLink(p.from))) await removeFolder(p.from); else await removeFile(p.from);
      const m = await this.manifest();
      const key = pieceKey(p);
      if (m.disabled?.includes(key)) await writeJsonAtomic(join(this.userDir, 'battuta.json'), { ...m, disabled: m.disabled.filter((x) => x !== key) });
      this.changed();
    });
  }

  /** read_skill: one skill of «Tuya» whole, or the list of them. */
  async forSession(name?: string): Promise<string> {
    const own = (await this.layerPieces()).filter((p) => p.kind === 'skill');
    if (!name) {
      const mine = own.length ? own.map((p) => `- ${p.name}: ${p.description}${p.enabled ? '' : ' (turned off)'}`).join('\n') : 'The user keeps no skills in Battuta yet.';
      // The kit's recipes, which sessions and routines can use by name too (read only: a change goes to the user's copy).
      const kit = (await this.kitPieces()).filter((p) => !own.some((o) => o.name === p.name));
      return kit.length ? `${mine}\n\nIncluded in Battuta (recipes, read only; to change one the user makes a copy in Recetas):\n${kit.map((p) => `- ${p.name}: ${p.description}`).join('\n')}` : mine;
    }
    const p = own.find((x) => x.name === name);
    if (!p) return `No skill named "${name}" among the skills the user keeps in Battuta. Skills: ${own.map((x) => x.name).join(', ') || 'none'}.`;
    const md = (await this.ownSkillText(name)) ?? '';
    if (!p.recipe) return md;
    // A recipe: its form too, so a change through propose_recipe starts from what is there.
    const form = await this.recipeForm(this.userLayer, name);
    const fields = (form?.fields ?? []).map(fieldDraft);
    return `${md}\n\n--- This skill is a recipe (change it with propose_recipe). Its form now: ${JSON.stringify({ title: p.title ?? null, fields, needsFiles: !!form?.needsFiles, modelMayUse: p.modelMayUse })}`;
  }

  /** «Exportar»: «Tuya» as a zip, the same folders and files as on disk. */
  async exportZip(): Promise<Buffer> {
    const files = await readTree(this.userDir, ZIP_LIMITS);
    return zipFiles(files.map((f) => ({ name: f.rel, data: f.data })), new Date(this.now));
  }

  /**
   * «Importar»: skills, agents and commands from a zip (one exported by Battuta or any folder of
   * skills), into «Tuya». One with a name already there replaces it, a copy kept first. Anything else
   * in the archive is ignored; what does not follow the standard is skipped and said.
   */
  importZip(zip: Buffer): Promise<LibraryImportResult> {
    return this.serial(async () => {
      const work = join(this.d.workDir, `import-${this.d.newId()}`);
      const file = `${work}.zip`;
      const result: LibraryImportResult = { added: [], replaced: [], skipped: [] };
      try {
        await makeFolder(this.d.workDir, 0o700);
        await writeFileAtomic(file, zip, 0o600);
        const { entries, total } = await listZip(file);
        if (total > ZIP_LIMITS.files) throw new Error('too-big');
        // What Finder and others add (`__MACOSX/`, `.DS_Store`) is not part of anything.
        const files = entries.filter((e) => !e.dir).map((e) => ({ e, path: e.name.replace(/\\/g, '/').replace(/^\.\//, '') }))
          .filter((f) => { const top = f.path.split('/')[0]!; return top !== '__MACOSX' && !top.startsWith('.'); });
        // An archive of one folder (`my-library/skills/…`): that folder is the library.
        const tops = new Set(files.map((f) => f.path.split('/')[0]));
        const strip = tops.size === 1 && !['skills', 'agents', 'commands'].includes([...tops][0]!) && files.every((f) => f.path.includes('/')) ? `${[...tops][0]}/` : '';
        const pieces = new Map<string, { kind: LibraryPieceKind; name: string; files: { index: number; rel: string }[] }>();
        let bytes = 0;
        for (const { e, path } of files) {
          const rel = path.startsWith(strip) ? path.slice(strip.length) : path;
          const seg = rel.split('/');
          if (seg.some((s) => !s || s === '.' || s === '..' || s.startsWith('.') || /[:\u0000]/.test(s))) continue;
          bytes += e.size;
          if (bytes > ZIP_LIMITS.bytes || e.size > ZIP_LIMITS.perFile) throw new Error('too-big');
          let kind: LibraryPieceKind | null = null;
          let name = '';
          let inside = '';
          if (seg[0] === 'skills' && seg.length >= 3) { kind = 'skill'; name = seg[1]!; inside = seg.slice(2).join('/'); }
          else if ((seg[0] === 'agents' || seg[0] === 'commands') && seg.length === 2 && seg[1]!.endsWith('.md')) { kind = seg[0] === 'agents' ? 'agent' : 'command'; name = seg[1]!.slice(0, -3); inside = seg[1]!; }
          if (!kind) continue;
          const key = `${FOLDER[kind]}/${name}`;
          const piece = pieces.get(key) ?? { kind, name, files: [] };
          piece.files.push({ index: e.index, rel: inside });
          pieces.set(key, piece);
        }
        const have = await this.layerPieces();
        for (const piece of pieces.values()) {
          const label = `${FOLDER[piece.kind]}/${piece.name}`;
          if (!validSkillName(piece.name)) { result.skipped.push({ name: label, why: 'bad-name' }); continue; }
          const stage = join(work, FOLDER[piece.kind], piece.kind === 'skill' ? piece.name : '');
          for (const f of piece.files) await writeUnder(stage, f.rel, (await readZipEntry(file, f.index, ZIP_LIMITS.perFile)).data);
          if (piece.kind === 'skill') {
            const raw = await readTextCapped(join(stage, 'SKILL.md'), MAX_SKILL_BYTES);
            const bad = raw === null ? ['no-skill-md'] : checkSkill(parseSkill(raw), piece.name).filter((p) => ['no-front-matter', 'no-name', 'bad-name', 'name-not-folder', 'no-description'].includes(p));
            if (bad.length) { result.skipped.push({ name: label, why: bad[0]! }); continue; }
          }
          const before = have.find((p) => p.kind === piece.kind && p.name === piece.name);
          // Never written over a link (it would write where it points).
          const dest = piece.kind === 'skill' ? join(this.userDir, 'skills', piece.name) : join(this.userDir, FOLDER[piece.kind], `${piece.name}.md`);
          if (untouchable(before) || (await isLink(dest))) { result.skipped.push({ name: label, why: 'linked' }); continue; }
          if (before) await this.keepCopy(before);
          if (piece.kind === 'skill') {
            const dest = join(this.userDir, 'skills', piece.name);
            await removeFolder(dest);
            await copyFolder(stage, dest);
          } else await copyFile(join(stage, `${piece.name}.md`), join(this.userDir, FOLDER[piece.kind], `${piece.name}.md`));
          (before ? result.replaced : result.added).push(label);
        }
        // Nothing in it looked like a library: said plainly, not «0 imported».
        if (!pieces.size) throw new Error('nothing-to-import');
      } finally {
        await removeFolder(work).catch(() => {});
        await removeFile(file).catch(() => {});
      }
      if (result.added.length || result.replaced.length) this.changed();
      return result;
    });
  }
}
