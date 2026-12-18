/**
 * The variables with which git hands a hook the repository it runs in (`git rev-parse
 * --local-env-vars`), plus the numbered config pairs. With them, every `git` a child starts works
 * on that repository instead of finding one by its folder: the tests' throwaway repositories
 * would commit into, and rewrite the config of, this one. Used by `test/clean-git-env.ts` (before
 * every test file) and by `scripts/check.ts` (before any `git` it runs and any step it starts).
 */
export const LOCAL_GIT_ENV = [
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_OBJECT_DIRECTORY',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_IMPLICIT_WORK_TREE', 'GIT_GRAFT_FILE', 'GIT_INDEX_FILE', 'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE', 'GIT_PREFIX', 'GIT_SHALLOW_FILE', 'GIT_COMMON_DIR',
];

/** Removes them from `env`, in place. */
export function dropLocalGitEnv(env: NodeJS.ProcessEnv): void {
  for (const name of LOCAL_GIT_ENV) delete env[name];
  for (const name of Object.keys(env)) if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(name)) delete env[name];
}
