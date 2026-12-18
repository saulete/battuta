import { appState } from './store.ts';
import { ASSISTANT_NAMES, savedAssistant, type PageCapability } from '../../src/shared/assistants.ts';

/** The assistants' capabilities as the state carries them; a test may hand its own table. */
export type PageCapabilityTable = Record<string, Partial<Record<PageCapability, boolean>>>;

/**
 * Whether the page offers `capability` for this session (spec 5): it asks the assistant's
 * table, sent once with the state, never the assistant's name. A session without an assistant
 * (an older server) is Claude Code's; a state without the table, from an older server too, keeps
 * offering what Claude Code had.
 */
export function can(s: { assistant?: string | undefined }, capability: PageCapability, table: PageCapabilityTable | undefined = appState.value?.assistants): boolean {
  const assistant = savedAssistant(s.assistant);
  if (!table) return assistant === 'claude-code';
  // A capability the server does not name yet (an older one): Claude Code keeps what it had.
  const v = table[assistant]?.[capability];
  return v === undefined ? assistant === 'claude-code' : v === true;
}

/** The session's assistant by name (Claude Code for a session without one); an unknown id as it is. */
export function assistantName(s: { assistant?: string | undefined }): string {
  const id = savedAssistant(s.assistant);
  return (ASSISTANT_NAMES as Record<string, string>)[id] ?? id;
}

/**
 * The session's assistant turned off here: Claude Code by its switch, OpenCode by its own.
 * What would start it (Remote Control, «Llevar a la terminal», «Convertir en…») is off, with why.
 */
export function assistantOff(s: { assistant?: string | undefined }): boolean {
  const st = appState.value;
  const id = savedAssistant(s.assistant);
  if (id === 'claude-code') return st?.claudeCode?.on === false;
  if (id === 'opencode') return !st?.opencode?.on;
  return false;
}
