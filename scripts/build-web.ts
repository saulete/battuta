import { fileURLToPath } from 'node:url';
import { buildWeb } from './web-build.ts';

/**
 * Bundles the page into web/dist (app.js + app.css), with the screens of the apps this installation
 * names, and the page engine beside it (scripts/web-build.ts). Takes a few seconds.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
await buildWeb({ root });
// An extension's module may keep something open; the build is done.
process.exit(0);
