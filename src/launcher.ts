/**
 * The icon of the packaged app: `Contents/MacOS/Battuta` runs this file with the app's own
 * Node (system/packaged.ts, iconScript). What it does is in system/launcher.ts.
 */
import { fileURLToPath } from 'node:url';
import { launch, realDeps } from './system/launcher.ts';
import { isOurBattuta } from './server/client.ts';

const main = fileURLToPath(new URL('./main.ts', import.meta.url));
process.exitCode = (await launch(realDeps({ main, answers: (port, token) => isOurBattuta(port, token) }))) === 'failed' ? 1 : 0;
