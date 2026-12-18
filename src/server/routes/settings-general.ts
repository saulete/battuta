import { isAbsolute } from 'node:path';
import { HttpError, mustAdminister, sendEmpty, sendJson, type Route } from '../http.ts';
import type { EventHub } from '../events.ts';
import { GeneralSchema, NotificationsSchema, type Settings, type UiFile } from '../../core/prefs.ts';
import type { Library } from '../../core/library.ts';
import type { Projects } from '../../core/projects.ts';
import type { CoordinatorCap } from '../../core/coordinator-cap.ts';
import type { AccountView } from '../../shared/api.ts';
import type { Lang } from '../../shared/i18n/t.ts';
import type { Paths } from '../../system/paths.ts';
import { appRun } from '../../system/packaged.ts';
import { currentPlan, autostartInstalled, installCommand } from '../../system/autostart.ts';
import { forbiddenPlace } from '../../system/changed-files.ts';
import { writeJsonAtomic } from '../../system/store.ts';
import { writeSettings } from '../../core/settings-file.ts';

export interface SettingsGeneralDeps {
  env: Record<string, string | undefined>;
  /** Battuta's own folder (the checkout or the app), the server's home, and the entry the autostart runs. */
  selfRoot: string;
  serverHome: string;
  main: string;
  /** In a container the platform starts Battuta: no autostart command. */
  container: boolean;
  /** The language of now, in its box: several parts of the app read and write it. */
  lang: { get(): Lang; set(next: Lang): void };
  /** The person's ui.json, where their language is written. */
  page: { readonly file: string; ui: UiFile };
  /** The server's settings, changed in place, and the file they are written to. */
  settings: Settings;
  settingsFile: string;
  paths: Pick<Paths, 'cloneDir' | 'battutaHome'>;
  /** The places nothing is cloned into. */
  forbidden: string[];
  /** Where Claude's account signs in, from the catalogue (never the email, the organization or the plan). */
  account: () => AccountView | null;
  library: Pick<Library, 'kitChanged'>;
  projects: Pick<Projects, 'invalidate'>;
  coordinatorCap: Pick<CoordinatorCap, 'view'>;
  hub: Pick<EventHub, 'publish'>;
  /**
   * Whether the person of this request administers this Battuta: the server's own settings (theme,
   * clone folder, coordinator's cap, notifications, and whether connectors and flows reach a private
   * network) are theirs alone. One person: always; several: the layer says (contract 7), and nobody
   * when it does not.
   */
  administers: () => Promise<boolean>;
}

/** Ajustes › General and the notifications (spec 6): language, theme, clone folder, autostart and the rest. */
export function settingsGeneralRoutes(d: SettingsGeneralDeps): Route[] {
  const { env, selfRoot, serverHome, main, container, lang, page, settings, settingsFile, paths, forbidden, library, projects, coordinatorCap, hub } = d;
  return [
    {
      method: 'GET', path: '/api/settings/general', access: 'session',
      handler: async ({ res }) => {
        // A relative BATTUTA_EXTENSION cannot go in the autostart file (it refuses it): Estado says no.
        const app = await appRun(env, selfRoot);
        const plan = await currentPlan(env, main, env.BATTUTA_HOME ? serverHome : undefined, app).catch(() => null);
        // The app off its place (the disk image, a temporary copy): no command, and Estado says why.
        const autostartBlocked = !app || app.place === 'ok' && app.entry ? null : app.place === 'unknown' || !app.entry ? 'open-from-icon' as const : 'move-app' as const;
        // What Estado's «Instalar» types in its terminal; none in a container, which the platform starts.
        // The app: its own stable entry, never the node on PATH.
        const autostartCommand = container || autostartBlocked ? null
          : installCommand({ platform: process.platform, command: app?.entry ? [app.entry] : [process.execPath, main] });
        sendJson(res, 200, { administers: await d.administers(), language: lang.get(), theme: settings.theme, cloneDir: settings.cloneDir ?? paths.cloneDir, coordinatorCap: settings.coordinatorCap, allowPrivateNetworks: settings.allowPrivateNetworks, flowsPrivateNetworks: settings.flowsPrivateNetworks, dataDir: paths.battutaHome, autostart: plan ? await autostartInstalled(plan) : false, autostartCommand, autostartBlocked, account: d.account() });
      },
    },
    {
      method: 'POST', path: '/api/settings/general', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(GeneralSchema);
        // The server's own settings (all but the language, which is the person's): whoever
        // administers it, or nothing of this change is kept.
        if (b.theme !== undefined || b.cloneDir !== undefined || b.coordinatorCap !== undefined || b.allowPrivateNetworks !== undefined || b.flowsPrivateNetworks !== undefined) await mustAdminister(d.administers);
        if (b.cloneDir !== undefined && !isAbsolute(b.cloneDir)) throw new HttpError(400, 'bad-folder');
        // Refused when saved, not only when used: in or under a forbidden place (spec 6).
        if (b.cloneDir !== undefined && await forbiddenPlace(b.cloneDir, forbidden)) throw new HttpError(400, 'forbidden');
        // The language is the person's: their ui.json, written before it counts, and the
        // server's settings.json only for what is the server's.
        if (b.language) {
          await writeJsonAtomic(page.file, { ...page.ui, language: b.language });
          page.ui = { ...page.ui, language: b.language };
          const was = lang.get(); lang.set(b.language); if (was !== lang.get()) { library.kitChanged(); projects.invalidate(); }
        }
        if (b.theme) settings.theme = b.theme;
        if (b.cloneDir) settings.cloneDir = b.cloneDir;
        if (b.coordinatorCap) settings.coordinatorCap = b.coordinatorCap;
        if (b.allowPrivateNetworks !== undefined) settings.allowPrivateNetworks = b.allowPrivateNetworks;
        if (b.flowsPrivateNetworks !== undefined) settings.flowsPrivateNetworks = b.flowsPrivateNetworks;
        if (b.theme || b.cloneDir || b.coordinatorCap || b.allowPrivateNetworks !== undefined || b.flowsPrivateNetworks !== undefined) await writeSettings(settingsFile, settings);
        if (b.coordinatorCap) hub.publish('coordination', coordinatorCap.view());
        hub.publish('settings', { lang: lang.get(), theme: settings.theme });
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/settings/notifications', access: 'session',
      handler: async ({ res, body }) => {
        settings.notifications = (await body(NotificationsSchema)).value;
        await writeSettings(settingsFile, settings);
        hub.publish('settings', { notifications: settings.notifications });
        sendEmpty(res, 204);
      },
    },
  ];
}
