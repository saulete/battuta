import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { z } from 'zod';
import type { BattutaTool } from '../../engine/engine.ts';
import { readBytesUpTo } from '../../system/flow-files.ts';

/**
 * What a session is given to write a flow from scratch (Flujos, second part, A1), the same for every
 * assistant: a short note in every session's start (FLOWS_NOTE: when a flow pays off, and where the
 * guide is) and the guide itself on demand, from Battuta's tool flow_guide, so a session that never
 * writes a flow does not carry it. The guide is a text of Battuta's (`guide/guide.md`, for the
 * session, in English like Battuta's other notes) with four flows of different shapes, each read
 * from its folder under `guide/`: the same bytes as the flows Battuta's tests run (a test holds them
 * equal), so what the guide shows is a flow that works.
 */

export const FLOWS_NOTE = 'A flow is a routine with steps that Battuta runs case by case: code for the exact part, AI to read, write or classify, and, only when the job needs it, the user\'s yes in «Te toca»; steps can also search the web and call the user\'s connectors. Propose one when either holds: each run brings many cases (files, rows of a sheet, clients…), or part of the work must come out exactly the same every time (matching, adding up, grouping, deciding whether it fits), even with a single case. The user\'s yes is optional, never a condition. When neither holds, propose a plain "ai" routine (or a "script" one when no AI is needed). To design, read only part "design" of flow_guide (load it with ToolSearch "select:mcp__battuta__flow_guide" if it is not loaded); the whole guide to build it.';

const GUIDE_DIR = fileURLToPath(new URL('./guide/', import.meta.url));
const PARTS = { guide: 'guide.md', example: 'example.md', design: 'design.md' } as const;
export type GuidePart = keyof typeof PARTS;

/** A file of Battuta's guide, next to this code. */
async function guideFile(rel: string): Promise<string> {
  const bytes = await readBytesUpTo(join(GUIDE_DIR, ...rel.split('/')), 256 * 1024);
  if (!bytes) throw new Error(`the guide's ${rel} is missing`);
  return bytes.toString('utf8');
}

/** A part of the guide with each `{{file}}` filled with that file of `guide/`, as it is. */
export async function flowGuide(part: GuidePart): Promise<string> {
  const text = await guideFile(PARTS[part]);
  const names = [...new Set([...text.matchAll(/\{\{([a-z0-9._/-]+)\}\}/g)].map((m) => m[1]!))];
  const files = new Map(await Promise.all(names.map(async (n) => [n, (await guideFile(n)).trimEnd()] as const)));
  return text.replace(/\{\{([a-z0-9._/-]+)\}\}/g, (_, n: string) => files.get(n)!);
}

const Shape = { part: z.string().max(20).optional() };

const DESCRIPTION = [
  'The guide to write a flow (a routine with steps that Battuta runs case by case) from scratch: when a flow pays off and when a plain routine is better, what enters and how it is split into cases, the whole format of flujo.json (every kind of step, conditions, what the format refuses), how the Python scripts are written, the steps that go out (a connector\'s tool, an AI step that searches the web or reads pages, code with internet), what the flow may leave for the user, the examples, the path (write, try with try_flow, propose with propose_routine) and five flows of different shapes (work reports by client, reminders from the rows of a sheet, scans sorted into folders, invoices against orders, prospects found on the web and registered in Odoo).',
  'Read it before writing a flow. `part`: "design" (only the design: the kinds of step, `si`, `si_falla`, `modelo` and the yes\'s branches, a few lines to draw the steps before any code), "guide" (default, the whole guide) or "example" (the scripts the guide does not show, whole).',
].join(' ');

export function flowGuideTool(): BattutaTool {
  return {
    name: 'flow_guide',
    description: DESCRIPTION,
    shape: Shape,
    readOnly: true,
    run: async (raw) => {
      const part = (raw as { part?: unknown }).part ?? 'guide';
      if (typeof part !== 'string' || !Object.hasOwn(PARTS, part)) return { text: 'flow_guide: `part` is "design" (only the design), "guide" (the default) or "example".', isError: true };
      return flowGuide(part as GuidePart);
    },
  };
}
