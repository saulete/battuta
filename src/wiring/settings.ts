import { join } from 'node:path';
import { HttpError } from '../server/http.ts';
import { ConnectedFolders } from '../core/connected-folders.ts';
import { Modules } from '../core/modules.ts';
import { defaultChoice, type ModulesView } from '../shared/modules.ts';
import { SettingsSchema, defaultSettings, type Settings } from '../core/prefs.ts';
import { appForbidden } from '../system/files.ts';
import { folderHasContent } from '../system/project-info.ts';
import { loadOrCreateToken, readSessionsSince } from '../system/token.ts';
import { ensureDir, readJson } from '../system/store.ts';
import { rememberSettings, writeSettings } from '../core/settings-file.ts';
import { isFile } from '../system/fsinfo.ts';
import { firstTimeParentOf, type Paths } from '../system/paths.ts';

/** The person's settings, or the defaults when there are none. */
export async function loadSettings(paths: Paths): Promise<Settings> {
  return readJson(`${paths.battutaHome}/settings.json`, SettingsSchema, defaultSettings);
}

export interface SettingsDeps {
  opts: { mailOn?: boolean | undefined };
  env: Record<string, string | undefined>;
  paths: Paths;
  basePaths: Paths;
  serverHome: string;
  madeHome: string;
  /** The installed apps' folders, by their real paths (wiring/apps.ts). */
  appFolders?: readonly string[];
  /** Battuta's own installation (the checkout or the app's folder): never Mi Espacio's parent. */
  selfRoot: string;
  onModules: (view: ModulesView, changed: string[]) => void;
}

export interface StartSettings {
  settings: Settings;
  forbidden: ReturnType<typeof appForbidden>;
  connectedFolders: ConnectedFolders;
  token: string;
  /** When every page session was last closed (0: never), read beside the token. */
  sessionsSince: number;
  settingsFile: string;
  before: boolean[];
  firstTimeParent: string;
  firstTimeParentHasContent: boolean;
  modules: Modules;
  bypassAllowed: () => boolean;
  assertBypassAllowed: (mode: string | undefined) => void;
}

export async function createSettings(d: SettingsDeps): Promise<StartSettings> {
  const { opts, env, paths, serverHome, madeHome } = d;
  // What Files, show_file, «Ficheros que escribió», «lo que dejó» and «Restaurar como copia» never open (spec 6).
  // The server's folder by name (its master key, token, passkeys) and, with an extension, the root of
  // the other people stay forbidden too.
  // The installed apps' folders too: their code runs inside Battuta, so no session or panel reaches it.
  const forbidden = [...new Set([...appForbidden({ home: paths.userHome, claudeHome: paths.claudeHome, battutaHome: paths.battutaHome, serverHome, env }), ...(d.appFolders ?? [])])];
  await ensureDir(serverHome);
  await ensureDir(paths.battutaHome);
  const connectedFolders = new ConnectedFolders(paths.battutaHome);
  await connectedFolders.load();
  const token = await loadOrCreateToken(serverHome);
  const sessionsSince = await readSessionsSince(serverHome);
  const settings = await loadSettings(d.basePaths);
  /**
   * «Saltarse los permisos» only with its setting on (spec 6): every server path that
   * takes a permission mode asks here first, so a request made by hand cannot skip the setting.
   */
  const bypassAllowed = (): boolean => settings.defaults.allowBypass;
  const assertBypassAllowed = (mode: string | undefined): void => { if (mode === 'bypassPermissions' && !bypassAllowed()) throw new HttpError(409, 'bypass-off'); };
  // Módulos: a new install answers the first-start question; one from before is Desarrollo, silently.
  const settingsFile = `${serverHome}/settings.json`;
  // Shared with the other people's cores: each save changes only what this one changed (core/settings-file.ts).
  await rememberSettings(settingsFile, settings);
  const before = await Promise.all([isFile(settingsFile), ...['sessions.json', 'projects.json', 'routines.json'].map((f) => isFile(join(paths.battutaHome, f)))]);
  // Written now: routines.json and the rest appear within seconds, and a restart before answering must still ask.
  // A new installation's cleanup removes Battuta's own worktrees from the start.
  if (!settings.modules && !before.some(Boolean)) { settings.modules = { ...defaultChoice(), pending: true }; settings.firstTime = 'pending'; settings.prepare = 'pending'; settings.cleanupMode = 'real'; settings.cleanupChosen = true; await writeSettings(settingsFile, settings); }
  // A new install from before this step, with its first-start question still waiting, sees the guide
  // too; one that already has projects or sessions does not (it is not repeated).
  else if (settings.modules?.pending && settings.firstTime === undefined && !before.slice(1).some(Boolean)) { settings.firstTime = 'pending'; settings.prepare = 'pending'; await writeSettings(settingsFile, settings); }
  // An install that was waiting at Mi Espacio before this version still gets the adaptive step.
  else if (settings.firstTime === 'pending' && settings.prepare === undefined) { settings.prepare = 'pending'; await writeSettings(settingsFile, settings); }
  /**
   * Where Mi Espacio and the demo are proposed: `~/Battuta` (next to a test instance's data folder),
   * or `~/Battuta-workspace` when that one is Battuta's own installation or a repository
   * (firstTimeParentOf). The forbidden places are refused when it is made (Projects.prepareParent).
   */
  const firstTimeParent = firstTimeParentOf(madeHome, d.selfRoot);
  // Said to the page with the state; the guide uses the folder all the same, without asking.
  const firstTimeParentHasContent = await folderHasContent(firstTimeParent);
  const modules = new Modules({ choice: settings.modules ?? defaultChoice(), save: async (c) => { settings.modules = c; await writeSettings(settingsFile, settings); }, onChange: (view, changed) => d.onModules(view, changed), ...(opts.mailOn ? { forceOn: ['mail'] } : {}) });
  return { settings, forbidden, connectedFolders, token, sessionsSince, settingsFile, before, firstTimeParent, firstTimeParentHasContent, modules, bypassAllowed, assertBypassAllowed };
}
