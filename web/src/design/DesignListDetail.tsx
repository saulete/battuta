import type { VNode } from 'preact';
import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { DesignIcon } from './Icon.tsx';
import {
  ActionMenu,
  Button,
  Checkbox,
  ColumnHead,
  ColumnSearch,
  DetailHeader,
  FilterChip,
  GroupHead,
  GroupHeading,
  IconButton,
  ListRow,
  MasterDetail,
  ProjectAvatar,
  Sheet,
  StatusBadge,
  TypeLabel,
} from './primitives.tsx';

/**
 * The list-and-detail sample (`MasterDetail`) and its rows, moved out of DesignScreen so the
 * gallery screen keeps its size. The variants of the piece and of its rows are shown here too.
 */
export function DesignListDetail(): VNode {
  const tr = t.value;
  const [mdRow, setMdRow] = useState<'1' | '2'>('1');
  const [mdPane, setMdPane] = useState<'list' | 'detail'>('list');
  const [mdView, setMdView] = useState<string>('all');
  const [mdChip, setMdChip] = useState(true);
  const [mdSearch, setMdSearch] = useState('');
  const [navOpen, setNavOpen] = useState(false);

  return (
    <>
    <Sheet title={tr('design.mdTitle')} subtitle={tr('design.mdSub')} padded={false}>
      <div class="design-md">
        <MasterDetail
          listLabel={tr('design.mdListLabel')}
          pane={mdPane}
          onBack={() => setMdPane('list')}
          backLabel={tr('design.mdBack')}
          head={{
            // The common column head: title, count and actions; views as underlined tabs; tools; chips.
            title: tr('deliverables.title'),
            level: 2,
            count: 2,
            actions: <IconButton icon="search" label={tr('rail.search')} onClick={() => {}} />,
            views: {
              label: tr('deliverables.filterLabel'),
              value: mdView,
              options: [
                { value: 'all', label: tr('deliverables.filter.all') },
                { value: 'session', label: tr('deliverables.filter.session') },
                { value: 'routine', label: tr('deliverables.filter.routine') },
              ],
              onChange: setMdView,
            },
            // The tools row: the search takes what is left, then the create button.
            tools: (
              <>
                <ColumnSearch value={mdSearch} placeholder={tr('recipes.search')} onInput={setMdSearch} />
                <Button variant="primary" size="sm" ai>{tr('recipes.new')}</Button>
              </>
            ),
            chips: mdChip ? (
              <FilterChip
                label={tr('deliverables.kind.document')}
                removeLabel={tr('deliverables.chipRemove', { name: tr('deliverables.kind.document') })}
                onRemove={() => setMdChip(false)}
              />
            ) : undefined,
          }}
          list={
            <>
              <GroupHead
                leading={<ProjectAvatar name={tr('design.mdGroup')} />}
                label={tr('design.mdGroup')}
                count={2}
                pressed={false}
                onClick={() => {}}
              />
              <GroupHeading level={3} label={tr('design.mdGroup')} dot="amber" count={2} info={tr('design.mdBody')} infoLabel={tr('automate.groupInfo', { name: tr('design.mdGroup') })} />
              {(['1', '2'] as const).map((n) => (
                <ListRow
                  key={n}
                  selected={mdRow === n}
                  leading={<DesignIcon name="clock" size={15} />}
                  title={tr(n === '1' ? 'design.sampleRowTitle' : 'design.sampleRowTitle2')}
                  subtitle={tr(n === '1' ? 'design.sampleRowSub' : 'design.sampleRowSub2')}
                  meta={n === '1' ? '07:00' : '09:30'}
                  onClick={() => { setMdRow(n); setMdPane('detail'); }}
                />
              ))}
            </>
          }
          detail={
            <>
              <DetailHeader
                title={tr(mdRow === '1' ? 'design.sampleRowTitle' : 'design.sampleRowTitle2')}
                meta={<TypeLabel>{tr('inbox.type.routine')}</TypeLabel>}
                actions={
                  <>
                    <Button variant="primary" size="sm" icon="play">{tr('design.mdRun')}</Button>
                    <ActionMenu
                      label={tr('reader.more')}
                      items={[
                        { label: tr('design.iconOpen'), icon: 'external', onClick: () => {} },
                        { label: tr('deliverables.remove'), icon: 'trash', danger: true, sep: true, onClick: () => {} },
                      ]}
                    />
                  </>
                }
              />
              <p class="ds-ui">{tr('design.mdBody')}</p>
            </>
          }
        />
      </div>
    </Sheet>
    <Sheet title={tr('design.mdNavTitle')} subtitle={tr('design.mdNavSub')} padded={false}>
      <div class="design-md">
        <MasterDetail
          variant="nav"
          listLabel={tr('design.mdNavLabel')}
          pane={navOpen ? 'detail' : 'list'}
          nav={{
            label: tr('design.mdNavLabel'),
            children: (
              <div class="design-md-nav-col">
                <ColumnHead title={tr('design.mdNavLabel')} level={2} />
                <div class="design-md-nav-list">
                  {/* The band of a group inside a column that already has its own side inset. */}
                  <GroupHeading label={tr('design.mdNavGroup')} flush />
                  {(['1', '2'] as const).map((n) => (
                    <ListRow
                      key={n}
                      selected={n === '1'}
                      title={tr(n === '1' ? 'design.mdNavFolder1' : 'design.mdNavFolder2')}
                      meta={n === '1' ? '12' : undefined}
                      onClick={() => {}}
                    />
                  ))}
                </div>
              </div>
            ),
          }}
          list={
            <div class="design-md-work-list">
              {(['1', '2'] as const).map((n) => (
                <ListRow
                  key={n}
                  layout="line"
                  check={<Checkbox checked={n === '1'} readOnly aria-label={tr(n === '1' ? 'design.sampleRowTitle' : 'design.sampleRowTitle2')} />}
                  title={tr(n === '1' ? 'design.sampleRowTitle' : 'design.sampleRowTitle2')}
                  subtitle={
                    <>
                      <StatusBadge tone="accent">{tr('inbox.type.routine')}</StatusBadge>
                      <span>{tr(n === '1' ? 'design.sampleRowSub' : 'design.sampleRowSub2')}</span>
                      <span class="ds-meta"> — {tr('design.mdBody')}</span>
                    </>
                  }
                  meta={n === '1' ? '10:42' : '09:15'}
                  onClick={() => setNavOpen(true)}
                />
              ))}
            </div>
          }
          detail={
            <div class="design-md-work-list">
              <div>
                <Button variant="ghost" size="sm" icon="chevron-left" class="ds-md-back-target" onClick={() => setNavOpen(false)}>
                  {tr('design.mdNavFolder1')}
                </Button>
              </div>
              <DetailHeader
                title={tr('design.sampleRowTitle')}
                meta={<TypeLabel>{tr('inbox.type.routine')}</TypeLabel>}
              />
              <p class="ds-ui">{tr('design.mdBody')}</p>
            </div>
          }
        />
      </div>
    </Sheet>
    </>
  );
}
