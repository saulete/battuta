import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { IconName } from '../design/Icon.tsx';
import { BannerBar } from '../design/primitives.tsx';
import { AutomateHeadContext, AutomatePage, type AutomateHead } from './automate-head.tsx';
import { isOn } from '../modules.ts';
import { attentionCounts } from '../routines.ts';
import { go, route, routeId, routeRest, t, type Route } from '../store.ts';
import { CloudRun, cloudRunAddress } from './CloudRun.tsx';
import { Library } from './Library.tsx';
import { Recipes } from './Recipes.tsx';
import { FlowsScreen, RoutinesScreen } from './routines/index.ts';
import './automate-screen.css';

export type AutomateTab = 'recipes' | 'routines' | 'skills' | 'flows';

interface AutomateTabDef {
  id: AutomateTab;
  route: 'recipes' | 'routines' | 'library' | 'flows';
  moduleId: 'recipes' | 'routines' | 'library';
  labelKey: Key;
  icon: IconName;
}

const AUTOMATE_TABS: readonly AutomateTabDef[] = [
  { id: 'routines', route: 'routines', moduleId: 'routines', labelKey: 'rail.routines', icon: 'clock' },
  { id: 'flows', route: 'flows', moduleId: 'routines', labelKey: 'flows.tab', icon: 'list' },
  { id: 'recipes', route: 'recipes', moduleId: 'recipes', labelKey: 'rail.recipes', icon: 'recipes' },
  { id: 'skills', route: 'library', moduleId: 'library', labelKey: 'rail.library', icon: 'book' },
];

function routeToTab(r: Route): AutomateTab | null {
  if (r === 'recipes') return 'recipes';
  if (r === 'routines') return 'routines';
  if (r === 'flows') return 'flows';
  if (r === 'library') return 'skills';
  return null;
}

/**
 * Unified Automate shell (`Rutinas`, `Recetas` + `CloudRun`, `Skills`): no header of its own; each
 * tab's list column starts with «Automatizar» and the module-filtered tabs (automate-head.tsx); each
 * tab adds its Filtros and «···», its search and its «✦ Nueva …».
 */
export function AutomateScreen({ initialTab }: { initialTab: AutomateTab }): VNode {
  const tr = t.value;
  const [fallbackTab, setFallbackTab] = useState<AutomateTab>(initialTab);

  useEffect(() => {
    setFallbackTab(initialTab);
  }, [initialTab]);

  const cloudRun = route.value === 'routines' ? cloudRunAddress(routeId.value, routeRest.value) : null;
  const visibleTabs = AUTOMATE_TABS.filter((item) => isOn(item.moduleId));
  const requestedTab = routeToTab(route.value) ?? fallbackTab;
  const activeTab: AutomateTab | null = visibleTabs.some((item) => item.id === requestedTab)
    ? requestedTab
    : visibleTabs[0]?.id ?? null;

  // The tabs are drawn inside each tab's own column: changing tab draws them again, so the focus a
  // tab had (a click, the arrows) goes to the same tab in the new column, never back to the page.
  const focusTab = useRef(false);
  useEffect(() => {
    if (!focusTab.current || activeTab === null) return;
    focusTab.current = false;
    document.getElementById(`bt-automate-tab-${activeTab}`)?.focus();
  }, [activeTab]);
  const selectTab = (nextId: AutomateTab) => {
    const next = visibleTabs.find((item) => item.id === nextId);
    if (!next) return;
    focusTab.current = !!(document.activeElement as HTMLElement | null)?.closest?.('.ds-col-views');
    setFallbackTab(next.id);
    go(next.route);
  };

  if (cloudRun && isOn('routines')) {
    return <CloudRun key={`${cloudRun.routineId}/${cloudRun.runId}`} {...cloudRun} />;
  }

  // No big header: «Automatizar» and the tabs live at the top of each tab's list column, which adds
  // its own Filtros and «···» beside the title.
  const head: AutomateHead = {
    title: tr('rail.automate'),
    views: visibleTabs.length > 0 && activeTab !== null
      ? {
          label: tr('automate.tabsLabel'),
          idPrefix: 'bt-automate-tab',
          panelPrefix: 'bt-automate-panel',
          value: activeTab,
          options: visibleTabs.map((item) => ({
            value: item.id,
            label: tr(item.labelKey),
            count: item.id === 'routines' ? attentionCounts.value.routines : item.id === 'flows' ? attentionCounts.value.flows : undefined,
          })),
          onChange: (v: string) => selectTab(v as AutomateTab),
        }
      : undefined,
  };

  return (
    <AutomateHeadContext.Provider value={head}>
      <div class="bt-automate-screen">
        <div class="bt-automate-body">
          {activeTab === null ? (
            <AutomatePage head={head}>
              <div class="bt-automate-off-wrap">
                <BannerBar tone="neutral" icon="automate">
                  {tr('builder.automate.off')}
                </BannerBar>
              </div>
            </AutomatePage>
          ) : (
            <div
              id={`bt-automate-panel-${activeTab}`}
              role="tabpanel"
              aria-labelledby={`bt-automate-tab-${activeTab}`}
              class="bt-automate-panel"
            >
              {activeTab === 'recipes' ? <Recipes /> : null}
              {activeTab === 'routines' ? <RoutinesScreen /> : null}
              {activeTab === 'flows' ? <FlowsScreen /> : null}
              {activeTab === 'skills' ? <Library /> : null}
            </div>
          )}
        </div>
      </div>
    </AutomateHeadContext.Provider>
  );
}
