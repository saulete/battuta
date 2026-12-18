import { z } from 'zod';
import type { BattutaTool } from '../engine/engine.ts';
import type { ChatInput } from '../shared/chat.ts';
import { proposalMark } from '../shared/proposal-cards.ts';
import { SkillArgsSchema, RecipeArgsSchema, type Library, type ProposeError } from './library.ts';

/** What propose_skill answers when the skill does not follow the Agent Skills standard. */
const SKILL_ERRORS: Record<ProposeError, string> = {
  'invalid': 'The proposal is not valid: name, description and instructions are text.',
  'bad-name': '`name` must be lower-case letters, digits and single hyphens (no spaces, accents or underscores), 1 to 64 characters, not starting or ending with a hyphen.',
  'no-description': '`description` is empty: say what the skill does and when to use it.',
  'long-description': '`description` is over 1024 characters: make it shorter and move the detail to the instructions.',
  'empty-instructions': '`instructions` is empty: write the body of the skill in Markdown.',
  'too-long': '`instructions` is too long (over 100,000 characters): keep SKILL.md short and say what to read when.',
  'linked': 'That skill is a link among the skills the user keeps in Battuta: it is changed where it points, not through Battuta. Tell the user, or propose it under another name.',
  'too-many-fields': 'A recipe has at most 20 fields: keep only what it always needs; the rest goes in the free «indications» the user writes at launch.',
  'bad-field-id': 'Each field `id` starts with a letter and has only letters, digits, hyphens or underscores, up to 40 characters.',
  'duplicate-field': 'Two fields have the same `id`.',
  'bad-field-title': 'Each field needs a `title` (what the form shows), up to 120 characters.',
  'bad-field-description': 'A field `description` is over 500 characters.',
  'bad-options': 'A field\'s `options` (to pick from a list) need 1 to 50 different, non-empty values of up to 200 characters.',
  'long-title': '`title` is over 120 characters.',
  'kit-name': 'That name is a recipe included in Battuta. To change it, the user makes a copy first (Recetas › «Hacer mi copia») and then you propose the change to the copy; for a new recipe, choose another name.',
};

/**
 * Where a proposal goes first: the session's «Automatizar» draft. `null`: this session has no tab
 * (a child, a coordinator, one of a routine…), and the proposal waits for a yes as before. `ok` is
 * what the assistant is told; `refused`, a reason in its words; `error`, a check of the Library.
 */
export type PieceIntoDraft = (sessionId: string, kind: 'skill' | 'recipe', args: unknown) => Promise<{ ok: string } | { refused: string } | { error: ProposeError } | null>;

/** What every session is told about the Library: its skills arrive as battuta:<name>; changes go through the user. */
export const LIBRARY_NOTE = 'The skills the user keeps in Battuta (its Skills screen) reach this session as battuta:<name>. To create or change one of them, never write skill files yourself: read the current one with Battuta\'s tool read_skill and propose it with propose_skill (load them with ToolSearch "select:mcp__battuta__propose_skill,mcp__battuta__read_skill" if they are not loaded); the user saves it in Battuta.';

/**
 * Battuta's tools for the Library (like propose_routine, rule 6): a session proposes a skill and the
 * user saves it or not on its card; read_skill lets it see the current one before changing it.
 */
