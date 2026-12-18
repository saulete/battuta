import { launchLabels, launchText, withoutRecipeBlock } from '../../src/shared/recipes.ts';
import { DEMO_ROLES, DEMO_TRIES } from '../../src/shared/demo-tries.ts';
import { makeT } from '../../src/shared/i18n/t.ts';

/**
 * The demo's minutes, as the first time's «Empezar» starts them, in the words a person would have
 * written («Haz el acta de la reunión a partir de notas-reunion.docx.») instead of the recipe's
 * command and its attachment list. Only that exact first message, in either language and with either
 * name of the notes: anything else comes back null and is shown as it is. As «Convertir en rutina»,
 * the session keeps the real message; only the chat shows it this way.
 */
const MINUTES = DEMO_TRIES.find((x) => x.id === 'minutes')!;

// With the lines on where the attachments are and on the language, and without them (a session
// started before each one).
const SHOWN = new Map<string, string>((['es', 'en'] as const).flatMap((lang) => {
  const tr = makeT(lang);
  const labels = launchLabels(tr);
  return [labels, { ...labels, language: '' }, { ...labels, where: '', language: '' }].flatMap((l) => DEMO_ROLES.meetingNotes.names.map((file): [string, string] => [
    launchText({ invocation: `/battuta:${MINUTES.recipe!.name}`, fields: [], values: {}, attachments: [{ path: file, folder: false }], labels: l }),
    tr('projects.demo.tries.minutes.asked', { file }),
  ]));
}));

/** The plain words for the demo's minutes, or null for any other message. */
export const demoMessage = (text: string): string | null => SHOWN.get(withoutRecipeBlock(text).trim()) ?? null;
