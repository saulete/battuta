import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t } from '../store.ts';
import { Button } from './buttons.tsx';
import { ColumnSearch } from './column.tsx';
import { Page } from './page.tsx';
import { ProjectAvatar } from './rows.tsx';
import { Sheet } from './sheets.tsx';
import { SegmentedControl } from './tabs.tsx';
import { DesignSegmentedPhone } from './DesignSegmentedPhone.tsx';

/** A real Page in its 420 px frame, with the wide/narrow selector the piece has to show. */
export function DesignPage(): VNode {
  const tr = t.value;
  const [pending, setPending] = useState<string>('summary');
  const [kind, setKind] = useState<'all' | 'open'>('all');
  const [width, setWidth] = useState<'wide' | 'narrow'>('wide');
  const [layout, setLayout] = useState<'page' | 'aside'>('page');
  const [search, setSearch] = useState('');
  return (
    <Sheet padded={false}>
      <div class="design-ficha">
        <p class="design-ficha-label">{tr('design.pageTitle')}</p>
        <p class="design-ficha-sub">{tr('design.pageSub')}</p>
        <div class="design-row-wrap">
          <SegmentedControl
            label={tr('design.pageSampleLayout')}
            value={layout}
            onChange={setLayout}
            options={[
              { value: 'page', label: tr('design.pageSamplePage') },
              { value: 'aside', label: tr('design.pageSampleAside') },
            ]}
          />
          <SegmentedControl
            label={tr('design.pageSampleWidth')}
            value={width}
            onChange={setWidth}
            options={[
              { value: 'wide', label: tr('design.pageSampleWide') },
              { value: 'narrow', label: tr('design.pageSampleNarrow') },
            ]}
          />
        </div>
        <div class="design-page-frame">
          <Page
            title={tr('design.pageSampleTitle')}
            subtitle={tr('design.pageSampleSub')}
            leading={<ProjectAvatar name="tienda" />}
            actions={<Button variant="primary" icon="plus">{tr('design.pageSampleAction')}</Button>}
            views={{
              label: tr('design.pageSampleViews'),
              value: pending,
              onChange: setPending,
              options: [
                { value: 'summary', label: tr('design.pageSampleViewSummary') },
                { value: 'sessions', label: tr('design.pageSampleViewSessions') },
                { value: 'files', label: tr('design.pageSampleViewFiles') },
              ],
            }}
            tools={
              <>
                <ColumnSearch value={search} placeholder={tr('design.pageSampleSearch')} onInput={setSearch} />
                <SegmentedControl
                  label={tr('design.pageSampleViews')}
                  value={kind}
                  onChange={setKind}
                  options={[
                    { value: 'all', label: tr('design.pageSampleAll') },
                    { value: 'open', label: tr('design.pageSampleOpen') },
                  ]}
                />
              </>
            }
            width={layout === 'aside' ? 'narrow' : width}
            back={layout === 'aside' ? { label: tr('design.pageSampleBack'), href: '#/design' } : undefined}
            aside={layout === 'aside' ? {
              label: tr('design.pageSampleAsideLabel'),
              actions: <Button variant="primary">{tr('design.pageSampleAsideAction')}</Button>,
              foldLabel: tr('design.pageSampleFold'),
              children: (
                <Sheet title={tr('design.pageSampleAsideTitle')} elevated={false}>
                  <p class="ds-ui">{tr('design.pageSampleBody')}</p>
                </Sheet>
              ),
            } : undefined}
          >
            <Sheet title={tr('design.pageSampleSheet')} elevated={false}>
              <p class="ds-ui">{tr('design.pageSampleBody')}</p>
            </Sheet>
          </Page>
        </div>
        <p class="design-ficha-sub">{tr('design.pageSampleAlign')}</p>
        <DesignSegmentedPhone />
      </div>
    </Sheet>
  );
}
