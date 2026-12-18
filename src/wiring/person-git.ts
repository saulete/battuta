import { dirname, join } from 'node:path';
import { authorEnv, authorFromConfigOnly, readPersonAuthor, writePersonAuthor, type Author } from '../system/git-author.ts';
import { gitBinary } from '../system/git-bin.ts';
import { configEnv } from '../system/git-head.ts';
import { PERSON_GIT_NEUTRAL, PersonGitConfig } from '../system/git-person.ts';

/**
 * The commit author of the person this core serves. One person: there is no file, and the process's
 * global git config is the author and everything else, as before. Several: the author lives in the
 * person's folder and reaches sessions, the terminal and Battuta's own commits as GIT_AUTHOR/
 * GIT_COMMITTER variables; their credential helpers and signing are cleared from the global config
 * (aliases and `safe.directory` stay) unless the person has their own in `gitconfig` in that folder.
 */
export class PersonGit {
  private readonly file: string | null;
  private config: PersonGitConfig | null = null;
  private author: Author | null = null;

  constructor(file: string | null) { this.file = file; }

  /** Reads the person's author; their own config is read when used, not here. */
  static async load(file: string | null): Promise<PersonGit> {
    const p = new PersonGit(file);
    if (file) {
      p.config = new PersonGitConfig(dirname(file), await gitBinary());
      p.author = await readPersonAuthor(file);
    }
    return p;
  }

  /** Several people: the author is this person's file, not the process's. */
  get multiUser(): boolean { return !!this.file; }

  get current(): Author | null { return this.author; }

  /** What `runChecks` wants: absent for one person, so it reads the global config. */
  get checks(): { author: Author | null } | Record<string, never> {
    return this.file ? { author: this.author } : {};
  }

  get env(): Record<string, string> {
    if (!this.file) return {};
    return {
      ...(this.author ? authorEnv(this.author) : {}),
      ...configEnv([...PERSON_GIT_NEUTRAL, ...(this.config?.read() ?? [])]),
      // gh's own config lives with the person: a session that runs `gh pr create` does not use the administrator's.
      GH_CONFIG_DIR: join(dirname(this.file), 'gh'),
    };
  }

  /** The checks' environment: with several people, their gh config and no administrator token. */
  ghEnvFor<T extends Record<string, string | undefined>>(env: T): T & Record<string, string | undefined> {
    if (!this.file) return env;
    return {
      ...env,
      GH_CONFIG_DIR: join(dirname(this.file), 'gh'),
      GH_TOKEN: undefined,
      GITHUB_TOKEN: undefined,
      GH_ENTERPRISE_TOKEN: undefined,
      GITHUB_ENTERPRISE_TOKEN: undefined,
    };
  }

  async save(name: string, email: string): Promise<void> {
    if (!this.file) throw new Error('person-git: one person keeps the global config');
    const author = { name, email };
    await writePersonAuthor(this.file, author);
    this.author = author;
  }
}

/** The options of a piece that takes `gitEnv`, with this person's author when several people share. */
export function withGitEnv<T extends object>(person: PersonGit, options: T): T & { gitEnv?: () => Record<string, string> } {
  return person.multiUser ? { ...options, gitEnv: () => person.env } : options;
}

/** A routine script's environment with the person's git variables; one person keeps it as it was. */
export function withScriptEnv<T extends Record<string, string | undefined>>(env: T, person: PersonGit): Record<string, string | undefined> {
  return person.multiUser ? { ...env, ...authorFromConfigOnly(person.env) } : env;
}
