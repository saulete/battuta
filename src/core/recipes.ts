import { isAbsolute, join, relative, sep } from 'node:path';
import { KNOWN_ASSISTANTS, savedAssistant, type AssistantId } from '../shared/assistants.ts';
import { z } from 'zod';
import { Files, FilesError } from '../system/files.ts';
import { BLOCKING_PROBLEMS, type Library } from './library.ts';
import { KIT_LAYER } from './kit.ts';
import { kitCopyChanges, kitKeepMine } from './kit-copy.ts';
import { routineRecipe, type Routine } from './routines.ts';
import {
  checkValues, formUsable, launchText, parseFormSchema, recipeTitle, schemaOf, MAX_VALUE, MAX_INDICATIONS, MAX_PROJECT_ATTACHMENTS, MAX_UPLOADED_ATTACHMENTS,
  type FieldDraft, type LaunchAttachment, type LaunchLabels,
} from '../shared/recipes.ts';
import { attachmentPath, type RecipeView, type RecipesView, type RoutineRecipeRef } from '../shared/api.ts';

/**
 * Recetas: what Recetas lists, and launching one. A
 * launch is a normal session whose first message is `/battuta:<recipe>` with the values in text; the
 * skill reaches the engine by the Library's bridge, like any other. Everything a launch names is
 * checked here first: the recipe is one the Library lists, the values fit its form as it is now, and
 * every attachment is a file Battuta saved for it or a file or folder inside the project, by the
 * Files panel's own checks (never a path of its own making).
 */

const Effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export const LaunchSchema = z.object({
  layer: z.string().min(1).max(4200),
  name: z.string().min(1).max(200),
  projectPath: z.string().min(1).max(4096),
  values: z.record(z.string().max(100), z.string().max(MAX_VALUE)).optional(),
  attachments: z.object({
    /** Files uploaded for this launch (POST /api/attachments): the paths it answered. */
    uploaded: z.array(z.string().min(1).max(4096)).max(MAX_UPLOADED_ATTACHMENTS).optional(),
    /** Files and folders of the project, relative to it. */
    project: z.array(z.string().min(1).max(4096)).max(MAX_PROJECT_ATTACHMENTS).optional(),
  }).optional(),
  indications: z.string().max(MAX_INDICATIONS).optional(),
  // The same options as a new session (spec 6).
  permissionMode: z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto']),
  level: z.enum(['fast', 'normal', 'advanced', 'superior']).optional(),
  model: z.string().max(300).optional(),
  effort: Effort.optional(),
  ultracode: z.boolean().optional(),
  worktree: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/).optional(),
  /** Which assistant runs it: Claude Code unless another is chosen. */
  assistant: z.enum(KNOWN_ASSISTANTS).optional(),
});
export type LaunchInput = z.infer<typeof LaunchSchema>;

/** Why a launch or a routine's recipe does not go: a stable code, and what is missing when it is that. */
export class RecipeError extends Error {
  readonly missing: string[];
  constructor(code: string, missing: string[] = []) { super(code); this.missing = missing; }
}

export interface RecipesDeps {
  library: Library;
  /** The projects a recipe may launch in: known to Battuta, there and not hidden. */
  projects: () => Promise<{ path: string; name: string }[]>;
  /** Starts a session (SessionManager.create). */
  create: (o: { cwd: string; text: string; permissionMode: LaunchInput['permissionMode']; assistant?: AssistantId; level?: LaunchInput['level']; model?: string; effort?: z.infer<typeof Effort>; ultracode?: boolean; worktree?: string; name: string; readable?: LaunchAttachment[]; recipe?: { name: string; layer: string } }) => Promise<string>;
  /** Where the launch box's uploads go (`attachments/new`): the only place an uploaded file may be named from. */
  uploadDir: string;
  /** «Tuya»'s folder and the kit's now: the mark of a kit recipe's copy and its warning (kit-copy.ts). */
  userDir?: string;
  kit?: () => string | null;
  /** What the Files panel never opens (`forbiddenPaths`). */
  forbidden: string[];
  /** The words of the first message, in the user's language. */
  labels: () => LaunchLabels;
}

/**
 * What a launch attaches that lies outside the session's folder, for read_document: its uploads, and
 * the project's files when it works in a worktree (named by their full path then). Inside the
 * folder there is nothing to add.
 */
const readableOf = (a: LaunchAttachment[]): { readable?: LaunchAttachment[] } => {
  const out = a.filter((x) => isAbsolute(x.path));
  return out.length ? { readable: out } : {};
};

export class Recipes {
  private readonly d: RecipesDeps;
  constructor(d: RecipesDeps) { this.d = d; }

