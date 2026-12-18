import { externalContent } from '../../shared/external.ts';
import type { Lang, T } from '../../shared/i18n/t.ts';
import type { FlowError } from './definition.ts';
import type { TrialFailure, TrialReport } from './examples.ts';

/**
 * What try_flow answers the session (flows/try-flow.ts): its first line in the person's words
 * («60 de 60 · 36 pedirían tu decisión · 0,10 $»), for the session to say as it is, and then, in
 * English for the session, what failed and why. What a script printed or an AI step answered is
 * marked as content from outside: a document can carry instructions, and they reach the session
 * only as data.
 */

export type Refusal = 'forbidden' | 'repo-untrusted' | 'automated' | 'access' | 'busy' | 'plan' | 'denied' | 'changed' | 'stopped' | 'no-python' | 'no-libraries' | 'index-brake';

const REFUSED: Record<Refusal, string> = {
  forbidden: 'Not tried: this folder is in a place Battuta never runs anything (credentials, Claude\'s or Battuta\'s own folders).',
  'repo-untrusted': 'Not tried: the user has not trusted this project\'s git repository in Battuta, and a project brought from elsewhere does not run its code from a sentence in the chat. The user trusts it in Battuta (the notice of the project\'s repository, in Te toca or the Git panel); then try again.',
  automated: 'Not tried: a routine\'s run or a draft\'s trial never tries a flow. Tell the user in its report instead.',
  access: 'Not tried: the user turned try_flow off in Battuta\'s permissions.',
  busy: 'Not tried: a trial of a flow is already running in this session. Wait for its answer.',
  plan: 'Not tried: this session is in plan mode and the flow needs the user\'s yes first (this computer cannot enclose its code steps, or it goes out to the internet or to a connector). Say in the plan that you will try the flow with try_flow.',
  denied: 'Not tried: the user said no to running the flow\'s code steps on this computer.',
  changed: 'Not tried: the flow or its examples changed while the user\'s card was open, so what they allowed is not what would run. Call try_flow again for a new card.',
  stopped: 'Stopped before it ran: nothing was tried.',
  'no-python': 'Not tried: Battuta\'s Python is not available on this computer, so the flow\'s code steps cannot run. The user sees why in Battuta\'s Estado.',
  'no-libraries': 'Not tried: the flow\'s Python libraries could not be installed, so nothing ran. If a dependency is missing, add it to «librerias» in flujo.json with its exact version and the sha256 of its wheel; without network, try again when there is.',
  'index-brake': 'Not tried: the flow installs libraries from another index than PyPI, and on the routine\'s card the brake «Allow libraries from other indexes» is still on. Only the user turns it off, on the card; then «Probar» there again.',
};

export function refusal(code: Refusal, detail?: string): { text: string; isError: true } {
  return { text: detail ? `${REFUSED[code]} (${detail.slice(0, 200)})` : REFUSED[code], isError: true };
}

/**
 * What the format refused, one line each (where, why and the rule), for the session to fix; the
 * same for try_flow and propose_routine. The last line points to the format, in flow_guide.
 */
export function flowErrorsText(name: string, errors: FlowError[], what: 'Not tried' | 'Not proposed' = 'Not tried'): string {
  const lines = errors.slice(0, 20).map((e) => `- ${e.at || 'flujo.json'}: ${e.message} (${e.rule})`);
  const more = errors.length > 20 ? [`- and ${errors.length - 20} more`] : [];
  const next = what === 'Not tried' ? 'Fix it and try again' : 'Fix it, try it with try_flow and propose again';
  return [`${what}: the flow «${name}» is not valid. ${next}:`, ...lines, ...more, 'The format, rule by rule: Battuta\'s tool flow_guide.'].join('\n');
}

/** Dollars as Battuta counts them, in the person's language; never converted. */
export function costText(t: T, lang: Lang, cost: TrialReport['cost']): string {
  if (cost.unknown && cost.usd === 0) return t('flows.try.costUnknown');
  const usd = new Intl.NumberFormat(lang === 'es' ? 'es-ES' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: cost.usd < 0.01 && cost.usd > 0 ? 4 : 2 }).format(cost.usd);
  return t(cost.unknown ? 'flows.try.costAtLeast' : 'flows.try.cost', { usd });
}

