/** Text as searched: no accents, no capitals. The palette and the rail's filter read it the same. */
export const norm = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
