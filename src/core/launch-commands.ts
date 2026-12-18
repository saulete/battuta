import type { CommandGroup, CommandOption, LibraryPieceKind } from '../shared/api.ts';
import { ASSISTANT_COMMANDS, type AssistantCommands } from '../engine/assistant-commands.ts';
import { DEFAULT_ASSISTANT } from '../shared/assistants.ts';
import { BLOCKING_PROBLEMS } from './library.ts';

/** A skill, command or agent as read for the list: on or off, a recipe or not, and what is wrong with it. */
export interface LaunchPiece { kind: LibraryPieceKind; name: string; description: string; enabled?: boolean; recipe?: boolean; /** A recipe's readable title (its `battuta-title`). */ title?: string; problems: string[] }

const GROUP_ORDER: Record<CommandGroup, number> = { recipe: 0, skill: 1, assistant: 2 };

/**
 * The «/» menu of both boxes (spec 6), the session's and the one that starts a session, from one place:
 * what Battuta already knows, so it is there with no process (before the session exists, or asleep after
 * a restart):
 *
 * - «Recetas» and «Skills»: what the session has from the Library, as `/battuta:<name>` (only with the
 *   Library module on and its package not blocked or broken: then the session would not have them), and,
 *   for an assistant that reads them (`readsClaudeFolders`), `~/.claude` and that project's `.claude`
 *   (skills and commands of both). Only those on, and that the engine would take; agents are not called
 *   with «/».
 * - «Órdenes del asistente»: the assistant's own commands, from its translator.
 *
 * What a live process reports (`live`) only completes the list: a name already there is not repeated; a
 * `battuta:` one is a skill; any other, the assistant's. Within each group, by name.
 */
export function launchCommands(
  read: { personal: LaunchPiece[]; project: LaunchPiece[]; library: LaunchPiece[] },
  libraryOn = true,
  assistant: AssistantCommands = ASSISTANT_COMMANDS[DEFAULT_ASSISTANT],
  live: readonly CommandOption[] = [],
): CommandOption[] {
  const out: CommandOption[] = [];
  const seen = new Set<string>();
  const add = (c: CommandOption & { group: CommandGroup }) => { if (!c.name || seen.has(c.name)) return; seen.add(c.name); out.push(c); };
  const take = (pieces: LaunchPiece[], prefix = '') => {
    for (const p of pieces) {
      // Off, an agent, or a name the engine would refuse.
      if (p.enabled === false || p.kind === 'agent' || p.problems.some((x) => BLOCKING_PROBLEMS.has(x))) continue;
      add({ name: `${prefix}${p.name}`, description: p.description, argumentHint: '', group: p.recipe ? 'recipe' : 'skill', ...(p.title?.trim() ? { title: p.title.trim() } : {}) });
    }
  };
  // ~/.claude first: with the same name, Claude Code takes the personal one over the project's.
  // The Library's go as `battuta:<name>`, so they never share a name with either.
  if (assistant.readsClaudeFolders) { take(read.personal); take(read.project); }
  if (libraryOn) take(read.library, 'battuta:');
  for (const b of assistant.builtins) add({ name: b.name, description: '', descriptionKey: b.descriptionKey, argumentHint: '', group: 'assistant' });
  for (const c of live) add({ name: c.name, description: c.description, argumentHint: c.argumentHint, group: c.name.startsWith('battuta:') ? 'skill' : 'assistant' });
  return out.sort((a, b) => GROUP_ORDER[a.group!] - GROUP_ORDER[b.group!] || a.name.localeCompare(b.name));
}
