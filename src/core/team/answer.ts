import type { AskView, SessionSummary } from '../../shared/api.ts';
import { scrubClientText } from '../../shared/client-error.ts';
import type { AskAnswer } from '../sessions.ts';
import type { TeamAnswerView } from '../../shared/team.ts';
import { markHidden } from '../../shared/hidden-text.ts';
import { askFields, assistantSays, battutaWords, written } from '../../shared/ask-fields.ts';
import type { ToolCallView } from '../../shared/events.ts';
import { redactSecrets } from '../../shared/startup.ts';
import { viewOf } from '../../shared/tool-view.ts';

/** The short description the record keeps: the order or file, else the tool's title, cleaned and cut («…» at its end). */
export function askWhat(ask: AskView): string {
  const d = ask.toolCall?.detail;
  return scrubClientText(d?.command ?? d?.description ?? d?.query ?? d?.url ?? d?.pattern ?? ask.toolCall?.title ?? ask.toolName, 500);
}

/** The most of one request a coordinator reads: what a message between sessions may carry. */
const READ_MAX = 20_000;
/** Up to here, an order's other field is an option, and goes before the order. */
const OPTION_MAX = 200;
const ASK_PERSON = 'open it or ask the person before allowing it';

/**
 * What a coordinator reads of a request before it answers: a terminal's whole command, or the tool and
 * every field of any other permission. Nothing is missing in silence: a cut, a key or an address
 * covered and a command the assistant does not give are said; characters that do not show are marked,
 * and what the assistant says of the call goes as its words, never as the order.
 */
export function askToRead(ask: AskView): string {
  const v = viewOf({ name: ask.toolName, toolCall: ask.toolCall });
  if (v.kind === 'execute' && v.detail?.command) {
    const command = v.detail.command;
    // What else it asks for (to run outside the sandbox…): short, first, so a cut never leaves it out; long, after the order.
    const more = askFields(ask).map(([k, x]) => ({ k, text: written(x) })).filter((g) => g.text !== command);
    const line = (g: { k: string; text: string }) => `${g.k}: ${g.text.replace(/\n/g, '\n  ')}`;
    const short = more.filter((g) => g.text.length <= OPTION_MAX);
    return readable([...short.map(line), command, ...more.filter((g) => !short.includes(g)).map(line)].join('\n'));
  }
  const fields = ask.ask === 'permission' ? fieldsOf(ask, v) : [];
  const unsaid = v.kind === 'execute' && !fields.length && !battutaWords(ask);
  // A command's title may be the assistant's own sentence (an ACP agent writes it).
  const says = assistantSays(ask) ?? (unsaid && v.title !== ask.toolName ? v.title : null);
  return readable([
    `${battutaWords(ask) ?? (v.kind === 'execute' ? ask.toolName : v.title)}${unsaid ? ` (the request does not say its command; ${ASK_PERSON})` : ''}`,
    ...fields,
    ...(says ? [`The assistant says: «${says}»`] : []),
  ].join('\n'));
}

/**
 * Each field in its line: first the file or the address, then from the shortest to the longest, so a
 * long content never leaves the others out of the cut. What only the neutral view carries goes too.
 */
function fieldsOf(ask: AskView, v: ToolCallView): string[] {
  const d = v.detail ?? {};
  const targets = [...(v.locations ?? []).map((l) => l.path), d.command, d.url, d.query, d.pattern].filter((x): x is string => !!x);
  const given = askFields(ask).map(([k, x]) => ({ k, text: written(x) }));
  const has = (x: string) => given.some((g) => g.text === x);
  const rank = (g: { text: string }) => (targets.includes(g.text) ? 0 : g.text.length);
  const changes = given.length ? [] : (v.content ?? []).map((c) => ({ k: `change in ${c.path}`, text: `${c.oldText ? `${c.oldText}\n→\n` : ''}${c.newText}` }));
  return [...targets.filter((x) => !has(x)).map((text) => ({ k: 'on', text })), ...given.sort((a, b) => rank(a) - rank(b)), ...changes]
    // The lines after a value's first one are indented: a content cannot pass for another field.
    .map((g) => `${g.k}: ${g.text.replace(/\n/g, '\n  ')}`);
}

