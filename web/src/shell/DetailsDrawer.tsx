import { useEffect, useRef, useState } from 'preact/hooks';
import { Fragment, type ComponentChildren, type VNode } from 'preact';
import type { DeliverableRow, SessionSummary } from '../../../src/shared/api.ts';
import type { ChatItem } from '../../../src/shared/chat.ts';
import type { Lang } from '../../../src/shared/i18n/t.ts';
import type { TokenPoint } from '../../../src/shared/usage.ts';
import { isSubagent, madeChange, viewOf } from '../../../src/shared/tool-view.ts';
import { api } from '../api.ts';
import { assistantName, can } from '../assistants.ts';
import { attention, stateFacts } from '../attention.ts';
import { TokenColumns } from '../components/TokenColumns.tsx';
import { answeringTo } from '../coordination.ts';
import { coordinatorCap } from '../coordinator-cap.ts';
import { deliverablesQuery, docOfSession } from '../deliverables.ts';
import { Button, ListRow, OverlayDrawer, StatusBadge, TypeLabel } from '../design/primitives.tsx';
import { ago, compactTokens, elapsed, money, placeOf } from '../format.ts';
import { shownModelText } from '../model-names.ts';
import { defaults, sameModel, sessionModelRef } from '../models.ts';
import { isOn } from '../modules.ts';
import { cancelScheduled, cronText, routinesView, when } from '../routines.ts';
import { aliveBelow, liveDot, stateOf, stateVars } from '../session-order.ts';
import { generatedTick, projectName, sessions } from '../sessions.ts';
import { appState, go, openSession, now, t } from '../store.ts';
import { stopSessionTask } from './shell-helpers.ts';
import './shell.css';

interface ContextUsage {
  used: number;
  max: number;
  percent: number;
}

type Tool = Extract<ChatItem, { kind: 'tool' }>;

/** A scheduled text cut at 80 characters, its cut said with «…». */
const clip = (s: string, max = 80): string => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** A calm block of the drawer: a small heading, an optional link on its right, its content. */
function Block({ id, title, link, children }: { id: string; title: string; link?: ComponentChildren; children: ComponentChildren }): VNode {
  return (
    <section class="bt-details-section" data-block={id}>
      <div class="bt-details-head">
        <h3 class="bt-details-label">{title}</h3>
        {link}
      </div>
      {children}
    </section>
  );
}

/**
 * The 320 px drawer of a session's details (spec 7, rows 2-3), in calm blocks: Uso (context, the
 * token columns of its last turns, last turn, accumulated cost, lines +/− with Control de
 * versiones, «Detalle» to Uso), its assistant and model, its tree (coordinator, itself, its
 * answerers and its siblings), its subagents, what is scheduled in it and its background tasks.
 * The session's deliverables are not listed: they live in its document tab.
 */
