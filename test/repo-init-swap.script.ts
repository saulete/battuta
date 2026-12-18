/**
 * Run by test/git-init.test.ts with a fake git first in PATH: git's path is found once per
 * process, so the swap needs a process of its own. «Iniciar git» on argv[2], with argv[3] as the
 * only forbidden place and argv[4] as the home folder; prints its result as JSON. Not a test file
 * itself (its name does not end in .test.ts).
 */
import { initRepo } from '../src/system/git-init.ts';

const [folder, forbidden, home] = process.argv.slice(2) as [string, string, string];
const r = await initRepo(folder, { home, forbidden: [forbidden], identity: { name: 'Ana Prueba', email: 'ana@example.invalid' }, confirmSecrets: true, confirmBig: true });
console.log(JSON.stringify(r));
