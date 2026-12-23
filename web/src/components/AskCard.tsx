import { useId, useState } from 'preact/hooks';
import { toolTitle } from '../tool-tag.ts';
import type { ComponentChildren } from 'preact';
import { t, inboxOrigin, openSession, appState, now } from '../store.ts';
import { Button, Field, Input, StatusBadge, TextArea, badgeTone } from '../design/primitives.tsx';
import { api, type AskAnswer } from '../api.ts';
import { showToast } from '../toast.ts';
import { relativeTo, ago } from '../format.ts';
import { askFields, assistantSays, battutaWords } from '../../../src/shared/ask-fields.ts';
import { askReading, isLong, onlyInView, type AskReading } from '../ask-shown.ts';
import { DesignIcon, type IconName } from '../design/Icon.tsx';
import type { AskView } from '../../../src/shared/api.ts';
import type { ChatItem } from '../../../src/shared/chat.ts';
import { markHidden } from '../../../src/shared/hidden-text.ts';
import { fileOf, isWebSearch, shortTitle, viewOf, writesNew } from '../../../src/shared/tool-view.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { lettersOn } from '../ui-prefs.ts';
import { sessionById } from '../sessions.ts';
import { argsRuleOf } from '../../../src/shared/command-rule.ts';
import { TechDetail } from './TechDetail.tsx';
import { SourcesApproval } from './AskSources.tsx';

export interface Question { question: string; header?: string; multiSelect?: boolean; options?: { label: string; description?: string }[] }

// A question and a plan still come in Claude Code's own shape (they get a neutral one later): read here only.
/** A waiting question's questions. */
export const questionsOf = (ask: Pick<AskView, 'input'>): Question[] => (Array.isArray(ask.input.questions) ? ask.input.questions : []) as Question[];
/** A waiting plan's text. */
export const planOf = (ask: Pick<AskView, 'input'>): string => String(ask.input.plan ?? '');

const MAIN_FIELD = ['command', 'file_path', 'notebook_path', 'url'] as const;
/** A field said in words instead of its raw key. */
const FIELD_WORD: Record<string, Key> = { content: 'ask.field.content' };

/** The tone of a card's icon box (the mockup's coloured squares). */
export type Tone = 'attn' | 'gray' | 'ok' | 'bad' | 'accent';

/**
 * One thing that waits, as the mockup draws it (spec 6): an icon box, the name with «proyecto ·
 * qué pide · hace N», the sentence, and below it whatever the card needs (code, options, actions).
 */
export function WaitCard(p: {
  icon: IconName; tone: Tone; title?: ComponentChildren; meta: ComponentChildren; phrase?: ComponentChildren;
  children?: ComponentChildren; resolved?: boolean; selected?: boolean; dataCard?: string; onClick?: () => void; class?: string;
  /** On the phone the head is a chip with the kind and the time, then the name and the project (mockup Movil). */
  phone?: { kind: string; when: string; project: string };
}) {
  return (
    <article class={`panel wait-card${p.resolved ? ' resolved' : ''}${p.selected ? ' selected' : ''}${p.class ? ` ${p.class}` : ''}`} data-card={p.dataCard} onClick={p.onClick}>
      <div class="wait-head">
        <span class={`wait-icon tone-${p.tone}`}><DesignIcon name={p.icon} /></span>
        <div class="wait-text">
          <div class="wait-title">
            {p.phone && <span class="phone-head"><StatusBadge tone={badgeTone(p.tone)}>{p.phone.kind}</StatusBadge><span class="meta">{p.phone.when}</span></span>}
            {p.title}<span class={`meta${p.phone ? ' desk-meta' : ''}`}>{p.meta}</span>
            {p.phone && <span class="meta phone-project">{p.phone.project}</span>}
          </div>
          {typeof p.phrase === 'string' && <span class="wait-phrase">{p.phrase}</span>}
          {typeof p.phrase !== 'string' && p.phrase && <div class="wait-phrase-rich">{p.phrase}</div>}
        </div>
      </div>
      {p.children}
    </article>
  );
}

