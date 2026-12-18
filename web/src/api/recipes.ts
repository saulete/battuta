/** What «Lanzar» sends (POST /api/recipes/launch): the recipe, its project, the form and the session's options. */
export interface RecipeLaunch {
  layer: string; name: string; projectPath: string;
  values?: Record<string, string>;
  attachments?: { uploaded?: string[]; project?: string[] };
  indications?: string;
  permissionMode: string; model?: string; effort?: string; ultracode?: boolean; worktree?: string;
  /** Which assistant runs it; absent: Claude Code. */
  assistant?: string;
}
