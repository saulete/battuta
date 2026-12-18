import { existsSync } from 'node:fs';
import { which } from '../src/system/exec.ts';

const MAC = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** The Chrome or Chromium the browser tests run in, or null where there is none (they are skipped). */
export async function findChrome(): Promise<string | null> {
  if (process.platform === 'darwin' && existsSync(MAC)) return MAC;
  return (await which('google-chrome')) ?? (await which('chromium')) ?? (await which('chromium-browser'));
}
