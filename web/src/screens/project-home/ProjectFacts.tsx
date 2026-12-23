import { useId } from 'preact/hooks';
import type { VNode } from 'preact';
import { DesignIcon } from '../../design/Icon.tsx';
import { compactTokens, money } from '../../format.ts';
import { bytes } from '../../components/WorktreeCard.tsx';
import { appState, t } from '../../store.ts';

export interface WeekFacts {
  tokens: number;
  costUsd: number;
}

export interface ProjectFactsProps {
  /** Shown only with git and Versiones on: null hides it. */
  branch: string | null;
  /** Files changed (git and Versiones only); none or null hides it. */
  changes: number | null;
  /** Battuta's worktrees of the project (git and the module only); none or null hides it. */
  worktrees: number | null;
  /** This week's use of the project; null while it is read or when it could not be; «none» in one nobody has worked in. */
  week: WeekFacts | 'none' | null;
  /** Bytes on disk, the project and its worktrees; null until read. */
  size: number | null;
  onGit: () => void;
  onWorktrees: () => void;
  onUsage: () => void;
}

/**
 * The line of facts under a project's name: branch · changes · worktrees (only with git) · this
 * week's cost · size. Each figure with a view of its own leads there. The week's tokens are the
 * cost's tooltip and description: Uso, where it leads, shows them too.
 */
export function ProjectFacts(p: ProjectFactsProps): VNode | null {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const weekTip = useId();
  const week = p.week === 'none' ? null : p.week;
  const tokens = tr('projects.head.weekTokens', { tokens: week ? compactTokens(lang, week.tokens) : '—' });
  const items: VNode[] = [];
  if (p.branch) {
    items.push(
      <button type="button" class="bt-fact bt-fact-branch" aria-label={tr('projects.head.branch', { branch: p.branch })} onClick={p.onGit}>
        <DesignIcon name="git-branch" size={12} />
        <span class="ds-mono">{p.branch}</span>
      </button>,
    );
  }
  if (p.changes) {
    items.push(
      <button type="button" class="bt-fact" onClick={p.onGit}>
        {tr(p.changes === 1 ? 'projects.head.changesOne' : 'projects.head.changesN', { n: p.changes })}
      </button>,
    );
  }
  if (p.worktrees) {
    items.push(
      <button type="button" class="bt-fact" onClick={p.onWorktrees}>
        {tr(p.worktrees === 1 ? 'projects.head.worktreesOne' : 'projects.head.worktreesN', { n: p.worktrees })}
      </button>,
    );
  }
  // «—» until the week is read, and when it could not be: 0 only when it was.
  if (p.week !== 'none') items.push(
    <>
      <button type="button" class="bt-fact bt-project-week" data-tip={tokens} aria-describedby={weekTip} onClick={p.onUsage}>
        <span class="ds-tnum">{tr('projects.head.weekCost', { cost: week ? money(lang, week.costUsd) : '—' })}</span>
      </button>
      <span id={weekTip} hidden>{tokens}</span>
    </>,
  );
  if (p.size) items.push(<span class="bt-fact ds-tnum">{tr('projects.head.size', { size: bytes(lang, p.size) })}</span>);

  if (!items.length) return null;
  return (
    <div class="bt-project-facts ds-meta" role="group" aria-label={tr('projects.head.factsLabel')}>
      {items.map((item, i) => (
        <span key={i} class="bt-fact-wrap">
          {i > 0 ? <span class="bt-fact-sep" aria-hidden="true">·</span> : null}
          {item}
        </span>
      ))}
    </div>
  );
}
