/**
 * The only door of the apps (docs/spec.md, «Aplicaciones»): the contract an app is made for, the
 * registry every app goes through (built in or installed), and the record a data folder keeps of them.
 */
export type { BattutaTool } from '../../engine/engine.ts';
export type { HeldLimits } from '../../shared/session-limits.ts';
export {
  APP_MANIFEST, type AppActivity, type AppDeliverables, type AppKit, type AppMail, type AppManifest, type AppProjects, type AppRoute, type AppServer,
  type AppSession, type AppSessions, type AppStore,
} from './types.ts';
export type { ProjectErase, ProjectSessionRef, JournalSession } from '../project-erase/index.ts';
export type { BackupsView, StoreKeeper } from '../../shared/project-erase.ts';
// What an app's store rows and its acts on them are written with (its kit's `store`): types only.
export type {
  StoreContext, StoreFilter, StoreOp, StoreRecord, StoreResult, StoreScope, StoreSpaceSpec, StoreValue,
} from '../../shared/data-store.ts';
export type { Actor } from '../access.ts';
export type { Lang } from '../../shared/i18n/t.ts';
export type { PageWarning } from '../../shared/pages/types.ts';
// What an app's page templates are written with (its manifest's `templates`): types only.
export type { AppPageTemplate, TemplateTexts } from '../../shared/pages/template.ts';
export type { Checker as PageChecker, Obj as PageObj } from '../../shared/pages/check.ts';
export type { PageData, PageRecipe } from '../../shared/pages/types.ts';
// What an app's PDF is written from (its kit's `pdf`): types only.
export type { PdfBlock, PdfDocument, PdfResult, PdfRun, PdfShape, PdfText } from '../pdf/index.ts';
export { toolActivity } from './activity.ts';
export { APP_CONTRACT_OLDEST, APP_ID, PROJECTS_FOLDER, checkManifest } from './manifest.ts';
export { API_SEGMENTS, PAGE_SCREENS, reservedIds } from './reserved.ts';
export { APPS_FILE, AppRecord, type AppEntry } from './record.ts';
export { FORMER_BUILT_IN, seedFormerApps } from './seed.ts';
export { AppRegistry, AppUnknown, routesProblem, type InstalledApp, type RefusedApp } from './registry.ts';
export { appStore, makeKit, type KitDeps, type KitServices } from './kit.ts';