function readable(text: string): string {
  // Cut before covering as well: what is past the cap is not read, and may be a whole file.
  const start = text.slice(0, READ_MAX + 1000);
  const clean = redactSecrets(start);
  const marked = markHidden(clean);
  const cut = start !== text || marked.length > READ_MAX;
  const notes = [
    ...(cut ? [`cut: ${text.length} characters in total; ${ASK_PERSON}`] : []),
    ...(clean !== start ? [`keys and email addresses are hidden here, as «…» and «[correo]»; if they matter, ${ASK_PERSON}`] : []),
  ];
  return `${marked.slice(0, READ_MAX)}${cut ? '…' : ''}${notes.length ? ` (${notes.join('. ')})` : ''}`;
}
import { TeamError, type TeamCreateDeps } from './create.ts';

export interface AnswerDeps extends TeamCreateDeps {
  answer: (childId: string, askId: string, a: AskAnswer) => Promise<{ ruleId?: string }>;
  attributeRule: (ruleId: string, by: { id: string; name: string }) => Promise<unknown>;
  record: (childId: string, answer: TeamAnswerView) => void;
  text: (key: TeamTextKey, vars?: Record<string, string>) => string;
}

export type TeamTextKey =
  | 'team.siteGone' | 'team.answeredChild' | 'team.answeredCoordinator'
  | 'team.option.allow' | 'team.option.always' | 'team.option.accept-edits' | 'team.option.deny'
  | 'team.option.build' | 'team.option.build-accept' | 'team.option.revise' | 'team.option.answered';

/** The daughter `to` names, among those this coordinator created. Archived ones only when asked. */
export function childOf(all: readonly SessionSummary[], parentId: string, to: string, o: { archived?: boolean } = {}): SessionSummary {
  const mine = all.filter((x) => x.parentId === parentId && (o.archived || x.status !== 'archived'));
  const byId = mine.find((x) => x.id === to);
  if (byId) return byId;
  const byName = mine.filter((x) => x.name === to);
  if (byName.length > 1) throw new TeamError('ambiguous');
  if (!byName[0]) throw new TeamError('not-child');
  return byName[0];
}

/** The pending asks of a daughter, for the tool to list them. */
export function asksOf(d: AnswerDeps, parentId: string, to: string): { child: SessionSummary; asks: AskView[] } {
  if (!d.enabled(parentId)) throw new TeamError('team-off');
  const child = childOf(d.sessions(), parentId, to);
  return { child, asks: child.asks };
}

/** Answers one ask of a daughter, records it and attributes «Permitir siempre» to the coordinator. */
export async function answerAsk(d: AnswerDeps, parentId: string, to: string, askId: string, answer: AskAnswer): Promise<TeamAnswerView> {
  if (!d.enabled(parentId)) throw new TeamError('team-off');
  const parent = d.session(parentId);
  if (!parent) throw new TeamError('not-found');
  if (parent.status !== 'open') throw new TeamError('closed');
  const child = childOf(d.sessions(), parentId, to);
  const ask = child.asks.find((x) => x.id === askId);
  if (!ask) throw new TeamError('no-ask');
  if (ask.ask !== answer.kind) throw new TeamError('bad-answer');
  const r = await d.answer(child.id, askId, answer);
  const by = { id: parent.id, name: parent.name };
  if (answer.kind === 'permission' && answer.decision === 'always' && r.ruleId) await d.attributeRule(r.ruleId, by).catch(() => {});
  const option = scrubClientText(optionText(answer), 500);
  const record: TeamAnswerView = {
    ask: askId, kind: ask.ask, what: askWhat(ask), option,
    by, bypass: parent.permissionMode === 'bypassPermissions', at: (d.now ?? Date.now)(),
  };
  d.record(child.id, record);
  const label = d.text(`team.option.${option}` as TeamTextKey);
  d.note(child.id, d.text('team.answeredChild', { name: parent.name, option: label }));
  d.note(parent.id, d.text('team.answeredCoordinator', { name: child.name, option: label }));
  return record;
}

/** The short option kept in the record: a decision, or the answers of a question. */
function optionText(a: AskAnswer): string {
  if (a.kind !== 'question') return a.decision;
  const parts = Object.entries(a.answers).map(([q, list]) => `${q}: ${[...list, ...(a.other?.[q] ? [a.other[q]!] : [])].join(', ')}`);
  const extra = Object.entries(a.other ?? {}).filter(([q]) => !a.answers[q]);
  for (const [q, text] of extra) parts.push(`${q}: ${text}`);
  return parts.join('; ').slice(0, 500) || 'answered';
}
