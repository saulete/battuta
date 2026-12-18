import type { VNode } from 'preact';
import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button, ClosableTabs, InfoTip, ListColumn, ListRow, Sheet } from './primitives.tsx';

/**
 * The pieces the design system already had and the gallery did not show: the list column with its
 * head, the tabs that close, the ⓘ and the tooltip layer. They are samples, not new pieces.
 */
export function DesignExisting(): VNode {
  const tr = t.value;
  const rows = [1, 2];
  // The keys, not the words: a language change relabels the tabs, it does not keep the old words.
  const [keys, setKeys] = useState(['one', 'two']);
  const [tab, setTab] = useState<string | null>('one');
  const tabs = keys.map((key) => ({
    key,
    name: tr(key === 'one' ? 'design.existingTabOne' : 'design.existingTabTwo'),
    closeLabel: tr('common.close'),
  }));
  const close = (key: string) => {
    const left = keys.filter((x) => x !== key);
    setKeys(left);
    if (tab === key) setTab(left[0] ?? null);
  };
  return (
    <Sheet title={tr('design.existingTitle')} subtitle={tr('design.existingSub')}>
      <div class="design-existing">
        <div class="design-existing-block">
          <h3 class="design-scale-head">{tr('design.existingColumn')}</h3>
          <ListColumn
            as="div"
            class="design-existing-column"
            label={tr('design.existingColumnTitle')}
            head={{ level: 2, title: tr('design.existingColumnTitle'), count: 2 }}
          >
            {rows.map((n) => (
              <ListRow key={n} title={tr('design.scaleSample')} subtitle={tr('design.scaleSample')} onClick={() => {}} />
            ))}
          </ListColumn>
          <p class="ds-meta">
            <code>{'ColumnHead'}</code> · <code>{'ListColumn'}</code>
          </p>
        </div>
        <div class="design-existing-block">
          <h3 class="design-scale-head">{tr('design.existingTabs')}</h3>
          <ClosableTabs
            label={tr('design.existingTabs')}
            keysHint={tr('design.existingTabsHint')}
            tabs={tabs}
            active={tab}
            tabId={(key) => `design-existing-tab-${key}`}
            controls={(key) => `design-existing-panel-${key}`}
            onOpen={setTab}
            onClose={close}
          />
          {tabs.map((x) => (
            <div
              key={x.key}
              id={`design-existing-panel-${x.key}`}
              role="tabpanel"
              aria-labelledby={`design-existing-tab-${x.key}`}
              class="design-existing-panel ds-meta"
              hidden={tab !== x.key}
            >
              {tr('design.scaleSample')}
            </div>
          ))}
          <div class="design-existing-info">
            <InfoTip label={tr('design.existingInfo')} text={tr('design.existingInfoText')} />
            <span class="ds-meta">{tr('design.existingInfo')}</span>
          </div>
          <Button size="sm" tip={tr('design.existingTooltipText')}>{tr('design.existingTooltipTrigger')}</Button>
          <p class="ds-meta">
            {tr('design.existingTooltip')} <code>{'TooltipLayer'}</code>
          </p>
        </div>
      </div>
    </Sheet>
  );
}
