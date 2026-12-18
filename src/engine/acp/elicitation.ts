/**
 * An ACP agent's question to the person: OpenCode's `question` tool reaches the client as a form,
 * `elicitation/create` in mode `form`, with a JSON Schema object (one property per question). Battuta
 * shows it as the same card as Claude Code's questions: each field a question with its options (`oneOf`
 * or `enum`), several at once for an array, none for a free text or a number, «Sí»/«No» for a boolean;
 * the card's free answer goes to the field's `<key>_custom` when the form has one. The answer goes back
 * by field, with the options' values, never their labels. A form with a field Battuta cannot show gives
 * no card: the caller says so in the chat and tells the agent it could not be shown.
 */

type Kind = 'one' | 'many' | 'text' | 'number' | 'integer' | 'bool';
interface Option { value: string; label: string; description?: string }
interface Field { key: string; question: string; header?: string; kind: Kind; options: Option[]; custom: string | null }
export interface Form { input: { questions: { question: string; header?: string; multiSelect: boolean; options: { label: string; description?: string }[] }[] }; fields: Field[] }
/** The card's answer: each question's chosen options and its free answer (sessions.ts). */
export interface FormReply { answers: Record<string, string>; picked?: Record<string, string[]>; other?: Record<string, string> }

/** OpenCode's name for a field's own free answer: `<key>_custom` (a form field, not an ACP extension). */
const CUSTOM = 'custom';
const customKey = (key: string) => `${key}_${CUSTOM}`;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** The options of a field: `oneOf`/`anyOf` items with `const` and `title`, or a plain `enum`. */
function optionsOf(s: Record<string, unknown>): Option[] | null {
  const list = s.oneOf ?? s.anyOf;
  if (list !== undefined) {
    if (!Array.isArray(list)) return null;
    const out: Option[] = [];
    for (const o of list as Record<string, unknown>[]) {
      if (!o || typeof o !== 'object' || typeof o.const !== 'string') return null;
      out.push({ value: o.const, label: str(o.title) ?? o.const, ...(str(o.description) ? { description: o.description as string } : {}) });
    }
    return out;
  }
  if (s.enum !== undefined) return Array.isArray(s.enum) && s.enum.every((x) => typeof x === 'string') ? (s.enum as string[]).map((v) => ({ value: v, label: v })) : null;
  return [];
}

export function formQuestions(p: { message?: unknown; requestedSchema?: unknown }, words: { yes: string; no: string }): Form | null {
  const schema = p.requestedSchema as { type?: unknown; properties?: unknown } | null | undefined;
  if (!schema || typeof schema !== 'object' || !schema.properties || typeof schema.properties !== 'object') return null;
  const props = schema.properties as Record<string, Record<string, unknown>>;
  const keys = Object.keys(props);
  // A field's own free answer: `<key>_custom` next to `<key>`.
  const customOf = new Set(keys.filter((k) => k.endsWith(customKey('')) && props[k.slice(0, -customKey('').length)]));
  const fields: Field[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (customOf.has(key)) continue;
    const s = props[key];
    if (!s || typeof s !== 'object') return null;
    let kind: Kind;
    let options: Option[] = [];
    if (s.type === 'string') {
      const o = optionsOf(s);
      if (!o) return null;
      options = o;
      kind = o.length ? 'one' : 'text';
    } else if (s.type === 'array') {
      const o = s.items && typeof s.items === 'object' ? optionsOf(s.items as Record<string, unknown>) : null;
      if (!o || !o.length) return null;
      options = o;
      kind = 'many';
    } else if (s.type === 'number' || s.type === 'integer') kind = s.type;
    else if (s.type === 'boolean') { kind = 'bool'; options = [{ value: 'true', label: words.yes }, { value: 'false', label: words.no }]; }
    else return null;
    // The question as the card shows it: OpenCode puts the whole question in `description` and its short
    // label in `title` (the card's header, as Claude Code's); with only one, that one; else the form's
    // message (one field), else its name. Never the same text twice (the answer comes back by question).
    const title = str(s.title);
    const description = str(s.description);
    let question = description ?? title ?? (keys.length - customOf.size === 1 ? str(p.message) : undefined) ?? key;
    if (seen.has(question)) question = `${question} (${key})`;
    seen.add(question);
    const header = description && title && title !== description ? title : undefined;
    fields.push({ key, question, ...(header ? { header } : {}), kind, options, custom: customOf.has(customKey(key)) ? customKey(key) : null });
  }
  if (!fields.length) return null;
  return {
    fields,
    input: { questions: fields.map((f) => ({ question: f.question, ...(f.header ? { header: f.header } : {}), multiSelect: f.kind === 'many', options: f.options.map((o) => ({ label: o.label, ...(o.description ? { description: o.description } : {}) })) })) },
  };
}

