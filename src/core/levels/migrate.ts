import { ASSISTANTS, CAPABILITIES, can, type AssistantId, type CapabilityTable } from '../../shared/assistants.ts';
import type { Effort } from '../../shared/events.ts';

/** The old default, and the per-assistant map that replaces it (spec 6, phase 1). */
export interface DefaultsToMigrate {
  model?: string;
  effort?: Effort;
  ultracode?: boolean;
  byAssistant?: Partial<Record<AssistantId, DefaultsEntry>>;
}

export interface DefaultsEntry {
  model?: string | null;
  effort?: Effort | null;
  ultracode: boolean;
}

/**
 * The old single default becomes the default of each assistant that serves that model. `null` when
 * there is nothing to copy: no model, or a map already there (even an empty one). Ultracode is kept
 * only for an assistant whose capability table says it has it. The old fields stay as the fallback.
 */
export function migrateDefaults(defaults: DefaultsToMigrate, serves: (ref: string, assistant: AssistantId) => boolean, capabilities: CapabilityTable = CAPABILITIES): Partial<Record<AssistantId, DefaultsEntry>> | null {
  if (defaults.byAssistant !== undefined || !defaults.model) return null;
  const out: Partial<Record<AssistantId, DefaultsEntry>> = {};
  for (const assistant of ASSISTANTS) {
    if (!serves(defaults.model, assistant)) continue;
    out[assistant] = {
      model: defaults.model,
      ...(defaults.effort ? { effort: defaults.effort } : {}),
      ultracode: can(assistant, 'ultracode', capabilities) && defaults.ultracode === true,
    };
  }
  return Object.keys(out).length ? out : null;
}

/** The same at start: copy the old default once and save it; a failed write is said and does not stop Battuta. */
export async function migrateDefaultsAtStart(settings: { defaults: DefaultsToMigrate }, serves: (ref: string, assistant: AssistantId) => boolean, save: () => Promise<void>): Promise<void> {
  const migrated = migrateDefaults(settings.defaults, serves);
  if (!migrated) return;
  settings.defaults.byAssistant = migrated;
  await save().catch((e: unknown) => console.error('settings.json: the per-assistant defaults were not saved:', e));
}