export function DetailsDrawer({
  session,
  open,
  onClose,
  items = [],
  outside = false,
}: {
  session: SessionSummary | null;
  open: boolean;
  onClose: () => void;
  /** The chat's items: its subagents and the lines its writes changed. */
  items?: ChatItem[];
  /** An outside session: no cost known, no per-turn detail, nothing scheduled by Battuta. */
  outside?: boolean;
}): VNode {
  const tr = t.value;
  const lang: Lang = appState.value?.lang ?? 'es';
  const [ctx, setCtx] = useState<ContextUsage | null>(null);
  const lastIdRef = useRef<string | null>(null);

  useEffect(() => {
    const canRead = !!open && !!session && !outside && session.status === 'open' && can(session, 'contextUsage');
    if (!canRead) {
      lastIdRef.current = session?.id ?? null;
      setCtx(null);
      return;
    }
    if (lastIdRef.current !== session.id) {
      lastIdRef.current = session.id;
      setCtx(null);
    }
    let alive = true;
    void api.context(session.id).then((res) => {
      if (alive && res.context) setCtx(res.context);
    }, () => {});
    return () => { alive = false; };
  }, [open, session?.id, session?.status, session?.updatedAt]);

  // The token columns: the session's last 30 turns, asked again when a turn ends.
  const [series, setSeries] = useState<{ id: string; turns: TokenPoint[]; error: boolean } | null>(null);
  useEffect(() => {
    if (!open || !session || outside) { setSeries(null); return; }
    let alive = true;
    const id = session.id;
    void api.sessionUsage(id, 30).then(
      (r) => { if (alive) setSeries({ id, turns: Array.isArray(r?.turns) ? r.turns : [], error: false }); },
      () => { if (alive) setSeries({ id, turns: [], error: true }); },
    );
    return () => { alive = false; };
  }, [open, session?.id, session?.turns, outside]);

  // The project's deliverables, only to say how many each session of the tree made.
  const allSessions = sessions.value;
  const parent = session?.parentId ? allSessions.find((x) => x.id === session.parentId) : undefined;
  const children = session ? answeringTo(session.id, allSessions) : [];
  const siblings = session && parent ? answeringTo(parent.id, allSessions).filter((x) => x.id !== session.id) : [];
  const others = !!parent || children.length > 0;
  const tick = session ? generatedTick.value[session.id] ?? 0 : 0;
  const [delivs, setDelivs] = useState<DeliverableRow[]>([]);
  useEffect(() => {
    if (!open || !session || outside || !others || !isOn('deliverables')) { setDelivs([]); return; }
    let alive = true;
    void api.deliverables(deliverablesQuery('all', session.projectPath, 'all', undefined, true, false, true)).then(
      (r) => { if (alive) setDelivs([...r.delivered, ...r.suggested].filter((x) => x.exists || x.kept)); },
      () => {},
    );
    return () => { alive = false; };
  }, [open, session?.projectPath, session?.updatedAt, tick, outside, others]);

  if (!open || !session) return <></>;

  const below = aliveBelow(allSessions);
  const att = attention(allSessions, now.value);
  const cap = coordinatorCap.value[session.id];

  const costText = session.costSource === 'plan' ? tr('cost.planShort') : money(lang, session.totalCostUsd);
  const lastTurnText =
    session.lastTurnCostUsd !== null
      ? money(lang, session.lastTurnCostUsd)
      : session.lastTurnTokens !== null
        ? tr('cost.tokens', { n: compactTokens(lang, session.lastTurnTokens) })
        : '—';
  const modelText = shownModelText(sessionModelRef(session), session.model, session.provider);
  const place = placeOf(session);

  // The same +/− the chat shows for each write that went through.
  const writes = items.flatMap((i) => (i.kind === 'tool' ? [madeChange(i)] : [])).filter((c): c is NonNullable<typeof c> => !!c);
  const added = writes.reduce((n, w) => n + w.added, 0);
  const removed = writes.reduce((n, w) => n + w.removed, 0);
  // Git facts: with Control de versiones on, and only when it wrote something (never a bare «+0 −0»).
  const showLines = isOn('vcs') && !outside && writes.length > 0;

  // The session's own subagents (not the steps inside one): running first, then finished, then failed.
  const agentRank = (a: Tool) => (a.running ? 0 : a.result?.isError ? 2 : 1);
  const agents = items
    .filter((i): i is Tool => i.kind === 'tool' && isSubagent(viewOf(i)) && !i.parentToolUseId)
    .map((a, i) => ({ a, i }))
    .sort((x, y) => agentRank(x.a) - agentRank(y.a) || x.i - y.i)
    .map((x) => x.a);
  const runningAgents = agents.filter((a) => a.running).length;

  const scheduled = outside ? [] : routinesView.value.scheduled.filter((x) => x.sessionId === session.id);
  const crons = outside ? [] : session.crons;

  /** The model, only when it is not the one sessions start with. */
  const modelBadge = (row: SessionSummary): { label: string; title: string } | null => {
    const ref = sessionModelRef(row);
    if (!ref) return null;
    const def = defaults.value.model;
    const label = shownModelText(row.modelRef, row.model);
    if (!def) return row.modelRef ? { label, title: tr('context.modelTitle', { model: label }) } : null;
    if (sameModel(ref, def)) return null;
    return { label, title: tr('context.modelDiffers', { model: label, default: shownModelText(def) }) };
  };

  const rowSubtitle = (row: SessionSummary): ComponentChildren => {
    const facts = { ...stateFacts(row, below, att), now: now.value };
    const dot = liveDot(row, facts);
    const word = dot === 'dot-closed' ? tr('context.closed') : (() => {
      const view = stateOf(row, facts);
      return tr(view.word, stateVars(view));
    })();
    const project = row.projectPath !== session.projectPath ? projectName(row.projectPath) : '';
    const wt = placeOf(row);
    const n = delivs.filter((d) => docOfSession(d, row.id)).length;
    // The session on screen names its model in «Asistente y modelo» already.
    const model = row.id === session.id ? null : modelBadge(row);
    const parts: ComponentChildren[] = [
      word,
      ...(project ? [project] : []),
      ...(wt !== 'main' ? [<span class="ds-mono">{wt}</span>] : []),
      ...(n > 0 ? [tr(n === 1 ? 'context.deliverableOne' : 'context.deliverableN', { n })] : []),
      ...(model ? [<span class="ds-mono" title={model.title}>{model.label}</span>] : []),
    ];
    if (parts.length === 1) return word;
    return parts.map((p, i) => <Fragment key={i}>{i > 0 ? ' · ' : ''}{p}</Fragment>);
  };
  const lastActivity = (row: SessionSummary): string => {
    const at = row.lastTurnAt ?? row.updatedAt;
    return Number.isFinite(at) ? ago(lang, at, now.value) : '';
  };
  const door = (row: SessionSummary) => () => {
    onClose();
    openSession(row.id);
  };
  const otherRow = (row: SessionSummary, cls: string) => (
    <div key={row.id} class={cls}>
      <ListRow title={row.name} subtitle={rowSubtitle(row)} meta={lastActivity(row)} onClick={door(row)} />
    </div>
  );

  const usageLink = (
    <a class="bt-details-link" href="#/usage" onClick={onClose}>
      {tr('context.detail')} ›
    </a>
  );

  return (
    <OverlayDrawer
      open={open}
      onClose={onClose}
      width={320}
      side="right"
      title={tr('shell.detailsTitle')}
      subtitle={session.name}
      closeLabel={tr('life.cancel')}
    >
      <div class="bt-details-stack">
        <Block id="usage" title={tr('context.usage')} link={usageLink}>
          {ctx ? (
            <div class="bt-details-context" title={tr('context.contextHint')}>
              <div class="bt-details-kv">
                <span class="ds-meta">{tr('context.context')}</span>
                <span class="ds-tnum">
                  {ctx.percent} % · {tr('context.ofMax', { used: compactTokens(lang, ctx.used), max: compactTokens(lang, ctx.max) })}
                </span>
              </div>
              <div class="bt-meter" aria-hidden="true">
                <span style={{ width: `${Math.min(100, ctx.percent)}%` }} />
              </div>
            </div>
          ) : null}
          {outside ? (
            <span class="ds-meta">{tr('usage.outsideNoDetail')}</span>
          ) : series?.id === session.id ? (
            series.error ? (
              <span class="ds-meta">{tr('usage.seriesError')}</span>
            ) : series.turns.length > 0 ? (
              <TokenColumns key={session.id} points={series.turns} kind="panel" />
            ) : (
              <span class="ds-meta">{tr('usage.noTurnsYet')}</span>
            )
          ) : null}
          {!outside ? (
            <dl class="bt-details-facts">
              <div class="bt-details-fact">
                <dt>{tr('context.lastTurn')}</dt>
                <dd class="ds-tnum">{lastTurnText}</dd>
              </div>
              <div class="bt-details-fact">
                <dt>{tr('shell.accumulatedCost')}</dt>
                <dd class="ds-tnum" title={session.costSource === 'plan' ? tr('cost.plan') : undefined}>{costText}</dd>
              </div>
              {showLines ? (
                <div class="bt-details-fact">
                  <dt>{tr('context.lines')}</dt>
                  <dd class="ds-tnum">
                    <span class="bt-details-add">+{added.toLocaleString(lang)}</span> <span class="bt-details-del">−{removed.toLocaleString(lang)}</span>
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : null}
        </Block>

        <Block id="model" title={tr('shell.assistantModel')}>
          <div class="bt-details-plain">
            <span class="ds-ui">{assistantName(session)}</span>
            {/* An outside session's model is not Battuta's to know. */}
            {!outside ? <span class="ds-meta ds-mono">{modelText}</span> : null}
            {place !== 'main' ? (
              <span class="ds-meta">
                {tr('shell.place')}: {place}
              </span>
            ) : null}
          </div>
        </Block>

        <Block id="tree" title={tr('shell.sessionTree')}>
          <div class="bt-tree-list">
            {parent ? (
              <ListRow
                title={parent.name}
                subtitle={<>{tr('context.coordinator')} · {rowSubtitle(parent)}</>}
                meta={lastActivity(parent)}
                onClick={door(parent)}
              />
            ) : null}

            <div class={parent ? 'bt-tree-child' : undefined}>
              <ListRow
                selected
                title={session.name}
                subtitle={rowSubtitle(session)}
                badge={<StatusBadge tone="accent">{tr('context.this')}</StatusBadge>}
              />
            </div>

            {children.map((child) => otherRow(child, parent ? 'bt-tree-child bt-tree-grandchild' : 'bt-tree-child'))}
            {siblings.map((sib) => otherRow(sib, 'bt-tree-child'))}

            {cap ? (
              <span class="ds-meta ds-num">{tr('cap.counter', { n: cap.sent, max: cap.max })}</span>
            ) : null}
          </div>
        </Block>

        {agents.length > 0 ? (
          <Block id="agents" title={tr('context.agents')}>
            <span class="ds-meta ds-tnum">
              {tr(agents.length === 1 ? 'context.agentsLineOne' : 'context.agentsLine', { n: agents.length, running: runningAgents })}
            </span>
            <div class="bt-details-list">
              {agents.map((a) => {
                const d = viewOf(a).detail ?? {};
                const failed = !a.running && !!a.result?.isError;
                return (
                  <ListRow
                    key={a.id}
                    title={[d.agent, d.description].filter(Boolean).join(' · ') || a.name}
                    trailing={
                      <TypeLabel tone={a.running ? 'accent' : failed ? 'red' : 'muted'}>
                        {tr(a.running ? 'context.agentRunning' : failed ? 'context.agentError' : 'context.agentDone')}
                      </TypeLabel>
                    }
                  />
                );
              })}
            </div>
          </Block>
        ) : null}

        {scheduled.length + crons.length > 0 ? (
          <Block id="scheduled" title={tr('context.scheduled')}>
            <div class="bt-details-list">
              {scheduled.map((x) => (
                <ListRow
                  key={x.id}
                  title={`«${clip(x.text)}»`}
                  subtitle={<span class="ds-tnum">{x.sending ? tr('routines.sending') : when(lang, x.at)}</span>}
                  trailing={
                    <span class="bt-details-actions">
                      {isOn('routines') ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon="pencil"
                          disabled={x.sending}
                          ariaLabel={tr('routines.edit')}
                          title={tr('routines.edit')}
                          onClick={() => {
                            onClose();
                            go('routines', `s-${x.id}`);
                          }}
                        />
                      ) : null}
                      <Button
                        variant="ghost"
                        size="sm"
                        icon="close"
                        disabled={x.sending}
                        ariaLabel={tr('routines.cancel')}
                        title={tr('routines.cancel')}
                        onClick={() => void cancelScheduled(x.id)}
                      />
                    </span>
                  }
                />
              ))}
              {crons.map((c) => (
                <ListRow
                  key={c.id}
                  title={clip(c.prompt)}
                  subtitle={<span class="ds-tnum">{cronText(c.schedule, tr)}</span>}
                />
              ))}
            </div>
          </Block>
        ) : null}

        <Block id="background" title={tr('context.background')}>
          {session.tasks.length === 0 ? (
            <span class="ds-meta">{tr('shell.noTasks')}</span>
          ) : (
            <div class="bt-details-list">
              {session.tasks.map((task) => (
                <div key={task.id} class="bt-pop-task">
                  <div class="ds-row-main">
                    <span class="ds-row-title">{task.description}</span>
                    <span class="ds-meta ds-tnum">{elapsed(lang, Math.max(0, now.value - task.startedAt))}</span>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon="close"
                    ariaLabel={tr('running.stopTaskHint')}
                    title={tr('running.stopTaskHint')}
                    onClick={() => void stopSessionTask(session.id, task.id)}
                  />
                </div>
              ))}
            </div>
          )}
        </Block>
      </div>
    </OverlayDrawer>
  );
}
