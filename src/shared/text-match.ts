/** Text as searched: no accents, no capitals. The palette and the rail's filter read it the same. */
export const norm = (s: string): string => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
