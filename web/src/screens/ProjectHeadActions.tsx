import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ProjectView } from '../../../src/shared/api.ts';
import { MenuItems } from '../components/Menu.tsx';
import { projectEntries } from '../components/ProjectActions.tsx';
import { describing } from '../components/ProjectDescription.tsx';
import { Button, PopoverMenu } from '../design/primitives.tsx';
import { projectCounts } from '../sessions.ts';
import { go, t } from '../store.ts';

export interface ProjectHeadActionsProps {
  p: ProjectView;
  onRename: () => void;
  onToggleStar: () => void;
}

/** A project's head actions: a new session and its menu of the project's own changes. */
export function ProjectHeadActions({ p, onRename, onToggleStar }: ProjectHeadActionsProps): VNode {
  const tr = t.value;
  const [menuOpen, setMenuOpen] = useState(false);
  const waiting = projectCounts(p.path).yourTurn;
  const waitingText = tr(waiting === 1 ? 'projects.figures.waitingOne' : 'projects.figures.waitingN', { n: waiting });
  return (
    <div class="bt-project-head-actions">
      {waiting > 0 ? (
        <Button
          variant="secondary"
          size="sm"
          icon="inbox"
          class="bt-project-waiting"
          ariaLabel={tr('projects.head.waitingOpen', { name: p.name, count: waitingText })}
          onClick={() => go('your-turn', undefined, undefined, { project: p.id })}
        >
          {waitingText}
        </Button>
      ) : null}
      {p.exists ? (
        <Button variant="primary" size="sm" icon="plus" ai onClick={() => go('new', p.id)}>
          {tr('rail.newSession')}
        </Button>
      ) : null}
      <PopoverMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        align="right"
        role="menu"
        label={tr('projects.more')}
        trigger={
          <Button
            variant="ghost"
            size="sm"
            icon="more"
            active={menuOpen}
            ariaLabel={tr('projects.more')}
            ariaHaspopup="menu"
            ariaExpanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
          />
        }
      >
        <button
          type="button"
          role="menuitem"
          class="menu-item"
          onClick={() => {
            setMenuOpen(false);
            onRename();
          }}
        >
          {tr('projects.rename')}
        </button>
        <button
          type="button"
          role="menuitem"
          class="menu-item"
          aria-haspopup="dialog"
          onClick={() => {
            setMenuOpen(false);
            describing.value = p.id;
          }}
        >
          {tr('projects.description.edit')}
        </button>
        {!p.space ? (
          <button
            type="button"
            role="menuitem"
            class="menu-item"
            onClick={() => {
              setMenuOpen(false);
              onToggleStar();
            }}
          >
            {tr(p.starred ? 'projects.unstar' : 'projects.star')}
          </button>
        ) : null}
        {/* The shared menu rows: an option's reason or warning stays in its tooltip, and one that
            is off says why when pressed. */}
        <span class="menu-sep" />
        <MenuItems items={projectEntries(p)} close={() => setMenuOpen(false)} />
      </PopoverMenu>
    </div>
  );
}
