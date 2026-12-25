import type { VNode } from 'preact';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { includedFlows } from '../../included-flows.ts';
import { isOn } from '../../modules.ts';
import { routinesView } from '../../routines.ts';
import { routeQuery, t } from '../../store.ts';
import type { AutomateTab } from '../AutomateScreen.tsx';
import './automate-home.css';

/** The line of a tab; Rutinas and Flujos name the included ones only while there are some in the list. */
function leadOf(tab: AutomateTab): Key {
  if (tab === 'routines') return isOn('recipes') && routinesView.value.templates?.length ? 'automate.lead.routines' : 'automate.lead.routinesOwn';
  if (tab === 'flows') return includedFlows.value.length ? 'automate.lead.flows' : 'automate.lead.flowsOwn';
  if (tab === 'recipes') return 'automate.lead.recipes';
  // A project's skills only: a new one is yours, not the project's, so none is made from here.
  return routeQuery.value.get('project') ? 'automate.lead.skillsProject' : 'automate.lead.skills';
}

/** One line at the top of a tab's list: what the tab is for and how to make or use one. */
export function TabLead({ tab }: { tab: AutomateTab }): VNode {
  return <p class="ds-meta ah-lead">{t.value(leadOf(tab))}</p>;
}
