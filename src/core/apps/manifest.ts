import { z } from 'zod';
import { CONTRACT_VERSION } from '../extension.ts';
import type { AppManifest } from './types.ts';

/**
 * An app's manifest, checked without running any of its code. Pure: the folder's real paths are
 * checked where it is read (system/app-folders.ts).
 */

/** The first contract that has apps. */
export const APP_CONTRACT_OLDEST = 8;

/** An app's id: its data folder, its routes, its screen, its module and its store prefix. */
export const APP_ID = /^[a-z][a-z0-9-]{2,31}$/;
/** The folder of its projects inside the projects folder: a fixed name, never translated. */
export const PROJECTS_FOLDER = /^[A-Z][A-Za-z0-9-]{2,31}$/;
/** An entry inside its folder: relative, forward slashes, no `..`, no hidden part. */
const ENTRY = z.string().min(1).max(200).regex(/^(?!\/)(?!.*(?:^|\/)\.)[A-Za-z0-9._/-]+$/);
const Text = (max: number) => z.string().trim().min(1).max(max);

const Schema = z.object({
  id: z.string(),
  contract: z.number().int(),
  names: z.object({ es: Text(200), en: Text(200) }).strict(),
  descriptions: z.object({ es: Text(400), en: Text(400) }).strict(),
  icon: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  module: z.object({
    requires: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,40}$/)).max(10).default([]),
    profiles: z.object({ development: z.boolean(), office: z.boolean() }).strict(),
  }).strict(),
  server: ENTRY.optional(),
  page: ENTRY.optional(),
  messages: ENTRY.optional(),
  templates: ENTRY.optional(),
  views: ENTRY.optional(),
  projectsFolder: z.string().optional(),
}).strict();

/** What is wrong with a manifest, in one line, or the manifest. `reserved`: the names no app takes. */
export function checkManifest(raw: unknown, reserved: ReadonlySet<string>): AppManifest | string {
  const r = Schema.safeParse(raw);
  if (!r.success) return `its manifest is not valid (${r.error.issues.map((i) => i.path.join('.') || i.message).join(', ')})`;
  const m = r.data;
  if (!APP_ID.test(m.id)) return `its id «${m.id}» is not lower-case letters, digits and dashes, 3 to 32, starting with a letter`;
  if (reserved.has(m.id)) return `its id «${m.id}» is one of Battuta's own names`;
  if (m.contract > CONTRACT_VERSION) return `it was made for contract ${m.contract}; this Battuta speaks contract ${CONTRACT_VERSION}: update Battuta`;
  if (m.contract < APP_CONTRACT_OLDEST) return `it says contract ${m.contract}, before apps existed (${APP_CONTRACT_OLDEST})`;
  if (m.projectsFolder !== undefined && !PROJECTS_FOLDER.test(m.projectsFolder)) return `its projects folder «${m.projectsFolder}» is not a capital letter and then letters, digits or dashes, 3 to 32`;
  if (m.module.requires.includes(m.id)) return 'its module needs itself';
  // A template is drawn by its view: one without the other is half a template.
  if (!m.templates !== !m.views) return 'it names its page templates or their views, not both';
  return {
    id: m.id, contract: m.contract, names: m.names, descriptions: m.descriptions, icon: m.icon,
    module: { requires: m.module.requires, profiles: m.module.profiles },
    ...(m.server ? { server: m.server } : {}), ...(m.page ? { page: m.page } : {}), ...(m.messages ? { messages: m.messages } : {}),
    ...(m.templates && m.views ? { templates: m.templates, views: m.views } : {}),
    ...(m.projectsFolder ? { projectsFolder: m.projectsFolder } : {}),
  };
}
