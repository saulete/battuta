import type { VNode } from 'preact';
import { Button, PopoverMenu } from '../../design/primitives.tsx';
import { DesignIcon } from '../../design/Icon.tsx';
import { projects } from '../../sessions.ts';
import { go, t } from '../../store.ts';

/**
 * «Lanzar sesión». A task without a project asks for one in a menu, Mi Espacio first and then the
 * ones used last; choosing it starts the session there. `open` is the page's: the stage field
 * («En marcha») opens the same menu.
 */
export function TaskStart({ needsProject, open, busy, offReason, onOpen, onStart }: {
  needsProject: boolean;
  open: boolean;
  busy: boolean;
  /** Why it cannot start here (no git, worktrees off…). */
  offReason?: string;
  onOpen: (open: boolean) => void;
  onStart: (project?: string) => void;
}): VNode {
  const tr = t.value;
  const label = busy ? tr('tasks.starting') : tr('tasks.launchSession');
  if (!needsProject) {
    return <Button size="sm" variant="primary" class="bt-task-start" disabled={busy} offReason={offReason} onClick={() => onStart()}>{label}</Button>;
  }
  // The same ones as Nueva sesión: an app's project is worked in from its app.
  const places = projects.value.filter((p) => p.exists && !p.hidden && !p.app)
    .sort((a, b) => Number(!!b.space) - Number(!!a.space) || b.lastActivity - a.lastActivity);
  return (
    <PopoverMenu
      open={open}
      onClose={() => onOpen(false)}
      label={tr('tasks.startWhere')}
      class="bt-task-start-menu"
      trigger={(
        <Button size="sm" variant="primary" class="bt-task-start" iconRight="chevron-down" disabled={busy} ariaHaspopup="menu" ariaExpanded={open} onClick={() => onOpen(!open)}>{label}</Button>
      )}
    >
      <div class="ds-menu-heading" aria-hidden="true">{tr('tasks.startWhere')}</div>
      {places.map((p) => (
        <button key={p.id} type="button" role="menuitem" class="ds-menu-item ds-menu-item--server" onClick={() => { onOpen(false); onStart(p.path); }}>
          <DesignIcon name={p.space ? 'home' : 'folder'} size={14} />
          <span>{p.name}</span>
        </button>
      ))}
      {places.length ? null : (
        <button type="button" role="menuitem" class="ds-menu-item" onClick={() => { onOpen(false); go('projects'); }}>
          <DesignIcon name="plus" size={14} />
          <span>{tr('tasks.startAddProject')}</span>
        </button>
      )}
    </PopoverMenu>
  );
}
