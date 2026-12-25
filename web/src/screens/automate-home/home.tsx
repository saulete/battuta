import { useEffect } from 'preact/hooks';
import type { VNode } from 'preact';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { flowSchedule, includedFlowOf } from '../../../../src/kit/flows.ts';
import { DesignIcon, type IconName } from '../../design/Icon.tsx';
import { NARROW_QUERY } from '../../design/layout.ts';
import { ListRow, useMedia } from '../../design/primitives.tsx';
import { includedFlows, loadIncludedFlows } from '../../included-flows.ts';
import { isOn } from '../../modules.ts';
import { cronText, loadRoutines, routinesLoaded, routinesView } from '../../routines.ts';
import { go, routeQuery, t } from '../../store.ts';
import { AutomateEmpty } from '../automate-head.tsx';
import type { AutomateTab } from '../AutomateScreen.tsx';
import { AskBox, KnownKinds } from './ask.tsx';
import { HomeGroup } from './group.tsx';
import { FailedRuns, NextRuns } from './soon.tsx';
import './automate-home.css';

/**
 * The big pane of Automatizar with nothing chosen: the box to ask for something in your own words,
 * the examples that come with Battuta, and, when there are any, what runs next and what failed the
 * last time. The same in its four tabs. With Rutinas off there is nothing that runs by itself: the
 * tab says what to choose, as before. On a phone the list comes first and the box is at its top.
 */
export function AutomateHome({ tab }: { tab: AutomateTab }): VNode | null {
  const narrow = useMedia(NARROW_QUERY);
  if (!isOn('routines')) return <AutomateEmpty tab={tab} />;
  return narrow ? null : <Home tab={tab} />;
}

function Home({ tab }: { tab: AutomateTab }): VNode {
  const tr = t.value;
  useEffect(() => {
    void loadIncludedFlows();
    if (!routinesLoaded.peek()) void loadRoutines().catch(() => {});
  }, []);
  return (
    <div class="ah-home">
      <div class="ah-page">
        <AskBox tab={tab} />
        <KnownKinds />
        <Examples />
        <div class="ah-pair">
          <NextRuns />
          <FailedRuns />
        </div>
        <p class="ds-meta">{tr('routines.onlyRunning')}</p>
      </div>
    </div>
  );
}

/** The routines and flows that come with Battuta: each opens its own form, and nothing is made there yet. */
function Examples(): VNode | null {
  const tr = t.value;
  const project = routeQuery.value.get('project');
  const templates = isOn('recipes') ? routinesView.value.templates ?? [] : [];
  const flows = includedFlows.value;
  if (!templates.length && !flows.length) return null;
  const row = (key: string, icon: IconName, title: string, line: string, when: string, run: () => void) => (
    <ListRow
      key={key}
      class="ah-row"
      leading={<span class="ah-row-icon"><DesignIcon name={icon} size={14} /></span>}
      title={title}
      subtitle={line}
      meta={when}
      onClick={run}
    />
  );
  return (
    <HomeGroup id="ah-examples" name="automate.home.examples" count={templates.length + flows.length}>
      {templates.map((x) => row(
        x.id, 'clock', tr(`routines.templates.${x.id}.title` as Key), tr(`routines.templates.${x.id}.line` as Key), cronText(x.schedule, tr),
        () => go('routines', `tpl-${x.id}`, undefined, { project }),
      ))}
      {flows.map((f) => {
        const kit = includedFlowOf(f.id);
        const schedule = kit ? flowSchedule(kit, f.time) : null;
        return row(
          f.id, 'list', tr(`flows.included.${f.id}.title` as Key), tr(`flows.included.${f.id}.line` as Key), schedule ? cronText(schedule, tr) : f.time,
          () => go('flows', `use-${f.id}`, undefined, { project }),
        );
      })}
    </HomeGroup>
  );
}