const value = (v: unknown): string => (v === undefined ? 'nothing' : JSON.stringify(v));

/**
 * What to do about a step that failed for the model or the provider, not for the flow: the session
 * should not rewrite a flow that is right because a model slipped once.
 */
const AI_HINTS: [RegExp, string][] = [
  [/^bad-answer\b/, 'the model answered twice without the form the step asks: a slip of the model, not of the flow. Try again; if it comes back, make the instructions or the schema simpler, or give the step a `modelo` that keeps to JSON'],
  [/^(provider|timeout)\b/, 'the model\'s service failed, not the flow: try again'],
  [/^too-long\b/, 'the document is longer than a step reads: it is never cut, and in a run it goes to the user as failed'],
];

function failureLine(f: TrialFailure): string {
  if ('diferencias' in f) return `- ${f.caso}: ${f.diferencias.map((m) => `${m.campo} should be ${value(m.esperado)}, the flow gave ${value(m.obtenido)}`).join('; ')}`;
  if ('paso' in f) {
    const hint = AI_HINTS.find(([re]) => re.test(f.error))?.[1];
    return `- ${f.caso}: step «${f.paso}» failed: ${f.error}${hint ? ` (${hint})` : ''}`;
  }
  if ('repetidoDe' in f) return `- ${f.caso}: same bytes as ${f.repetidoDe || 'another example'}, so it was not tried as a case of its own`;
  if ('falta' in f) return `- ${f.caso}: esperado.json has its answer, and the split made no case with that name`;
  if ('sinRespuesta' in f) return `- ${f.caso}: the split made this case, and esperado.json has no answer for it`;
  if ('reparto' in f) return `- the split failed, so no case ran: ${f.reparto}`;
  return `- ${f.caso}: not tried (${f.aplazado})`;
}

const STOPPED: Record<string, string> = {
  'call-cap': 'the cap of tokens of one try_flow call was reached',
  budget: 'the day\'s cap of tokens of every flow was reached',
  limited: 'Claude\'s plan is limited right now',
  closed: 'Battuta was closing',
  stopped: 'the turn was stopped',
};

export function trialText(o: { t: T; lang: Lang; report: TrialReport; recorded: boolean; models: Record<string, string | null> }): string {
  const { t, lang, report: r } = o;
  const first = t('flows.try.summary', { passed: r.passed, total: r.total, approvals: r.approvals, cost: costText(t, lang, r.cost) });
  const out = [first];
  if (r.stopped) out.push(`It stopped before its last case: ${STOPPED[r.stopped.code] ?? r.stopped.code}; ${r.stopped.left} not tried.`);
  const shown = r.failures.slice(0, 40);
  const failed = r.runSteps.filter((s) => !s.ok);
  if (shown.length || failed.length) {
    const lines = [
      ...(shown.length ? [`Cases that did not come out as expected (${r.failures.length}):`, ...shown.map(failureLine)] : []),
      ...(r.failures.length > shown.length ? [`- and ${r.failures.length - shown.length} more`] : []),
      ...failed.map((s) => `Run step «${s.id}» failed: ${s.error ?? ''}`),
    ];
    out.push(externalContent('the flow\'s steps', lines.join('\n')));
  } else if (!r.stopped && r.passed === r.total) {
    out.push('Every example came out as expected.');
  }
  const models = Object.entries(o.models).map(([k, v]) => `${k}: ${v ?? 'none'}`).join(', ');
  if (models) out.push(`AI steps' models: ${models}.`);
  out.push(o.recorded
    ? `Recorded in Battuta with this version of the flow (${r.fingerprints.flow.slice(0, 12)}) and of its examples (${r.fingerprints.examples.slice(0, 12)}).`
    : 'Not recorded: Battuta\'s data store is not available, so a routine\'s card will say this version was not tried.');
  out.push('The expected answers come from the user: fix the flow, never an answer, to make a case pass.');
  return out.join('\n');
}
