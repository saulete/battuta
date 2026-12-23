import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ProjectView, RecipesView } from '../../../../src/shared/api.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button, ListRow, Sheet } from '../../design/primitives.tsx';
import { isOn } from '../../modules.ts';
import { launchRoutine, type Entry } from '../../routines.ts';
import { go, t } from '../../store.ts';
import { EDITOR_ID } from '../RecipeEditor.tsx';

export interface AutomationSheetProps {
  p: ProjectView;
  /** What is scheduled in the project; its first five show. */
  routines: Entry[];
  /** The project's own recipes; null until read. */
  recipes: RecipesView['recipes'] | null;
  nameOf: (e: Entry) => string;
  whenOf: (e: Entry) => string;
  fold: { open: boolean; onToggle: () => void };
}

/**
 * «Recetas y rutinas» on a project's summary. With none of either there is no card, only the way to
 * make the first of each.
 */
export function AutomationSheet({ p, routines, recipes, nameOf, whenOf, fold }: AutomationSheetProps): VNode | null {
  const tr = t.value;
  // The routine being launched: its button waits, so it never goes twice.
  const [launching, setLaunching] = useState<string | null>(null);
  const routinesOn = isOn('routines');
  const recipesOn = isOn('recipes');
  const entries = routinesOn ? routines : [];
  if (!routinesOn && !recipesOn) return null;
  if (!entries.length && recipesOn && !recipes) return null;
  const here = recipes ?? [];
  if (!entries.length && !here.length) {
    if (!p.exists) return null;
    return (
      <>
        {routinesOn ? <Button variant="ghost" size="sm" icon="plus" onClick={() => go('routines', 'new', undefined, { project: p.id })}>{tr('automate.newRoutine')}</Button> : null}
        {recipesOn ? <Button variant="ghost" size="sm" icon="plus" onClick={() => go('recipes', EDITOR_ID, undefined, { project: p.id })}>{tr('automate.newRecipe')}</Button> : null}
      </>
    );
  }
  return (
    <Sheet
      title={tr('projects.panels.automation')}
      fold={fold}
      actions={
        <Button variant="ghost" size="sm" onClick={() => go(routinesOn ? 'routines' : 'recipes', undefined, undefined, { project: p.id })}>
          {tr('projectPanel.seeAll')}
        </Button>
      }
      elevated={false}
      padded={false}
    >
      {entries.slice(0, 5).map((e) => (
        <ListRow
          key={e.key}
          leading={<DesignIcon name="automate" size={14} />}
          title={
            <button type="button" class="bt-row-title-btn" onClick={() => go('routines', e.key, undefined, { project: p.id })}>
              {nameOf(e)}
            </button>
          }
          subtitle={e.paused ? tr('projects.paused') : whenOf(e)}
          trailing={
            e.cls === 'local' && !e.paused && p.exists ? (
              <Button
                variant="ghost"
                size="sm"
                ai={e.routine.kind === 'ai'}
                disabled={launching === e.key}
                onClick={() => {
                  setLaunching(e.key);
                  void launchRoutine(e.routine).finally(() => setLaunching(null));
                }}
              >
                {tr('routines.runNow')}
              </Button>
            ) : undefined
          }
        />
      ))}
      {here.slice(0, 3).map((r) => (
        <ListRow
          key={`${r.layer}:${r.name}`}
          leading={<DesignIcon name="file-text" size={14} />}
          title={r.title || r.name}
          meta={r.fields.length > 0 ? tr('projectPanel.stepsN', { n: r.fields.length }) : undefined}
          onClick={() => go('recipes', r.name, undefined, { project: p.id })}
        />
      ))}
    </Sheet>
  );
}
