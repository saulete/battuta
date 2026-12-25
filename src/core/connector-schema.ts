import { z } from 'zod';
import { CONNECTOR_PROBLEMS } from '../shared/connectors.ts';

/**
 * The shape of the connectors' own file (`connectors-v2.json`), and of the old one, which is read
 * once and never written. A definition says what the connector is and how it starts; never a value
 * of a key, which lives in the secret store.
 */

export const NAME = /^[a-z][a-z0-9-]{0,40}$/;

const ToolSchema = z.looseObject({
  name: z.string().min(1).max(200),
  description: z.string().max(4000).default(''),
  properties: z.array(z.string().max(200)).max(48).default([]),
  schema: z.string().max(4000).default(''),
  annotations: z.record(z.string(), z.unknown()).default({}),
  readOnly: z.boolean().default(false),
  contract: z.string().max(128).default(''),
});
export const EntrySchema = z.looseObject({
  name: z.string().regex(NAME),
  kind: z.enum(['local', 'remote']).default('local'),
  command: z.array(z.string().min(1).max(2000)).min(1).max(32).optional(),
  url: z.string().max(2000).optional(),
  source: z.enum(['added', 'catalog']).default('added'),
  catalog: z.string().max(80).optional(),
  version: z.string().max(80).optional(),
  /** The catalogue's non-secret answers, kept so an installed command can be built again. */
  values: z.record(z.string(), z.string().max(4096)).default({}),
  /** The closed tree's fingerprint, when a version is installed: it is part of the definition. */
  integrity: z.string().max(128).optional(),
  /** How it enters: nothing, a key in the secret store, or an OAuth account. */
  auth: z.enum(['none', 'oauth', 'key']).default('none'),
  /** The names of its catalogue key fields, kept so removing it can delete them even if the catalogue changed. */
  secretFields: z.array(z.string().max(80)).max(32).default([]),
  /** Imported environment variables, by name: their values are in the secret store. */
  env: z.array(z.string().max(100)).max(64).default([]),
  /** Imported headers, by name and literal prefix: their value is in the secret store. */
  headers: z.array(z.object({ name: z.string().max(200), prefix: z.string().max(100).optional() })).max(64).default([]),
  /** The full secret names of the imported environment and headers, for removal. */
  secretNames: z.array(z.string().max(120)).max(128).default([]),
  /** «Encerrada»: limited to its folder; the network is all or nothing (`enclosedNetwork`). */
  enclosed: z.boolean().default(false),
  enclosedNetwork: z.boolean().default(true),
  /** Every project, except `off`. False: only the ones in `projects` (the ones migrated from v1). */
  global: z.boolean().default(false),
  projects: z.array(z.string().max(4096)).max(500).default([]),
  off: z.array(z.string().max(4096)).max(500).default([]),
  mode: z.enum(['ask', 'all', 'choose']).default('ask'),
  tools: z.array(ToolSchema).max(200).default([]),
  /** The name the person gave it on screen. Not part of the definition. */
  label: z.string().max(80).optional().catch(undefined),
  /**
   * Its last problem's code, kept until it works again. Not part of the definition. The raw text
   * stays in memory only: it comes from outside, and this file goes into the backup.
   */
  problem: z.object({ code: z.enum(CONNECTOR_PROBLEMS), at: z.number() }).optional().catch(undefined),
  /** The person chose its way in by hand: a detection never changes it (a «nothing» stays nothing). */
  authChosen: z.boolean().optional().catch(undefined),
  /** The tools the person marked «Solo lectura» (connector-reads.ts). Unreadable: none, and they ask. */
  reads: z.array(z.object({ tool: z.string().max(200), print: z.string().max(128) })).max(1000).default([]).catch([]),
});
export const FileSchema = z.looseObject({ version: z.literal(2), connectors: z.array(EntrySchema).max(100).default([]) });
export type FileEntry = z.infer<typeof EntrySchema>;
export type File = z.infer<typeof FileSchema>;

/** The old file, read as it is and never written: only its definitions and projects matter. */
const LegacyTool = z.looseObject({
  name: z.string().min(1).max(200),
  description: z.string().max(4000).default(''),
  properties: z.array(z.string().max(200)).max(48).default([]),
  readOnly: z.boolean().default(false),
});
const LegacyEntry = z.looseObject({
  name: z.string().regex(NAME),
  command: z.array(z.string().min(1).max(2000)).min(1).max(32),
  projects: z.array(z.string().max(4096)).max(500).default([]),
  tools: z.array(LegacyTool).max(200).default([]),
});
export const LegacyFile = z.looseObject({ version: z.literal(1), connectors: z.array(LegacyEntry).max(100) });

export const empty = (): File => ({ version: 2, connectors: [] });

/** The old file's connectors as the new file's: what starts them, their tools and their projects. */
export function legacyConnectors(text: string): FileEntry[] {
  return LegacyFile.parse(JSON.parse(text)).connectors.map((e) => EntrySchema.parse({
    name: e.name, kind: 'local' as const, command: [...e.command], source: 'added' as const,
    values: {}, auth: 'none' as const, secretFields: [], env: [], headers: [], secretNames: [], enclosed: false, enclosedNetwork: true,
    global: false, projects: [...e.projects], off: [], mode: 'ask' as const,
    tools: e.tools.map((t) => ({
      name: t.name, description: t.description, properties: [...t.properties], schema: '', annotations: {}, readOnly: t.readOnly, contract: '',
    })),
  }));
}
