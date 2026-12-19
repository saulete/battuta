/**
 * Installing an app from the page (docs/spec.md, «Aplicaciones»): a copy of a folder the person
 * names, read first as the start reads it, updated from that folder again or removed. The start loads
 * the copies alongside `BATTUTA_APP_PATHS`; every change waits for a restart.
 */
export { AppInstaller, type InstallerDeps, type InstallsView } from './installer.ts';
export { InstallRefused } from './errors.ts';
