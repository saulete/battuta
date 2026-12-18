#!/usr/bin/env node
/**
 * Runs as root when Battuta's container starts, before Battuta drops its privileges (server phase,
 * spec 6). First, as a last resort, it makes sure Battuta has its home folder. Then it installs
 * the system programs on Ajustes › Servidor's list that the image lacks, and leaves their status
 * for Battuta to show. Whatever happens, it exits 0: Battuta must start anyway.
 *
 * It touches only Battuta's own home folder: HOME and BATTUTA_HOME inside it, real folders of
 * Battuta's, looked at with lstat before anything is made or chowned in them.
 */
import { join } from 'node:path';
import { resolvePaths } from './system/paths.ts';
import { readJson, writeJsonAtomic } from './system/store.ts';
import { ensureOwnedFolder, userIds } from './system/container-home.ts';
import { chownLike, debianTools, installSystemPackages, ownFolder, plainLog } from './system/system-packages.ts';
import { SettingsSchema, defaultSettings } from './core/prefs.ts';

/** The user Battuta runs as (setpriv in the Dockerfile). */
const SERVICE_USER = 'node';

const paths = resolvePaths(process.env);
try {
  const owner = userIds(SERVICE_USER);
  if (!owner) throw new Error(`there is no user ${SERVICE_USER}`);
  const home = ensureOwnedFolder(paths.userHome, paths.userHome, owner);
  if (!home.ok) throw new Error(`home folder: ${home.reason}`);
  if (home.created.length) console.log(`home folder: made ${home.created.join(' ')} for ${SERVICE_USER}`);
  const own = ensureOwnedFolder(paths.userHome, paths.battutaHome, owner);
  if (!own.ok) throw new Error(own.reason);
  if (!(await ownFolder(paths.battutaHome, paths.userHome))) throw new Error(`${paths.battutaHome} is not a folder of the home folder's owner`);
  const log = join(paths.battutaHome, 'system-packages.log');
  if (!(await plainLog(log))) throw new Error(`${log} is not a plain file`);
  const settings = await readJson(join(paths.battutaHome, 'settings.json'), SettingsSchema, defaultSettings);
  const status = await installSystemPackages(settings.systemPackages, debianTools(log));
  const file = join(paths.battutaHome, 'system-packages.json');
  await writeJsonAtomic(file, status);
  await chownLike(paths.userHome, [file, log]);
  console.log(`system programs: ${status.installed.length} installed${status.failed.length ? `, failed: ${status.failed.join(' ')}` : ''}${status.invalid.length ? `, invalid: ${status.invalid.join(' ')}` : ''}`);
} catch (e) {
  console.error(`system programs: skipped (${(e as Error).message})`);
}
