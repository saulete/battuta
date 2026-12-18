/**
 * Run by test/git-init.test.ts with a fake git first in PATH: «Iniciar git» on argv[2],
 * with argv[3] as the home folder; prints its result as JSON. Not a test file itself (its name does
 * not end in .test.ts).
 */
import { initRepo } from '../src/system/git-init.ts';

const [folder, home] = process.argv.slice(2) as [string, string];
const r = await initRepo(folder, { home, forbidden: [], identity: { name: 'Ana Prueba', email: 'ana@example.invalid' } });
console.log(JSON.stringify(r));
