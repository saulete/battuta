import { z } from 'zod';
import type { BattutaTool } from '../../engine/engine.ts';
import { ASSISTANTS } from '../../shared/assistants.ts';
import type { ModelCandidate, ModelQuery } from './choice.ts';

const Args = z.object({
  name: z.string().min(1).max(160),
  assistant: z.enum(ASSISTANTS).optional(),
});

const SOURCE: Record<ModelCandidate['source'], string> = { favorite: 'favorite', default: 'default', level: 'level', catalog: 'cached catalog' };

/**
 * find_model (spec 6, phase 1): the same lookup a proposed session uses for a loose model name,
 * for any assistant. It only reads: the card or the person still chooses.
 */
export function findModelTool(query: (name: string, assistant: ModelCandidate['assistants'][number] | undefined) => ModelQuery): BattutaTool {
  return {
    name: 'find_model',
    description: 'Finds the models a loose name may mean, for any assistant, and where each one comes from (a favourite, a default, a level, or the cached catalog of the active providers). It only reads: it chooses nothing. `name`: the text to look for (`deepseek`, `opus`, `glm`). `assistant`: limit it to one assistant; without it, every candidate is listed with the assistants that serve it.',
    shape: Args.shape,
    run: async (args) => {
      const a = Args.safeParse(args);
      if (!a.success) return { text: '`name` is the text to look for; `assistant` is "claude-code" or "opencode" and may be left out.', isError: true };
      const q = query(a.data.name, a.data.assistant);
      if (q.reason === 'assistant-model') return { text: `No model matching «${a.data.name}» is served by ${a.data.assistant}. It is not changed for another assistant.`, isError: true };
      if (!q.candidates.length) return `No model matches «${a.data.name}» in the favourites, the defaults or the cached catalog.`;
      const rows = q.candidates.map((c) => `- ${c.ref} (${SOURCE[c.source]}; ${c.assistants.join(', ') || 'no assistant'})`);
      return `Models matching «${a.data.name}»:\n${rows.join('\n')}\n${q.chosen ? `The one to use without asking: ${q.chosen.ref}.` : 'None is chosen: the person chooses one on the card.'}`;
    },
  };
}
