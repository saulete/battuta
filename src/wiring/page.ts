import { readJson, writeJsonAtomic } from '../system/store.ts';
import { UiFileSchema, defaultUi, parseBrandConfig, type UiFile } from '../core/prefs.ts';
import type { UiPrefs } from '../shared/api.ts';
import type { Paths } from '../system/paths.ts';

export interface PageDeps {
  env: Record<string, string | undefined>;
  paths: Paths;
}

export interface Page {
  readonly file: string;
  readonly brand: ReturnType<typeof parseBrandConfig>;
  ui: UiFile;
  view: () => UiPrefs;
  openFirstSteps: (publish: (type: string, data: unknown) => void) => Promise<void>;
  unpinGone: (gone: (id: string) => boolean, publish: (type: string, data: unknown) => void) => Promise<void>;
}

export async function createPage(d: PageDeps): Promise<Page> {
  const brand = parseBrandConfig(d.env.BATTUTA_BRAND_JSON);
  const file = `${d.paths.battutaHome}/ui.json`;
  let ui: UiFile = await readJson(file, UiFileSchema, defaultUi);
  /** What the page gets of ui.json: every block, never the language it detected. */
  const view = (): UiPrefs => ({ sidebar: ui.sidebar, context: ui.context, folds: ui.folds, keys: ui.keys, pins: ui.pins, recents: ui.recents, files: ui.files, skin: ui.skin, gitOfferDismissed: ui.gitOfferDismissed, projectFolds: ui.projectFolds, sessionFolds: ui.sessionFolds, tasks: ui.tasks, ...(ui.firstSteps ? { firstSteps: ui.firstSteps } : {}) });
  const page: Page = {
    file,
    brand,
    get ui() { return ui; },
    set ui(next: UiFile) { ui = next; },
    view,
    /** «Primeros pasos», once for this person: already open, or closed, they stay as they are. */
    openFirstSteps: async (publish) => {
      if (ui.firstSteps) return;
      ui = { ...ui, firstSteps: 'open' };
      await writeJsonAtomic(file, ui).catch((e: unknown) => console.error('ui:', e));
      publish('ui', view());
    },
    /**
     * Takes sessions no longer open out of the pins, whatever closed, archived or deleted them:
     * written and told to the page only when something changed.
     */
    unpinGone: async (gone, publish) => {
      const kept = ui.pins.filter((id) => !gone(id));
      if (kept.length === ui.pins.length) return;
      ui = { ...ui, pins: kept };
      await writeJsonAtomic(file, ui).catch((e: unknown) => console.error('ui:', e));
      publish('ui', view());
    },
  };
  return page;
}
