import { makeT } from '../../../../src/shared/i18n/t.ts';
import { shownUserText } from '../../../../src/shared/builder-text.ts';

/**
 * Battuta's own request behind «Convertir en rutina» or the old «Pedir un cambio» (a chat kept from
 * then): shown as a short origin row, not as the whole instruction to Claude.
 */
const CONVERT = (['es', 'en'] as const).map((lang) => makeT(lang)('routine.convertPrompt'));
/**
 * «Proponme qué automatizar» (spec 6, piece 2): the fixed text, in both languages, and its wording
 * before recipes and skills joined it (routines only), which a chat kept from then still shows as its
 * short row. Those two are only compared against, never shown.
 */
const PROPOSE = [
  ...(['es', 'en'] as const).map((lang) => makeT(lang)('routine.proposePrompt')),
  'Mira esta sesión y su proyecto. Propón como mucho tres rutinas que merezca la pena automatizar. Para cada una, una línea: qué haría y cuándo correría. Si hay tipos distintos, mézclalos solo si tiene sentido. Pregúntame cuál quiero con opciones (la tarjeta tiene «Otra respuesta»). Cuando elija, prepárala con propose_routine; no la crees de otra forma. Si no hay nada que merezca la pena, dilo en una frase y no propongas ninguna.',
  'Look at this session and its project. Propose at most three routines worth automating. For each, one line: what it would do and when it would run. If there are different types, mix them only if it makes sense. Ask me which one I want with options (the card has “Other response”). When I choose, prepare it with propose_routine; do not create it any other way. If there is nothing worth it, say so in one sentence and propose none.',
];
/** The old «Pedir un cambio» request (the route is gone): a chat kept from then still shows its short row. */
const CHANGE = ['Quiero cambiar esta rutina: ', 'I want to change this routine: '];
export function routineRequest(sent: string): { what: string; kind: 'convert' | 'propose' | 'change' } | null {
  // Sent with a draft open, or as a new session's first message, the server wraps it in data blocks:
  // what is compared is what the person would see.
  const text = shownUserText(sent);
  // Its older wording named a tool of Claude Code's: a chat kept from then reads the same.
  if (CONVERT.includes(text.trim().replace(' (AskUserQuestion)', ''))) return { what: '', kind: 'convert' };
  if (PROPOSE.includes(text.trim().replace(' (AskUserQuestion)', ''))) return { what: '', kind: 'propose' };
  for (const before of CHANGE) {
    if (!before || !text.startsWith(before) || !text.includes('propose_routine')) continue;
    return { what: text.slice(before.length).split('\n\n')[0]!.replace(/\.$/, ''), kind: 'change' };
  }
  return null;
}