  /**
   * Recetas: the recipes of «Tuya», and every skill another layer marks `disable-model-invocation:
   * true` (only the user launches it) as a hint. A project's skill Claude Code does not show (one of
   * ~/.claude/skills has its name) is left out: launching it would run the other one.
   */
  async list(): Promise<RecipesView> {
    const v = await this.d.library.view();
    const recipes: RecipeView[] = [];
    // The projects the view just read: one read for the whole list.
    const known = v.layers.flatMap((l) => (l.project ? [l.project] : []));
    const own = v.layers.find((l) => l.kind === 'library')?.pieces ?? [];
    // A copy of a kit recipe whose included one changed since it was made (kit-copy.ts).
    const copies = own.filter((p) => p.kind === 'skill' && p.recipe).map((p) => p.name);
    const changed = this.d.userDir && this.d.kit ? await kitCopyChanges(this.d.userDir, this.d.kit(), copies) : new Set<string>();
    for (const layer of v.layers) {
      for (const p of layer.pieces) {
        if (p.kind !== 'skill' || !(p.recipe || p.manualOnly) || p.hiddenByClaudeUser) continue;
        const form = await this.d.library.recipeForm(layer.id, p.name, known);
        const problems = [...p.problems, ...(form ? form.problems : p.problems.includes('unsafe-link') ? [] : ['no-skill-md'])];
        // A kit recipe whose name «Tuya» takes: the person's copy runs, or their plain skill keeps the name.
        // Turned off, it takes no part in the package: the kit's recipe is the one there.
        const mine = layer.kind === 'builtin' ? own.find((x) => x.kind === 'skill' && x.name === p.name && x.enabled) : undefined;
        const replaced = mine ? (mine.recipe ? 'copy' as const : 'taken' as const) : undefined;
        const canLaunch = !replaced && !!form && p.enabled && !p.problems.some((x) => BLOCKING_PROBLEMS.has(x)) && formUsable(form);
        recipes.push({
          layer: layer.id, layerKind: layer.kind, ...(layer.project ? { project: layer.project } : {}),
          name: p.name, title: recipeTitle(p.name, p.title), description: p.description, invocation: p.invocation,
          writable: layer.writable && !p.linked, enabled: p.enabled, hint: !p.recipe, modelMayUse: p.recipe ? p.modelMayUse : !p.manualOnly,
          fields: form?.fields ?? [], needsFiles: !!form?.needsFiles, problems: [...new Set(problems)], canLaunch, ...(p.linked ? { linked: true } : {}), ...(replaced ? { replaced } : {}), ...(changed.has(p.name) ? { kitChanged: true } : {}),
        });
      }
    }
    // Yours first, then by title.
    recipes.sort((a, b) => Number(a.layerKind !== 'library') - Number(b.layerKind !== 'library') || a.title.localeCompare(b.title));
    return { recipes, proposals: v.proposals.filter((p) => !!p.draft.recipe), bridge: v.bridge };
  }

  /** One recipe as Recetas lists it; null when it is not there (any name or layer: only listed ones). */
  async find(layer: string, name: string): Promise<RecipeView | null> {
    return (await this.list()).recipes.find((r) => r.layer === layer && r.name === name) ?? null;
  }

  /** «Quedarme con la mía»: the included one as it is now is what the copy is compared with. */
  async keepMine(name: string): Promise<void> {
    const mine = (await this.list()).recipes.find((r) => r.name === name && r.layerKind === 'library' && r.kitChanged);
    if (!mine || !this.d.userDir || !(await kitKeepMine(this.d.userDir, this.d.kit?.() ?? null, name))) throw new RecipeError('not-found');
  }

  /**
   * The attachments of a launch, each checked: an uploaded file only from the uploads folder, a
   * project's file or folder only inside the project (symlinks resolved, never .git, never a
   * forbidden place). Named relative to the project when the session works there; in a new worktree,
   * by their full path in the project.
   */
  async attachmentsOf(a: { uploaded?: string[]; project?: string[] }, projectPath: string, inWorktree: boolean): Promise<LaunchAttachment[]> {
    const out: LaunchAttachment[] = [];
    for (const p of a.uploaded ?? []) {
      const rel = isAbsolute(p) ? relative(this.d.uploadDir, p) : '';
      // One of the uploads folder's own files: never a subfolder, never a way out.
      if (!rel || rel.includes(sep) || rel.includes('/') || rel === '..') throw new RecipeError('bad-attachment', [p]);
      const e = await new Files(this.d.uploadDir, '').kindOf(rel).catch(() => null);
      if (!e || e.kind !== 'file') throw new RecipeError('bad-attachment', [p]);
      out.push({ path: p, folder: false });
    }
    const files = new Files(projectPath, '', this.d.forbidden);
    for (const p of a.project ?? []) {
      const e = await files.kindOf(p).catch((err: unknown) => { if (err instanceof FilesError || (err as NodeJS.ErrnoException).code) return null; throw err; });
      // The project itself is not an attachment: the session already works there.
      if (!e || !e.path) throw new RecipeError('bad-attachment', [p]);
      out.push({ path: inWorktree ? join(projectPath, e.path) : e.path, folder: e.kind === 'dir' });
    }
    return out;
  }

