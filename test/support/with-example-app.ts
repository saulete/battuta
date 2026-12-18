import { fileURLToPath } from 'node:url';

/**
 * Imported before test/web-dom.ts: the page under test brings the example app as a page built with it
 * would (test/fixtures/apps/example), its texts, its screen and its places in the rail.
 */
process.env.BATTUTA_APP_PATHS = fileURLToPath(new URL('../fixtures/apps/example', import.meta.url));
