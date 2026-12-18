import type { AskView, SessionSummary } from '../../shared/api.ts';
import { scrubClientText } from '../../shared/client-error.ts';
import type { AskAnswer } from '../sessions.ts';
import type { TeamAnswerView } from '../../shared/team.ts';

/** The short description of a request: the order or file, else the tool's title, cleaned and cut. */
export function askWhat(ask: AskView): string {
  const d = ask.toolCall?.detail;
  return scrubClientText(d?.command ?? d?.description ?? d?.query ?? d?.url ?? d?.pattern ?? ask.toolCall?.title ?? ask.toolName, 500);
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