  /** «Lanzar» and «Lanzar con indicaciones…»: a normal session of the project, named after the recipe. */
  async launch(x: LaunchInput): Promise<{ sessionId: string }> {
    const r = await this.find(x.layer, x.name);
    if (!r) throw new RecipeError('not-found');
    if (!r.canLaunch) throw new RecipeError('cannot-launch');
    const project = (await this.d.projects()).find((p) => p.path === x.projectPath);
    if (!project) throw new RecipeError('project-not-found');
    // A project's skill lives in that project: elsewhere Claude Code would not find it.
    if (r.project && r.project.path !== project.path) throw new RecipeError('other-project');
    const values = checkValues(r.fields, x.values);
    if (!values.ok) throw new RecipeError('missing-values', [...values.missing, ...values.bad]);
    const attachments = await this.attachmentsOf(x.attachments ?? {}, project.path, !!x.worktree);
    if (r.needsFiles && !attachments.length) throw new RecipeError('missing-files');
    // A launch that names no assistant comes from a client from before the field, when only Claude Code
    // existed: it is Claude Code's (`savedAssistant`), never the default of the moment.
    const assistant = savedAssistant(x.assistant);
    // A project's or Claude Code's own skill (`/<name>`): only Claude Code expands it.
    if (assistant !== 'claude-code' && !r.invocation.startsWith('/battuta:')) throw new RecipeError('claude-only');
    const text = launchText({ invocation: r.invocation, fields: r.fields, values: values.values, attachments, ...(x.indications ? { indications: x.indications } : {}), labels: this.d.labels() });
    const sessionId = await this.d.create({
      cwd: project.path, text, permissionMode: x.permissionMode, name: r.title, ...readableOf(attachments),
      // Always named: a recipe never falls to the session's default assistant, which may be another.
      assistant, ...(x.level ? { level: x.level } : {}), ...(x.model ? { model: x.model } : {}), ...(x.effort ? { effort: x.effort } : {}), ...(x.ultracode ? { ultracode: true } : {}), ...(x.worktree ? { worktree: x.worktree } : {}),
      // Which recipe it came from: its runs are listed on that recipe's page (4B).
      recipe: { name: r.name, layer: r.layer },
    });
    return { sessionId };
  }

  /**
   * «Probar» a recipe's draft (spec 6, phases 2 and 3): its first message, as «Lanzar» writes it, with
   * the draft's own form (not the Library's) and the same checks of values and files, in `projectPath`.
   */
  async trialLaunch(d: { name: string; fields: FieldDraft[]; needsFiles: boolean }, x: Pick<LaunchInput, 'values' | 'attachments' | 'indications'>, projectPath: string): Promise<{ text: string; readable?: LaunchAttachment[] }> {
    const schema = schemaOf(d.fields);
    const fields = parseFormSchema(schema ? JSON.stringify(schema) : null).fields;
    const values = checkValues(fields, x.values);
    if (!values.ok) throw new RecipeError('missing-values', [...values.missing, ...values.bad]);
    const attachments = await this.attachmentsOf(x.attachments ?? {}, projectPath, false);
    if (d.needsFiles && !attachments.length) throw new RecipeError('missing-files');
    const text = launchText({ invocation: `/battuta:${d.name}`, fields, values: values.values, attachments, ...(x.indications ? { indications: x.indications } : {}), labels: this.d.labels() });
    return { text, ...readableOf(attachments) };
  }

  /**
   * A routine's recipe against its form as it is now: null when a run can start; else
   * why not, with what is missing in words (the fields' titles, the files). Also for «Crear» on a
   * routine proposal and for the values filled from Te toca.
   */
  async check(ref: RoutineRecipeRef | null, projectPath: string, assistant?: AssistantId): Promise<{ error: string; missing?: string[] } | null> {
    const got = await this.resolve(ref, projectPath);
    // A project's or Claude Code's own skill (`/<name>`) does not run with another assistant.
    if (!('error' in got) && assistant && assistant !== 'claude-code' && !got.recipe.invocation.startsWith('/battuta:')) return { error: 'recipe-claude-only' };
    return 'error' in got ? { error: got.error, ...(got.missing?.length ? { missing: got.missing } : {}) } : null;
  }

  checkRun(r: Routine): Promise<{ error: string; missing?: string[] } | null> { return this.check(routineRecipe(r), r.projectPath, r.assistant); }

