import type { BackupsView } from '../../shared/project-erase.ts';

/** One of Battuta's sessions of a project's folder, as erasing it for good sees it. */
export interface ProjectSessionRef {
  id: string;
  name: string;
  open: boolean;
  working: boolean;
  assistant: string;
  assistantSessionId: string | null;
  cwd: string;
}

/** A session as a journal keeps it: enough to erase what its assistant kept, even once Battuta forgot it. */
export type JournalSession = Pick<ProjectSessionRef, 'id' | 'assistant' | 'assistantSessionId' | 'cwd'>;

/**
 * Erasing a project for good, asked of the rest of Battuta: the sessions of its folder, each erased by
 * its own assistant, and everything else Battuta keeps of the folder, each by its owner (Entregables,
 * Historial, the trash, the lists, the logs). Nothing here names an assistant or a file of Battuta's.
 * Whoever erases (an app, with its own journal) runs the steps in its order.
 */
export interface ProjectErase {
  /** Battuta's sessions of this folder (in it or under it). */
  sessions(projectPath: string): ProjectSessionRef[];
  /** Sessions alive in the folder that Battuta cannot close (started outside it). */
  aliveOutside(projectPath: string): Promise<{ id: string; name: string }[]>;
  close(sessionId: string): Promise<void>;
  /**
   * A session erased for good: Battuta's record of it (when it still has it), what its assistant
   * keeps, and Battuta's own files of it. What could not be erased, as codes.
   */
  eraseSession(s: JournalSession): Promise<string[]>;
  /**
   * The project's folder as it really is (links resolved), when it is one: inside the folder its
   * projects live in, never that folder itself, never empty. Null otherwise, and nothing of it is erased.
   */
  checkFolder(projectPath: string): Promise<string | null>;
  /**
   * Everything else kept of the folder, by each owner (run while the folder is still there), for each
   * way it is written: as Battuta keeps it and as it really is. `tag`: one more name the logs may say
   * it by (its owner's id for it).
   */
  eraseFolder(paths: string[], sessionIds: string[], tag: string): Promise<string[]>;
  /** The working folder itself, only while it is still the project's (a real folder, not a link). */
  removeFolder(projectPath: string): Promise<boolean>;
  /** What the assistants keep apart that Battuta cannot erase one by one. */
  keepsApart(): string[];
  /** The backup copies that hold what is erased now, and until when. */
  backups(): Promise<BackupsView>;
}
