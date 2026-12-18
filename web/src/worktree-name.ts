/** Builds a clean git worktree branch slug from the first words of the prompt plus a unique tail. */
export function slug(text: string, tail: string): string {
  const words = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 3);
  return `${(words.join('-') || 'sesion').slice(0, 34).replace(/-+$/, '')}-${tail}`;
}
