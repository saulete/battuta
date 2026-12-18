import type { BattutaTool } from '../../engine/engine.ts';
import type { HeldLimits } from '../../shared/session-limits.ts';
import { reachOf, type Reach } from './reach.ts';

/**
 * A session's limits now: its project's, null when its project holds it to none, or `unknown` when
 * they cannot be told (the store that keeps them is down). Unknown fails closed.
 */
export type HeldNow = HeldLimits | null | 'unknown';

/** A check of one call's arguments: why it would leave the project, or null when it stays. */
export type HeldCheck = (args: Record<string, unknown>, limits: HeldLimits) => Promise<string | null>;

export const HELD_TEXT = {
  unknown: 'Battuta cannot tell this project\'s limits right now (the data that keeps them is not available), so this tool waits until it can. Work with what this session already has, or tell the user.',
  refused: (tool: string) => `This session works in a project with limits on what leaves it, and ${tool} would take its text out (to a mail provider, another project or a source it does not allow): Battuta refuses it here. Tell the user if it is needed.`,
  unlisted: (tool: string) => `${tool} is not one Battuta knows how to hold to this project's limits, so it is refused here.`,
  outside: 'This session works in a project with limits: what it writes, sends or starts stays in its own project.',
} as const;

const refuse = (text: string) => ({ text, isError: true as const });

/**
 * Battuta's tools of one session, held to its project's limits on every call, whatever the assistant
 * (both reach them through the same tools). An `inside` tool goes as it is; a `held` one asks the
 * limits first: with none it runs, unknown refuses, and its `checks` say whether the call stays in the
 * project (the tool keeps the rest itself, with what its wiring gives it). `refused`, and any tool this
 * table does not list, are refused while the session is held.
 */
export function holdTools(tools: readonly BattutaTool[], o: { limits: () => Promise<HeldNow>; checks?: Readonly<Record<string, HeldCheck>>; reach?: (name: string) => Reach | undefined }): BattutaTool[] {
  return tools.map((tool) => {
    // An app's tool says its own reach (core/apps); never one of the core's names.
    const reach = reachOf(tool.name) ?? o.reach?.(tool.name);
    if (reach === 'inside') return tool;
    return {
      ...tool,
      run: async (args, signal, meta) => {
        const limits = await o.limits();
        if (limits === null) return tool.run(args, signal, meta);
        if (limits === 'unknown') return refuse(HELD_TEXT.unknown);
        if (reach === undefined) return refuse(HELD_TEXT.unlisted(tool.name));
        if (reach === 'refused') return refuse(HELD_TEXT.refused(tool.name));
        const why = await o.checks?.[tool.name]?.(args, limits);
        if (why) return refuse(why);
        return tool.run(args, signal, meta);
      },
    };
  });
}
