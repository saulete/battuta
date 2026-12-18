/**
 * «Nuevo» (spec 6): the folder name made from whatever name the person types. Shared
 * by the server, which creates the folder, and the page, which shows live where it will go. Pure.
 *
 * Only `a-z`, `0-9` and inner dashes come out: no separators, no `.` or `..`, no leading dash (an
 * option to a program), no trailing dot or space (Windows drops them), never a name Windows keeps
 * for a device (CON, NUL, COM1…), and at most FOLDER_MAX characters.
 */
export const FOLDER_MAX = 64;

/** Windows device names, also with an extension (`con.txt`); superscript digits count too. */
export const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/**
 * Why Windows cannot keep one part of a path, or null: a device name, `:` (a stream), a backslash
 * (a separator there), a control character or a trailing dot or space (which it drops). A project
 * can be synced to a Windows computer, so a name Battuta writes or reads there obeys it everywhere.
 */
export function windowsNameProblem(part: string): string | null {
  if (/[\\:]/.test(part)) return 'no «:» nor backslash';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(part)) return 'no control characters';
  if (/[. ]$/.test(part)) return 'no trailing dot or space';
  if (WINDOWS_RESERVED.test(part)) return 'a name Windows keeps for a device (CON, NUL, COM1…)';
  return null;
}

/** Letters that are not a base letter plus a mark, so stripping marks leaves them as they are. */
const LETTERS: Record<string, string> = {
  ß: 'ss', ẞ: 'ss', æ: 'ae', Æ: 'ae', œ: 'oe', Œ: 'oe', ø: 'o', Ø: 'o', đ: 'd', Đ: 'd', ð: 'd', Ð: 'd',
  þ: 'th', Þ: 'th', ł: 'l', Ł: 'l', ı: 'i', ħ: 'h', Ħ: 'h', ŋ: 'n', Ŋ: 'n',
};

const trimDashes = (s: string) => s.replace(/^-+|-+$/g, '');

/** What a name written only in another script (Greek, Cyrillic, Chinese…) gets: it has no ASCII form. */
export const FALLBACK_FOLDER = 'project';

/**
 * «Consultas Q4 & docs» → `consultas-q4-docs`; null when nothing usable remains (only symbols or
 * emoji). A name of letters with no ASCII form gets FALLBACK_FOLDER (the display name keeps them).
 */
export function folderNameOf(name: string): string | null {
  const ascii = name
    .normalize('NFC')
    .replace(/[^\u0000-\u007f]/g, (c) => LETTERS[c] ?? c)
    // Compatibility forms too (full-width letters, ligatures, superscripts), then the marks go.
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
  let slug = trimDashes(ascii.replace(/[^a-z0-9]+/g, '-'));
  if (slug.length > FOLDER_MAX) slug = trimDashes(slug.slice(0, FOLDER_MAX));
  if (!slug) return /[\p{L}\p{N}]/u.test(name) ? FALLBACK_FOLDER : null;
  // A device name stays usable with a suffix (`con` → `con-1`): never refused for something typed.
  return WINDOWS_RESERVED.test(slug) ? `${slug}-1` : slug;
}

/** A name that is already clean (the `-2` the page offers back), as the server takes it. */
export const isFolderName = (folder: string): boolean => folderNameOf(folder) === folder;

/** `slug-n`, cut so it still fits in FOLDER_MAX. */
export function withSuffix(slug: string, n: number): string {
  const tail = `-${n}`;
  return `${trimDashes(slug.slice(0, FOLDER_MAX - tail.length))}${tail}`;
}
