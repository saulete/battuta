/**
 * Development helper: the screens of a test Battuta, in every skin and theme, at a desktop and a
 * phone width, with their design measurements.
 *
 *   node scripts/design-shots.ts --out <folder> [--skins warm,corp,terra] [--light-only]
 *                               [--routes bandeja,sesiones,…]
 *
 * Each capture is one folder with `shot.png` and `measures.json`; `index.json` at the top lists them
 * all. `--routes` takes the default names or a route path (with `${project}`, `${session}` and
 * `${document}`), so a screen that is not in the list can be looked at without
 * changing the script.
 * The test Battuta is the one the axe tests use (`openA11y`): a fake engine, one project, one
 * session, one document and one piece of each kind.
 *
 * The command line lives in `design-shots/args.ts`, the screens and captures in `plan.ts` and what
 * the page is measured with in `measures.ts`; this file is the command and its door.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { A11yPage } from '../test/a11y-axe-support.ts';
import { until } from '../test/until.ts';
import { isMain } from './test.ts';
import { parseArgs, UsageError, type Options } from './design-shots/args.ts';
import { planCaptures, type Capture, type Skin } from './design-shots/plan.ts';
import { MEASURE, machineLeak, type Measures } from './design-shots/measures.ts';

export {
  DEFAULT_ROUTES,
  SKINS,
  VIEWPORTS,
  fillIds,
  planCaptures,
  resolveRoutes,
  slug,
  type Capture,
  type DefaultRoute,
  type RouteSpec,
  type Scheme,
  type ShotIds,
  type Skin,
  type Viewport,
} from './design-shots/plan.ts';
export { parseArgs, UsageError, type Options } from './design-shots/args.ts';
export { MEASURE, machineLeak, type Measures } from './design-shots/measures.ts';

async function setSkin(page: A11yPage, skin: Skin): Promise<void> {
  const response = await page.post('/api/ui', { skin: { id: skin } });
  if (!response.ok) throw new Error(`could not set the ${skin} skin (${response.status})`);
  await until(async () => (await page.evaluate('document.documentElement.dataset.skin')) === skin, `the ${skin} skin on the page`, 10_000);
}

async function waitFor(page: A11yPage, selector: string): Promise<void> {
  await until(async () => (await page.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`)) === true, `${selector} on the screen`, 20_000);
}

/** The person's real git email, read before `openA11y` gives the test instance a neutral one. */
function gitEmail(): string {
  try {
    return execFileSync('git', ['config', '--global', '--get', 'user.email'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

async function capture(page: A11yPage, out: string, item: Capture, email: string): Promise<Record<string, unknown>> {
  await page.go(item.route);
  if (item.waitFor) await waitFor(page, item.waitFor);
  await page.evaluate('window.scrollTo(0, 0)');
  await page.evaluate('new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))');
  const shown = await page.evaluate(`(() => {
    const values = [...document.querySelectorAll('input, textarea, select')].map((el) => el.value || '');
    return [document.body.innerText, ...values].join('\\n');
  })()`) as string;
  const leak = machineLeak(shown, email);
  if (leak) throw new Error(`the screen shows ${leak}`);
  const measures = await page.evaluate(MEASURE) as Measures;
  const shot = await page.send('Page.captureScreenshot', { format: 'png' }) as { data?: string };
  if (!shot.data) throw new Error('Chrome returned no screenshot');
  const folder = join(out, item.id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'shot.png'), Buffer.from(shot.data, 'base64'));
  const record = { screen: item.screen, route: item.route, skin: item.skin, scheme: item.scheme, viewport: item.viewport, measures };
  await writeFile(join(folder, 'measures.json'), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

async function main(): Promise<void> {
  let opts: Options;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    if (e instanceof UsageError) {
      (e.code === 0 ? console.log : console.error)(e.message);
      process.exitCode = e.code;
      return;
    }
    throw e;
  }

  const out = resolve(opts.out);
  await mkdir(out, { recursive: true });
  const previous = (await readdir(out)).filter((name) => name !== 'index.json');
  if (previous.length) {
    console.warn(`design-shots: ${out} already has ${previous.length} entries; this pass writes next to them, and index.json lists only this pass`);
  }
  const realEmail = gitEmail();
  const captures: Record<string, unknown>[] = [];
  const errors: string[] = [];
  let page: A11yPage | undefined;
  try {
    const { openA11y, skip } = await import('../test/a11y-axe-support.ts');
    if (skip) throw new Error(String(skip));
    page = await openA11y();
    const plan = planCaptures(opts, page.ids);
    console.log(`design-shots: ${plan.length} captures in ${out}`);
    let lastSkin: Skin | undefined;
    let lastView = '';
    for (const item of plan) {
      try {
        if (item.skin !== lastSkin) {
          await setSkin(page, item.skin);
          lastSkin = item.skin;
        }
        const view = `${item.scheme}-${item.viewport.width}x${item.viewport.height}`;
        if (view !== lastView) {
          await page.view(item.viewport.width, item.viewport.height, item.viewport.mobile, item.scheme);
          lastView = view;
        }
        const record = await capture(page, out, item, realEmail);
        captures.push({ id: item.id, folder: item.id, ...record });
        console.log(`  ${item.id}`);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        errors.push(`${item.id}: ${message}`);
        captures.push({ id: item.id, error: message });
        console.error(`  ✖ ${item.id}: ${message.slice(0, 300)}`);
      }
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    errors.push(message);
    console.error(`design-shots: ${message}`);
  } finally {
    try {
      await page?.close();
    } catch (e) {
      errors.push(`closing the page: ${e instanceof Error ? e.message : String(e)}`);
    }
    const index = {
      generatedAt: new Date().toISOString(),
      script: 'scripts/design-shots.ts',
      options: { skins: opts.skins, schemes: opts.schemes, routes: opts.routes },
      captures,
      errors,
    };
    await writeFile(join(out, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  }
  if (errors.length) {
    console.error(`design-shots: ${errors.length} error(s); see ${join(out, 'index.json')}`);
    process.exitCode = 1;
  } else {
    console.log(`design-shots: ${captures.length} captures in ${out}`);
  }
}

if (isMain(process.argv[1], import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.stack ?? e.message : String(e));
    process.exitCode = 1;
  });
}