/** The indented part of a card, under its sentence. */
export const WaitBody = ({ children, class: cls }: { children: ComponentChildren; class?: string }) => <div class={`wait-body${cls ? ` ${cls}` : ''}`}>{children}</div>;

export const askIcon = (kind: AskView['ask']): IconName => (kind === 'permission' ? 'lock' : kind === 'question' ? 'help' : 'list');

/**
 * What the call wants, in one sentence: its own description, or what it does with what. `fileName`:
 * a file outside the session's folder by its name only and marked as outside, where the card is not
 * beside it (Hoy, an IDE row). `own`: Battuta's own sentence, where the permission is answered: there
 * the assistant's description is said apart, as its words (`AskSaid`), never in the place of the order.
 */
export function askPhrase(ask: Pick<AskView, 'ask' | 'toolName' | 'input' | 'toolCall' | 'source' | 'sources'>, cwd: string, o: { fileName?: boolean; own?: boolean } = {}): string {
  const tr = t.value;
  if (ask.sources) {
    const read = ask.sources.flatMap((g) => g.sources);
    return read.length === 1 ? tr('ask.source.phrase', { label: read[0]!.label }) : tr('ask.sources.phrase', { n: read.length });
  }
  if (ask.source) return tr('ask.source.phrase', { label: ask.source.label });
  if (ask.ask === 'question') {
    const qs = questionsOf(ask);
    return qs.length === 1 ? qs[0]!.question : tr('ask.questionsN', { n: qs.length });
  }
  if (ask.ask === 'plan') return planParts(planOf(ask)).title || tr('ask.planPhrase');
  const v = viewOf({ name: ask.toolName, toolCall: ask.toolCall });
  // A subagent's call says whose it is (OpenCode's).
  const by = v.detail?.byAgent;
  const what = markHidden((o.own && battutaWords(ask)) || callPhrase(o.own ? { ...v, detail: { ...v.detail, description: undefined } } : v, cwd, ask.toolName, !!o.fileName));
  return by ? tr('ask.byAgent', { agent: by, what }) : what;
}

/** The file a permission's sentence already names («Quiere editar …»), so the card does not repeat it. */
export function namedFile(ask: Pick<AskView, 'ask' | 'toolName' | 'toolCall'>): string | null {
  if (ask.ask !== 'permission') return null;
  const v = viewOf({ name: ask.toolName, toolCall: ask.toolCall });
  return !v.detail?.description?.trim() && (v.kind === 'edit' || v.kind === 'read') ? fileOf(v) ?? null : null;
}

/** A file by its name only, without its folders. */
const baseName = (file: string): string => file.split(/[\\/]/).filter(Boolean).pop() ?? file;

/**
 * A change outside the session's folder: said before the answer, Historial cannot undo it.
 * The files the sentence already names are not listed again. Hoy says it under its sentence too,
 * with each file by its name (`fileName`): it never shows a path of the system.
 */
export function OutsideNote({ outside, named, fileName = false }: { outside: string[] | undefined; named: string | null; fileName?: boolean }) {
  const tr = t.value;
  if (!outside?.length) return null;
  const others = outside.filter((f) => f !== named).map((f) => (fileName ? baseName(f) : f));
  return <p class="meta ask-outside">{others.length ? tr('ask.outsideHistory', { files: others.join(', ') }) : tr('ask.outsideHistoryShort')}</p>;
}

function callPhrase(v: ReturnType<typeof viewOf>, cwd: string, name: string, fileName = false): string {
  const tr = t.value;
  const d = v.detail ?? {};
  if (d.description?.trim()) return d.description.trim();
  const file = fileOf(v);
  const rel = file ? relativeTo(cwd, file) : '';
  // Shortened to its name because it lies outside the folder: it says so, never passing for a file inside.
  const path = fileName && file && rel === file ? `${baseName(file)} (${tr('ask.outsideMark')})` : rel;
  switch (v.kind) {
    case 'execute': return tr('ask.wants.bash');
    case 'edit': return tr(writesNew(v) ? 'ask.wants.write' : 'ask.wants.edit', { path });
    case 'read': return tr('ask.wants.read', { path });
    case 'fetch': return isWebSearch(v) ? tr('ask.wants.search', { query: d.query ?? '' }) : tr('ask.wants.fetch', { url: d.url ?? '' });
    default: return tr('ask.wants.tool', { tool: toolTitle(name, v.title) });
  }
}