export function libraryTools(library: Library, sessionId: string, note: (sessionId: string, input: ChatInput) => void, intoDraft?: PieceIntoDraft): BattutaTool[] {
  return [
    {
      name: 'propose_skill',
      description: 'Proposes a skill for the skills the user keeps in Battuta (its Skills screen; the open Agent Skills format). The user sees it and decides whether to save it; nothing is written by this call. `name`: lower-case letters, digits and single hyphens, up to 64 (an existing name changes that skill; its other header fields are kept). `description`: what it does and when to use it, in one or two sentences (up to 1024 characters). `instructions`: the Markdown body of SKILL.md, without the header. `why`: one line, for a change. Saved skills reach every session as battuta:<name>.',
      shape: SkillArgsSchema.shape,
      run: async (args) => {
        const d = await intoDraft?.(sessionId, 'skill', args);
        if (d) return 'ok' in d ? d.ok : { text: 'refused' in d ? d.refused : SKILL_ERRORS[d.error], isError: true };
        const p = await library.propose(sessionId, args);
        if (typeof p === 'string') return { text: SKILL_ERRORS[p], isError: true };
        note(sessionId, { type: 'skill-proposal', id: p.id, skill: p.draft });
        return `The proposal is in front of the user, who saves it or not. Do not write the skill any other way; tell the user in one line that it is waiting for their yes in Battuta. ${proposalMark(p.id)}`;
      },
    },
    {
      name: 'read_skill',
      description: 'Reads one of the skills the user keeps in Battuta whole (its SKILL.md), to change it with propose_skill; without `name`, lists the skills there.',
      shape: { name: z.string().max(200).optional() },
      readOnly: true,
      run: (args) => library.forSession(typeof args.name === 'string' && args.name ? args.name : undefined),
    },
  ];
}

/**
 * What every session is told about recipes while Recetas is on: what they are, that
 * they are proposed with propose_recipe, and how their values arrive. `routines`: whether a routine
 * can launch one (Rutinas on too).
 */
export const recipesNote = (routines: boolean): string => [
  'Recipes are skills the user keeps in Battuta and launches from Battuta\'s Recetas with a short form: the session gets /battuta:<name> followed by the values (field: value lines, the attached files, and the indications for this time). When the user wants to turn something into a recipe (a job anyone can launch again the same way), write its instructions from what worked and propose it with Battuta\'s tool propose_recipe (load it with ToolSearch "select:mcp__battuta__propose_recipe" if it is not loaded); never write recipe files yourself.',
  ...(routines ? ['A routine can launch a recipe: propose_routine with `recipe` (its name and, if you know them, the values).'] : []),
].join(' ');

/**
 * propose_recipe (like propose_skill): a session proposes a recipe for the Library and the
 * user saves it or not on its card. Battuta writes its marks and the JSON Schema of its form.
 */
export function recipeTools(library: Library, sessionId: string, note: (sessionId: string, input: ChatInput) => void, intoDraft?: PieceIntoDraft): BattutaTool[] {
  return [{
    name: 'propose_recipe',
    description: [
      'Proposes a recipe for the skills the user keeps in Battuta: a skill (open Agent Skills format) the user launches from Battuta with a short form, and the same instructions each time. The user sees it and decides whether to save it; nothing is written by this call.',
      '`name`, `description`, `instructions` and `why` as in propose_skill (an existing name changes that skill or recipe: read it first with read_skill). `title`: how Recetas shows it, in the user\'s words ("Revisar un contrato").',
      '`fields`: only what the recipe ALWAYS needs (all are required), each `{ id, title, description?, options?, required? }`; keep `required: false` on the fields read_skill gives back with it; with `options` the user picks one from that list (each a text, or `{ value, label }`: a stable value shown with its label; when changing a recipe keep the values read_skill gives back, since routines keep them), without them it is free text. Anything optional goes in the free «indications» the user may write at launch, not in a field. `needsFiles: true` if it cannot work without at least one file or folder attached.',
      '`modelMayUse`: true only if Claude may also use it on its own when it fits (off by default: a recipe is launched by the user).',
      'At launch the session gets `/battuta:<name>` followed by "<field title>: <value>" lines, then the attached files (paths) and the indications: write the instructions so they use them.',
    ].join(' '),
    shape: RecipeArgsSchema.shape,
    run: async (args) => {
      const d = await intoDraft?.(sessionId, 'recipe', args);
      if (d) return 'ok' in d ? d.ok : { text: 'refused' in d ? d.refused : SKILL_ERRORS[d.error], isError: true };
      const p = await library.propose(sessionId, args, 'recipe');
      if (typeof p === 'string') return { text: SKILL_ERRORS[p], isError: true };
      note(sessionId, { type: 'skill-proposal', id: p.id, skill: p.draft });
      return `The recipe is in front of the user, who saves it or not. Do not write it any other way; tell the user in one line that it is waiting for their yes in Battuta. ${proposalMark(p.id)}`;
    },
  }];
}
