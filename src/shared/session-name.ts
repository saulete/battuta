const NAME_MAX = 60;

/**
 * A session's name from a text: one line, at most 60 characters. Shared by the server and the launch
 * box, which names a session with files after its words (the server takes names up to 200).
 */
export const nameFrom = (text: string): string => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length <= NAME_MAX ? one : `${one.slice(0, NAME_MAX - 1).trimEnd()}…`;
};

/** The command that takes a conversation up again outside Battuta (spec 5, «Devolver al IDE», «Llevar a la terminal»). */
export const resumeCommand = (id: string): string => `claude --resume ${id}`;

/** Born in an IDE, by its `entrypoint` (claude-vscode, claude-jetbrains…): its history lists it (spec 5). */
export const isIdeEntrypoint = (entrypoint: string | null | undefined): boolean => {
  const e = entrypoint ?? '';
  return e.includes('vscode') || e.includes('jetbrains') || e.includes('ide');
};

/**
 * Where a session goes when Battuta lets it go (spec 5): back to the IDE only one adopted
 * from it; sessions born in Battuta go to the terminal (the IDE does not list them).
 */
export const handOffOf = (origin: string | undefined, entrypoint: string | null | undefined): 'ide' | 'terminal' =>
  origin === 'adopted' && (entrypoint === undefined || entrypoint === null || isIdeEntrypoint(entrypoint)) ? 'ide' : 'terminal';