/** A plan's first heading (or first line) is its sentence; the rest, its steps. */
export function planParts(plan: string): { title: string; rest: string } {
  const lines = plan.replace(/\r/g, '').split('\n');
  const first = lines.findIndex((l) => l.trim());
  if (first < 0) return { title: '', rest: '' };
  const line = lines[first]!.trim();
  const heading = /^#{1,6}\s+(.*)$/.exec(line);
  if (heading) return { title: heading[1]!.trim(), rest: lines.slice(first + 1).join('\n').trim() };
  return { title: '', rest: plan.trim() };
}

/** Ordered steps of a plan, when it is just a list: shown like the mockup («1. Leer…»). */
function planSteps(rest: string): string[] | null {
  const lines = rest.split('\n').filter((l) => l.trim());
  if (!lines.length || !lines.every((l) => /^\s*(\d+[.)]|[-*])\s+/.test(l))) return null;
  return lines.map((l) => l.replace(/^\s*(\d+[.)]|[-*])\s+/, ''));
}

/** What the assistant says a call is for, as its words: they may not be what the order does. `short`: in one line. */
export function AskSaid({ ask, short }: { ask: Pick<AskView, 'toolName' | 'input' | 'toolCall'>; short?: boolean }) {
  const said = assistantSays(ask);
  return said ? <p class="wait-phrase">{t.value('ask.says', { what: markHidden(short ? shortTitle(said) : said) })}</p> : null;
}

/** What to know before allowing: an order that is long (its box may scroll), one with characters that do not show, or none said. */
export function AskWarnings({ reading }: { reading: AskReading }) {
  const tr = t.value;
  return (
    <>
      {reading.hidden && <p class="danger-line">{tr('ask.hidden')}</p>}
      {reading.noOrder && <p class="danger-line">{tr('ask.noOrder')}</p>}
      {reading.long && <p class="ask-long">{tr('ask.long', { n: reading.chars.toLocaleString(appState.value?.lang ?? 'es') })}</p>}
    </>
  );
}

/**
 * What the call wants to do, in full: nothing is approved blind. The main field big
 * (a command on dark in the chat, as a light chip in Te toca), then every other field; a disabled
 * sandbox in red. Characters that do not show are marked where they are.
 */
