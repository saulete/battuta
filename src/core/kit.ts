import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The Office kit: recipes that come with Battuta, as standard skills in its own code
 * (`src/kit/recipes/<language>/<name>/`), one whole folder per language with the same names and
 * field ids. They are a read-only layer of the Library («Incluidas en Battuta»), the farthest one: a
 * piece of «Tuya» with the same name wins. Their texts live there and not in the language chunks
 * (`src/shared/i18n/messages/{es,en}/`), because each is a skill that «Hacer mi copia» copies whole
 * into the person's Library.
 */
export { KIT_LAYER } from '../shared/recipes.ts';
export { copyIntoOwn } from './kit-copy.ts';

/** Where the kit's recipes of each language are, next to this code. */
export const KIT_ROOT = fileURLToPath(new URL('../kit/recipes/', import.meta.url));

export const kitDirFor = (lang: 'es' | 'en'): string => join(KIT_ROOT, lang);
