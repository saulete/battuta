import type { VNode } from 'preact';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import { lastActivityOf } from '../../../../src/shared/session-archive.ts';
import type { WorktreeView } from '../../api.ts';
import { stateFacts, type Delegation } from '../../attention.ts';
import { ActionMenu, Button, Checkbox, ListRow } from '../../design/primitives.tsx';
import { inWorktree, money } from '../../format.ts';
import { officeKey } from '../../modules.ts';
import { lifeBusy, runLife, type LifeAction } from '../../session-life.ts';
import { stateOf, stateVars } from '../../session-order.ts';
import { projectName } from '../../sessions.ts';
import { appState, now, t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { findWorktree, hasWorkToMerge } from '../../worktree-facts.ts';
import { archiveSession, closeSession, deleteSession, lifeFailed } from '../SessionActions.tsx';
import { actionsOf, whenOf, wholeDate } from './rules.ts';

/** What every row reads from the whole list, walked once by the list. */
export interface RowFacts { below: Map<string, number>; att: Delegation; worktrees: readonly WorktreeView[] }

/** Its dot, and «tienda · te toca», before when: what is being done to it now, instead of its state. */
function lineOf(s: SessionSummary, f: RowFacts, withProject: boolean): { dot: string; words: string } {
  const tr = t.value;
  const busy = lifeBusy.value.get(s.id);
  const view = s.status === 'open' ? stateOf(s, { ...stateFacts(s, f.below, f.att), now: now.value }) : null;
  const state = busy ? tr(`sessions.list.doing.${busy}`)
    : view ? tr(view.word, stateVars(view))
      : tr(s.state === 'orphan' ? 'rail.state.orphan' : s.status === 'archived' ? 'sessions.list.archived' : 'sessions.list.closed');
  return {
    dot: view?.dot ?? 'dot-closed',
    words: [
      withProject ? projectName(s.projectPath) : '',
      s.origin === 'routine' ? tr('sessions.list.routine') : '',
      state,
    ].filter(Boolean).join(' · '),
  };
}

export interface SessionRowProps {
  s: SessionSummary;
  facts: RowFacts;
  /** The list holds several projects: the row says its own. */
  withProject: boolean;
  phone: boolean;
  chosen: boolean;
  onChoose: (on: boolean) => void;
  onOpen: () => void;
}

/** One session: its box, itself (which opens it) and its buttons beside; on a phone, behind «···». */
export function SessionRow({ s, facts, withProject, phone, chosen, onChoose, onOpen }: SessionRowProps): VNode {
  const tr = t.value;
  const { dot, words } = lineOf(s, facts, withProject);
  const last = lastActivityOf(s);
  const actions = actionsOf(s);
  const busy = lifeBusy.value.has(s.id);
  const act = (action: LifeAction) => {
    if (busy) return;
    if (action === 'close') closeSession(s);
    else if (action === 'archive') archiveSession(s);
    else if (action === 'delete') deleteSession(s, { stay: true });
    else void runLife('reopen', s.id).then((r) => (r.done ? onOpen() : showToast(lifeFailed(r, s.name))));
  };
  return (
    <li class={`bt-sl-row${chosen ? ' is-chosen' : ''}`} data-session={s.id}>
      {phone ? null : (
        <span class="bt-sl-check">
          <Checkbox aria-label={tr('sessions.list.choose', { name: s.name })} checked={chosen} disabled={!actions.length} onChange={(e) => onChoose((e.target as HTMLInputElement).checked)} />
        </span>
      )}
      <ListRow
        class="bt-sl-open"
        leading={<span class={`dot ${dot}`} aria-hidden="true" />}
        title={s.name}
        subtitle={(
          <>
            {words}{' · '}<time dateTime={new Date(last).toISOString()} title={wholeDate(last)}>{whenOf(last, now.value)}</time>
            {inWorktree(s) && hasWorkToMerge(findWorktree(facts.worktrees, s.cwd))
              ? <>{' · '}<span class="bt-sl-unmerged">{tr(officeKey('sessions.list.unmerged', 'sessions.list.unmergedOffice'))}</span></> : null}
            {s.lastTurnCostUsd ? ` · ${money(appState.value?.lang ?? 'es', s.lastTurnCostUsd)}` : null}
          </>
        )}
        onClick={onOpen}
      />
      {!actions.length ? null : phone ? (
        <ActionMenu
          label={tr('sessions.list.actions', { name: s.name })}
          items={actions.map((a) => ({ label: tr(`sessions.list.do.${a}`), onClick: () => act(a), danger: a === 'delete', disabled: busy, server: true }))}
        />
      ) : (
        <span class="bt-sl-actions">
          {actions.map((a) => (
            <Button key={a} variant="ghost" size="sm" class={a === 'delete' ? 'bt-sl-delete' : undefined} ariaLabel={tr(`sessions.list.doTo.${a}`, { name: s.name })} ariaDisabled={busy} onClick={() => act(a)}>
              {tr(`sessions.list.do.${a}`)}
            </Button>
          ))}
        </span>
      )}
    </li>
  );
}