export function AskInput({ ask, cwd, light, named }: { ask: Pick<AskView, 'toolName' | 'input' | 'toolCall'>; cwd: string; light?: boolean; named?: string | null }) {
  const i = ask.input;
  const main = MAIN_FIELD.find((k) => typeof i[k] === 'string');
  const fileMain = main === 'file_path' || main === 'notebook_path';
  // The path the sentence already says is not said twice.
  const pathSaid = !!named && fileMain && i[main] === named;
  const rest = askFields(ask).filter(([k]) => k !== main);
  const viewOnly = onlyInView(ask);
  // A box that scrolls is reached with the keyboard.
  const chip = (text: string) => <code class="code-chip" tabIndex={isLong(text) ? 0 : undefined}>{markHidden(text)}</code>;
  const order = (text: string) => (light ? chip(text)
    : <pre class="code mono" role="group" aria-label={t.value('ask.order')} tabIndex={0}>{markHidden(text)}</pre>);
  return (
    <div class="ask-input">
      {i.dangerouslyDisableSandbox === true && <p class="danger-line">{t.value('ask.noSandbox')}</p>}
      {main === 'command' && order(String(i.command))}
      {fileMain && !pathSaid && chip(relativeTo(cwd, String(i[main])))}
      {main === 'url' && chip(String(i.url))}
      {viewOnly && viewOnly !== named && order(viewOnly)}
      {rest.length > 0 && (
        <dl class="ask-fields">
          {rest.map(([k, v]) => (
            <div key={k}>
              {FIELD_WORD[k] ? <dt class="meta">{t.value(FIELD_WORD[k])}</dt> : <dt class="meta mono">{markHidden(k)}</dt>}
              <dd>{typeof v === 'string' && !v.includes('\n') && v.length < 80 ? <code class="code-chip">{markHidden(v)}</code> : <pre class="code mono small" tabIndex={0}>{markHidden(typeof v === 'string' ? v : JSON.stringify(v, null, 2))}</pre>}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** «Permitir siempre» with what it will let through written under it: never only in a tooltip. */
export function RuleButton({ rule, tip, ariaLabel, link, onClick, children }: { rule: string; tip: string; ariaLabel?: string; link?: boolean; onClick: () => void; children: ComponentChildren }) {
  const id = useId();
  return (
    <div class="rule-any">
      <Button wrap class="rule-btn" type="button" {...(link ? { variant: 'link' as const, size: 'sm' as const } : {})} tip={markHidden(tip)} ariaLabel={ariaLabel} ariaDescribedby={id} onClick={onClick}>{children}</Button>
      <span class="mono rule-scope" id={id} tabIndex={isLong(rule) ? 0 : undefined}>{markHidden(rule)}</span>
    </div>
  );
}

/** Asks with an answer on the way: a second click or a held key does not answer twice. */
const inFlight = new Set<string>();

/** What an answer did, for the card that stays answered (the mockup's chip and its note). */
export interface Outcome { label: Key; tone: 'ok' | 'bad' | 'gray'; note: Key; vars?: Record<string, string> }

/** Answers and reports failures; «Permitir siempre» offers Deshacer, which removes the rule. */
async function send(sessionId: string, ask: AskView, a: AskAnswer, outcome: Outcome, onDone?: (o: Outcome) => void): Promise<void> {
  const tr = t.value;
  if (inFlight.has(ask.id)) return;
  inFlight.add(ask.id);
  try {
    const r = await api.answer(sessionId, ask.id, a);
    onDone?.(outcome);
    if (r?.ruleId && ask.rule) {
      const rid = r.ruleId;
      const any = a.kind === 'permission' && a.decision === 'always-any' ? argsRuleOf(ask.rule)?.prefix : null;
      showToast(any ? tr('ask.ruleSavedArgs', { rule: any }) : tr('ask.ruleSaved', { rule: ask.rule }), async () => { await api.removeRule(rid); });
    }
  } catch {
    inFlight.delete(ask.id);
    showToast(tr('ask.failed'));
  }
}

const OUT = {
  allow: { label: 'ask.done.allowed', tone: 'ok', note: 'ask.note.continues' },
  always: { label: 'ask.done.allowed-always', tone: 'ok', note: 'ask.note.ruleSaved' },
  alwaysAny: { label: 'ask.done.allowed-always', tone: 'ok', note: 'ask.note.ruleSavedArgs' },
  edits: { label: 'ask.done.accepted-edits', tone: 'ok', note: 'ask.note.continues' },
  deny: { label: 'ask.done.denied', tone: 'bad', note: 'ask.note.waitsMessage' },
  answered: { label: 'ask.done.answered', tone: 'ok', note: 'ask.note.continues' },
  build: { label: 'ask.done.built', tone: 'ok', note: 'ask.note.continues' },
  buildAccept: { label: 'ask.done.built-accepting', tone: 'ok', note: 'ask.note.noEditPrompts' },
  revise: { label: 'ask.done.revised', tone: 'gray', note: 'ask.note.continues' },
  source: { label: 'ask.done.sourceApproved', tone: 'ok', note: 'ask.note.sourceKept' },
} satisfies Record<string, Outcome>;

/**
 * One answer from a compact place (Sesiones' tiles, issue 189): the same send as the cards here, with
 * its outcome, its failure toast and «Permitir siempre»'s Deshacer.
 */
export const answerAsk = (sessionId: string, ask: AskView, a: AskAnswer, onDone?: (o: Outcome) => void): Promise<void> => {
  const outcome = a.kind === 'question' ? { ...OUT.answered, label: 'ask.done.answeredWith' as Key, vars: { answer: Object.values(a.answers).flat().join(', ') } }
    : a.kind === 'plan' ? (a.decision === 'build-accept' ? OUT.buildAccept : a.decision === 'revise' ? OUT.revise : OUT.build)
      : a.decision === 'always' ? OUT.always : a.decision === 'deny' ? OUT.deny : a.decision === 'accept-edits' ? OUT.edits : OUT.allow;
  return send(sessionId, ask, a, outcome, onDone);
};

export const answerShortcut = (sessionId: string, ask: AskView, key: 'allow' | 'deny', onDone?: (o: Outcome) => void) => {
  if (ask.ask !== 'permission') return;
  // A page's sources that name a key the person does not keep: only their card, where it is typed, allows them.
  if (key === 'allow' && ask.sources?.some((g) => g.secrets?.some((x) => !x.kept))) return;
  void send(sessionId, ask, { kind: 'permission', decision: key }, key === 'allow' ? OUT.allow : OUT.deny, onDone);
};

function QuestionForm({ sessionId, ask, onDone }: { sessionId: string; ask: AskView; onDone?: (o: Outcome) => void }) {
  const tr = t.value;
  const questions = questionsOf(ask);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const single = questions.length === 1 && !questions[0]?.multiSelect;
  const answered = (all: Record<string, string[]>) => ({ ...OUT.answered, label: 'ask.done.answeredWith' as Key, vars: { answer: Object.values(all).flat().join(', ') || Object.values(other).join(', ') } });
  const toggle = (q: Question, label: string) => {
    const cur = picked[q.question] ?? [];
    const next = q.multiSelect ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label];
    const all = { ...picked, [q.question]: next };
    setPicked(all);
    // One single-choice question: choosing answers (mockup «elegir ya contesta»).
    if (single && !other[q.question]?.trim()) void send(sessionId, ask, { kind: 'question', answers: all }, answered(all), onDone);
  };
  const typed = Object.values(other).some((v) => v.trim());
  return (
    <div class="questions" data-ask={ask.id}>
      {questions.map((q, qi) => (
        <fieldset key={q.question} class="question">
          {questions.length > 1 && <legend class="lbl">{q.question}</legend>}
          <div class="options">
            {(q.options ?? []).map((o, oi) => (
              <button type="button" key={o.label} class={`opt${(picked[q.question] ?? []).includes(o.label) ? ' on' : ''}`} data-key={qi === 0 ? String(oi + 1) : undefined} onClick={() => toggle(q, o.label)}>
                {lettersOn() && <span class="key" aria-hidden="true">{qi === 0 ? oi + 1 : '·'}</span>}
                <span class="opt-text"><span class="opt-label">{o.label}</span>{o.description && <span class="meta">{o.description}</span>}</span>
              </button>
            ))}
            <label class="opt opt-other">
              {lettersOn() && <span class="key" aria-hidden="true">{qi === 0 ? 0 : '·'}</span>}
              <Input class="other-input" data-other={qi === 0 ? '0' : undefined} placeholder={tr('ask.other')} value={other[q.question] ?? ''} onInput={(e) => setOther({ ...other, [q.question]: (e.target as HTMLInputElement).value })}
                onKeyDown={(e) => { if (e.key === 'Enter' && typed) { e.preventDefault(); void send(sessionId, ask, { kind: 'question', answers: picked, other }, answered(picked), onDone); } }} />
            </label>
          </div>
        </fieldset>
      ))}
      {(!single || typed) && <div><Button variant="primary" type="button" onClick={() => void send(sessionId, ask, { kind: 'question', answers: picked, other }, answered(picked), onDone)}>{tr('ask.send')}</Button></div>}
    </div>
  );
}

/** The plan's steps: a plain list like the mockup's, anything else as formatted text. */
export function PlanText({ plan }: { plan: string }) {
  const { rest } = planParts(plan);
  const steps = planSteps(rest);
  if (steps) return <ol class="plan-steps">{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>;
  return rest ? <pre class="plan-text">{rest}</pre> : null;
}

/** A clean trial of a draft: nobody writes to it. */
const isTrial = (sessionId: string): boolean => sessionById(sessionId)?.automation?.role === 'trial';

/**
 * The answer part of a waiting permission, question or plan: buttons, options or the plan with its
 * three choices. `place` decides where «Revisar» writes: in Te toca (`list`) it opens the session
 * with the Bandeja's list; in the chat and the session's sheet, in place. (Sesiones' tiles answer
 * short: `answerAsk`.)
 */
export function AskActions({ sessionId, cwd, ask, place, onDone }: { sessionId: string; cwd: string; ask: AskView; place: 'list' | 'chat' | 'sheet'; onDone?: (o: Outcome) => void }) {
  const tr = t.value;
  const ruleAny = ask.rule ? argsRuleOf(ask.rule) : null;
  const [revising, setRevising] = useState(false);
  const [msg, setMsg] = useState('');
  if (ask.ask === 'question') {
    return (
      <WaitBody>
        {/* The chat's card says it in its head; several say each its own. */}
        {place !== 'chat' && questionsOf(ask).length === 1 && <p class="wait-phrase">{askPhrase(ask, cwd)}</p>}
        <QuestionForm sessionId={sessionId} ask={ask} onDone={onDone} />
        <span class="meta">{tr('ask.questionFoot', { n: Math.min(9, (questionsOf(ask)[0]?.options ?? []).length) })}</span>
      </WaitBody>
    );
  }
  if (ask.ask === 'plan') {
    return (
      <>
        <WaitBody class="plan-body"><PlanText plan={planOf(ask)} /></WaitBody>
        <WaitBody>
          {revising ? (
            <div class="revise">
              <TextArea rows={3} aria-label={tr('ask.reviseHint')} placeholder={tr('ask.reviseHint')} value={msg} onInput={(e) => setMsg((e.target as HTMLTextAreaElement).value)} />
              <div class="actions">
                <Button variant="primary" type="button" disabled={!msg.trim()} onClick={() => void send(sessionId, ask, { kind: 'plan', decision: 'revise', message: msg }, OUT.revise, onDone)}>{tr('ask.send')}</Button>
                <Button variant="ghost" type="button" onClick={() => setRevising(false)}>{tr('common.cancel')}</Button>
              </div>
            </div>
          ) : (
            <div class="actions">
              <Button variant="primary" type="button" onClick={() => void send(sessionId, ask, { kind: 'plan', decision: 'build' }, OUT.build, onDone)}>{tr('ask.build')}</Button>
              <Button type="button" onClick={() => void send(sessionId, ask, { kind: 'plan', decision: 'build-accept' }, OUT.buildAccept, onDone)}>{tr('ask.buildAccept')}</Button>
              <Button type="button" onClick={() => (place === 'list' ? openSession(sessionId, { from: inboxOrigin() }) : setRevising(true))}>{tr('ask.revise')}</Button>
            </div>
          )}
        </WaitBody>
      </>
    );
  }
  if (ask.sources) {
    const answer = (allow: boolean) => send(sessionId, ask, { kind: 'permission', decision: allow ? 'allow' : 'deny' }, allow ? OUT.source : OUT.deny, onDone);
    return <WaitBody><SourcesApproval groups={ask.sources} answer={answer} /></WaitBody>;
  }
  const named = namedFile(ask);
  return (
    <WaitBody>
      {/* The chat's card says it in its head. */}
      {place !== 'chat' && <p class="wait-phrase">{askPhrase(ask, cwd, { own: true })}</p>}
      <AskSaid ask={ask} />
      <AskInput ask={ask} cwd={cwd} light={place !== 'chat'} named={named} />
      <AskWarnings reading={askReading(ask)} />
      <OutsideNote outside={ask.outside} named={named} />
      <div class="actions">
        <Button variant="danger" type="button" onClick={() => void send(sessionId, ask, { kind: 'permission', decision: 'deny' }, OUT.deny, onDone)}>{tr('ask.deny')}</Button>
        <Button variant="primary" type="button" onClick={() => void send(sessionId, ask, { kind: 'permission', decision: 'allow' }, OUT.allow, onDone)}>{tr('ask.allowOnce')}</Button>
        {ask.rule && (
          <RuleButton rule={ask.rule} tip={tr('ask.alwaysRule', { rule: ask.rule })} onClick={() => void send(sessionId, ask, { kind: 'permission', decision: 'always' }, OUT.always, onDone)}>
            {tr('ask.allowAlwaysThis')}
          </RuleButton>
        )}
        {ruleAny && (
          <RuleButton rule={ruleAny.prefix} tip={tr('ask.alwaysArgsRule', { rule: ruleAny.prefix })} ariaLabel={tr('ask.alwaysArgsRule', { rule: ruleAny.prefix })} onClick={() => void send(sessionId, ask, { kind: 'permission', decision: 'always-any' }, OUT.alwaysAny, onDone)}>
            {tr('ask.allowAlwaysArgs')}
          </RuleButton>
        )}
        {ask.acceptEdits && <Button wrap class="rule-btn" type="button" onClick={() => void send(sessionId, ask, { kind: 'permission', decision: 'accept-edits' }, OUT.edits, onDone)}>{tr('ask.acceptEdits')}</Button>}
        {/* A trial has no box to write in and nothing to open: there, its buttons are the only answer. */}
        {!isTrial(sessionId) && <span class="meta">{tr(place === 'chat' ? 'ask.permissionFoot' : 'ask.permissionFootList')}</span>}
      </div>
    </WaitBody>
  );
}

/** A waiting permission, question or plan inside the chat: the same card as in Te toca, with «hace N». */
export function AskCard({ sessionId, cwd, ask, onDone }: { sessionId: string; cwd: string; ask: AskView; onDone?: (o: Outcome) => void }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  return (
    <WaitCard icon={askIcon(ask.ask)} tone="attn" class="in-chat" title={<strong class="wait-kind">{tr(`ask.kind.${ask.ask}`)}</strong>} meta={ago(lang, ask.createdAt, now.value)} phrase={askPhrase(ask, cwd, { own: true })}>
      <AskActions sessionId={sessionId} cwd={cwd} ask={ask} place="chat" onDone={onDone} />
    </WaitCard>
  );
}

/** The chip and note an answered card keeps (the mockup's resolved card). */
export function OutcomeLine({ o }: { o: Outcome }) {
  const tr = t.value;
  return (
    <WaitBody class="outcome">
      <StatusBadge tone={badgeTone(o.tone)}>{tr(o.label, o.vars)}</StatusBadge>
      <span class="meta">{tr(o.note, o.vars)}</span>
    </WaitBody>
  );
}

/**
 * A permission already answered, folded into one line in the chat: its icon, what it asked in a
 * short sentence and how it ended. Tapping it unfolds the detail, as the card had it. A permission
 * still waiting is never folded: it is the full card of AskCard.
 */
export function FoldedPermission({ item, cwd }: { item: Extract<ChatItem, { kind: 'ask' }>; cwd: string }) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const status = item.status === 'waiting' ? 'cancelled' : item.status;
  const allowed = status === 'allowed' || status === 'allowed-always' || status === 'accepted-edits';
  const tone = status === 'denied' || status === 'unanswered' ? 'bad' : status === 'cancelled' ? 'gray' : 'ok';
  const label: Key = allowed ? 'ask.folded.allowed' : status === 'denied' ? 'ask.folded.denied' : status === 'unanswered' ? 'ask.done.unanswered' : 'ask.done.cancelled';
  return (
    <div class={`ask-fold in-chat${open ? ' open' : ''}`}>
      <button type="button" class="ask-fold-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span class={`wait-icon tone-${tone}`}><DesignIcon name={askIcon(item.ask)} /></span>
        <span class="ask-fold-phrase">{askPhrase(item, cwd)}</span>
        <StatusBadge tone={tone === 'ok' ? 'green' : tone === 'bad' ? 'red' : 'neutral'}>{tr(label)}</StatusBadge>
        <DesignIcon name={open ? 'chevron-up' : 'chevron-down'} size={14} class="ask-fold-chevron" />
      </button>
      {open && (
        <div class="ask-fold-body">
          {item.ask === 'permission' && <AskInput ask={item} cwd={cwd} named={namedFile(item)} />}
          <OutsideNote outside={item.outside} named={namedFile(item)} />
          {item.note && <span class="meta">«{item.note}»</span>}
        </div>
      )}
    </div>
  );
}
