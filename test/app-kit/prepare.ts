import { prepareApps } from '../../src/wiring/apps.ts';
import { readAppTemplates } from '../../src/system/app-folders.ts';
import { addTemplates } from '../../src/shared/pages/templates/index.ts';
import { addTemplateTexts } from '../../src/shared/pages/templates/texts.ts';
import type { TemplateTexts } from '../../src/shared/pages/template.ts';

/**
 * The apps the test names (`BATTUTA_APP_PATHS`), taken as the start takes them but not started: their
 * module and texts (prepareApps), and their page templates with what those say to the sessions, as
 * their own. For an app's tests of its parts that do not start a Battuta (test/app-kit/index.ts starts
 * one); importing this module is enough.
 */
const prepared = await prepareApps({ env: { BATTUTA_APP_PATHS: process.env.BATTUTA_APP_PATHS }, extensionApps: [], outside: [], extensionRoutes: [] });
if (prepared.refused.length) throw new Error(`apps not taken: ${prepared.refused.map((r) => `${r.folder}: ${r.problem}`).join('; ')}`);
for (const app of prepared.found) {
  const mod = await readAppTemplates(app);
  if (!mod) continue;
  const problem = addTemplates(app.manifest.id, mod.templates);
  if (problem) throw new Error(`${app.manifest.id}: ${problem}`);
  addTemplateTexts((mod.templates as { name: string }[]).map((t) => t.name), mod.texts as TemplateTexts);
}