  /** The first message of a routine's run with a recipe, in `cwd` (the project, or the run's new worktree). */
  async runText(r: Routine, cwd: string): Promise<string> {
    return (await this.runLaunch(r, cwd)).text;
  }

  /** The first message of a routine's run and what it attaches that read_document may read (only this run's). */
  async runLaunch(r: Routine, cwd: string): Promise<{ text: string; readable?: LaunchAttachment[]; recipe?: { name: string; layer: string } }> {
    const got = await this.resolve(routineRecipe(r), r.projectPath, cwd !== r.projectPath);
    if ('error' in got) throw new RecipeError(got.error, got.missing);
    return { ...readableOf(got.attachments), recipe: { name: got.recipe.name, layer: got.recipe.layer }, text: launchText({ invocation: got.recipe.invocation, fields: got.recipe.fields, values: got.values, attachments: got.attachments, ...(got.ref.indications ? { indications: got.ref.indications } : {}), labels: this.d.labels() }) };
  }

  /**
   * A recipe by its `/battuta:` name, for an assistant that cannot expand it itself: «Tuya» first,
   * then the kit (a copied one: the copy), as a routine finds it. Null when there is no such recipe,
   * it cannot be launched, or it cannot be read now: then nothing is sent.
   */
  async launchBody(name: string): Promise<{ name: string; title: string; body: string; otherFiles: string[]; folder?: string } | 'skill' | null> {
    const list = (await this.list()).recipes;
    // As a launch finds it: one that can be launched, «Tuya» first, then the kit (a copied one: the copy).
    const own = list.find((x) => x.name === name && x.layerKind === 'library');
    const kit = list.find((x) => x.name === name && x.layer === KIT_LAYER && x.replaced !== 'taken' && x.replaced !== 'copy');
    const recipe = own?.canLaunch ? own : kit?.canLaunch ? kit : own ?? kit;
    if (!recipe) {
      // A plain skill of «Tuya» or the kit: not a recipe, OpenCode has it as a skill; its line goes as written.
      const layers = (await this.d.library.view()).layers.filter((l) => l.kind === 'library' || l.id === KIT_LAYER);
      return layers.some((l) => l.pieces.some((p) => p.kind === 'skill' && p.name === name && p.enabled)) ? 'skill' : null;
    }
    if (!recipe.canLaunch) return null;
    const got = await this.d.library.recipeForLaunch(recipe.layer, name);
    return got && got.body ? { name, title: recipe.title, ...got } : null;
  }

  private async resolve(ref: RoutineRecipeRef | null, projectPath: string, inWorktree = false): Promise<
    | { recipe: RecipeView; ref: RoutineRecipeRef; values: Record<string, string>; attachments: LaunchAttachment[] }
    | { error: string; missing?: string[] }
  > {
    if (!ref) return { error: 'recipe-unknown' };
    const list = (await this.list()).recipes;
    // Without a layer: «Tuya» first, then the kit (a session or a proposal may name an included one).
    let recipe = list.find((x) => x.name === ref.name && (ref.layer ? x.layer === ref.layer : x.layerKind === 'library'))
      ?? (ref.layer ? undefined : list.find((x) => x.name === ref.name && x.layer === KIT_LAYER));
    // A kit recipe the person copied: the copy is what runs, checked against its own form. One whose
    // name a plain skill of theirs takes waits for review: never that skill with form values.
    if (recipe?.layer === KIT_LAYER && recipe.replaced === 'taken') return { error: 'recipe-name-taken' };
    if (recipe?.layer === KIT_LAYER && recipe.replaced === 'copy') recipe = list.find((x) => x.layerKind === 'library' && x.name === ref.name);
    if (!recipe || (recipe.project && recipe.project.path !== projectPath)) return { error: 'recipe-unknown' };
    if (!recipe.canLaunch) return { error: 'recipe-cannot-launch' };
    const values = checkValues(recipe.fields, ref.values ?? {});
    const titleOf = (id: string) => recipe.fields.find((f) => f.id === id)?.title ?? id;
    const missing = values.ok ? [] : [...values.missing, ...values.bad].map(titleOf);
    const attachments: LaunchAttachment[] = [];
    for (const a of ref.attachments ?? []) {
      const p = attachmentPath(a);
      try { attachments.push(...(await this.attachmentsOf({ project: [p] }, projectPath, inWorktree))); } catch { missing.push(p); }
    }
    if (recipe.needsFiles && !attachments.length) missing.push(this.d.labels().attachments);
    // A run keeps at most 50 of these, 200 characters each (RunSchema): a long path is cut, never the run.
    if (missing.length || !values.ok) return { error: 'recipe-missing', missing: missing.slice(0, 50).map((m) => m.slice(0, 200)) };
    return { recipe, ref, values: values.values, attachments };
  }
}