/**
 * A number as a person writes it: «3», «3,5», «3.5», «1.234,5», «1,234.5», «1.234.567». A single group
 * of three digits («1.000», «1,000») is thousands only in a whole-number field; elsewhere it is the
 * decimal part («3.142»). Only digits and separators: «0x10» or «1e3» are not read.
 */
function numberOf(text: string, integer: boolean): number {
  const t = text.replace(/\s/g, '');
  if (!/^-?\d[\d.,]*$/.test(t) || /[.,]$/.test(t)) return NaN;
  const groups = /^-?\d{1,3}([.,])\d{3}(?:\1\d{3})+$/.test(t);
  const oneGroup = /^-?[1-9]\d{0,2}[.,]\d{3}$/.test(t);
  if (groups || (oneGroup && integer)) return Number(t.replace(/[.,]/g, ''));
  const lastDot = t.lastIndexOf('.');
  const lastComma = t.lastIndexOf(',');
  // The last separator is the decimal one; the others group thousands.
  const dec = lastComma > lastDot ? ',' : '.';
  const grp = dec === ',' ? '.' : ',';
  return Number(t.split(grp).join('').replace(dec, '.'));
}

/**
 * The card's answer as the form's content: values by field. `lost`: something the person answered had
 * no place in the form (a free answer where the field takes none, a number that is not one): the caller
 * says so in the chat.
 */
export function formAnswer(form: Form, a: FormReply): Record<string, unknown> & { [LOST]?: true } {
  const content: Record<string, unknown> = {};
  let lost = false;
  for (const f of form.fields) {
    const picked = a.picked?.[f.question] ?? (a.picked ? [] : a.answers[f.question] ? [a.answers[f.question]!] : []);
    const other = a.other?.[f.question]?.trim() ?? '';
    const valueOf = (label: string) => f.options.find((o) => o.label === label)?.value;
    if (f.kind === 'one') {
      const label = picked.find((x) => valueOf(x) !== undefined);
      if (label !== undefined) content[f.key] = valueOf(label);
      // OpenCode takes the free answer instead of the option when both come: both go in it, as the card says.
      if (other && f.custom) content[f.custom] = label !== undefined ? `${label}, ${other}` : other;
      else if (other) lost = true;
    } else if (f.kind === 'many') {
      const vs = picked.map(valueOf).filter((x): x is string => x !== undefined);
      if (vs.length) content[f.key] = vs;
      if (other && f.custom) content[f.custom] = other;
      else if (other) lost = true;
    } else if (f.kind === 'bool') {
      const v = picked.map(valueOf).find((x) => x !== undefined);
      if (v !== undefined) content[f.key] = v === 'true';
      if (other) lost = true;
    } else {
      const text = other || picked[0] || '';
      if (!text) continue;
      if (f.kind === 'text') content[f.key] = text;
      else {
        const n = numberOf(text, f.kind === 'integer');
        if (Number.isFinite(n) && (f.kind === 'number' || Number.isInteger(n))) content[f.key] = n;
        else lost = true;
      }
    }
  }
  // Not enumerable: it never goes with the content.
  if (lost) Object.defineProperty(content, LOST, { value: true, enumerable: false });
  return content;
}

/** Marks an answer of which something had no place in the form (never sent to the agent). */
export const LOST = Symbol('lost');
