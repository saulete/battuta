import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { ChartFrame, ChartGrid } from './chart-frame.tsx';
import { FilterBar } from './filter-bar.tsx';
import { TimelineChart, timelineTable, type TimelineEvent } from './charts/timeline.tsx';
import { NetworkChart, networkTable, type NetEdge, type NetNode, type NodeKind } from './charts/network.tsx';
import { PeriodChart, periodTable, type Milestone, type Period, type PeriodSelection } from './charts/periods.tsx';

/** Its translator: the gallery passes the page's; a test or a check, one of its own. */
export type StoryT = (key: Key, vars?: Record<string, string | number>) => string;

/**
 * When each sample fact happened, in the order of `design.story.tlEvents`; lanes in `tlLanes`' order.
 * `who`: the ids of `PEOPLE` it is about; `src`: its source, in `tlSources`' order. The four facts of
 * 2 April 2025 make one mark with their count; the last one, found by a session, is not reviewed yet.
 */
const FACTS: { lane: number; when: string; disputed?: boolean; unreviewed?: boolean; who?: string[]; src?: number }[] = [
  { lane: 0, when: '2025-01-20', who: ['apm'], src: 0 },
  { lane: 0, when: '2025-02', who: ['apm'], src: 0 },
  { lane: 0, when: '2025-03-18', who: ['apm', 'ps'], src: 0 },
  { lane: 0, when: '2025-04-02T12:17', who: ['apm'], src: 1 },
  { lane: 0, when: '2025-04-02T12:28:20', who: ['apm', 'ps'], src: 1 },
  { lane: 0, when: '2025-04-02T12:36', who: ['apm', 'ps', 'pablo'], src: 1 },
  { lane: 0, when: '2025-04-02T13:23', who: ['apm'], src: 1 },
  { lane: 0, when: '2025-04-15', who: ['apm', 'ps'], src: 0 },
  { lane: 1, when: '2018', disputed: true, who: ['pablo', 'lusitana'], src: 5 },
  { lane: 1, when: '2020-06-30', who: ['pablo', 'lusitana'], src: 2 },
  { lane: 1, when: '2021-03', who: ['pablo', 'apm'], src: 2 },
  { lane: 1, when: '2026-11-04', who: ['andres', 'ps'], src: 2 },
  { lane: 2, when: '2024-09-10', who: ['ps'] },
  { lane: 2, when: '2024-11', who: ['ps'] },
  { lane: 2, when: '2025-02-14', who: ['valcarcel', 'nave'], src: 3 },
  { lane: 2, when: '2025-05-06', who: ['nave', 'ps', 'valcarcel'], src: 3 },
  { lane: 2, when: '2026-08-19', who: ['nave'], src: 3 },
  { lane: 3, when: '2025-05-12', who: ['frio', 'apm'], src: 4 },
  { lane: 3, when: '2026-02-03', who: ['frio'], src: 4 },
  { lane: 4, when: '2025-10-09', disputed: true, who: ['pablo'], src: 5 },
  { lane: 4, when: '2026-09-22T09:00:00Z' },
  { lane: 4, when: '2026-10-14T18:40:00+02:00' },
  { lane: 4, when: '2026-11-20', who: ['ps'] },
  { lane: 4, when: '2026-12-02', unreviewed: true, who: ['apm'], src: 1 },
];
const LANE_IDS = ['award', 'companies', 'assets', 'court', 'inquiry'];
/** Made-up addresses for the sample's sources: `example.org` is kept for examples. */
const SOURCE_URLS = ['https://example.org/perfil', 'https://example.org/acta', 'https://example.org/registro', 'https://example.org/catastro', 'https://example.org/auto', 'https://example.org/diario'];
/** The sample's today: fixed, so the gallery looks the same any day it is opened. */
const TODAY = '2026-12-15';

/** The sample network: names made up, the same in every language; their parts in `netSubs`. */
const PEOPLE: [string, string, NodeKind][] = [
  ['ps', 'Puerto Seco Muestra', 'org'], ['marina', 'Marina Ejemplo', 'person'], ['andres', 'Andrés Muestra', 'person'],
  ['nordica', 'Nórdica Ejemplo', 'org'], ['valcarcel', 'Valcárcel Patrimonial', 'org'], ['lusitana', 'Lusitana Ejemplo', 'org'],
  ['lucia', 'Lucía Valcárcel', 'person'], ['pablo', 'Pablo Ficticio', 'person'], ['tomas', 'Tomás Ejemplar', 'person'],
  ['apm', 'Autoridad Portuaria', 'org'], ['ute', 'Terminales Inventadas UTE', 'org'], ['frio', 'Frío Ejemplo Iberia', 'org'],
  ['nave', 'Nave 14', 'asset'], ['buque', 'Nordlys Ejemplo', 'asset'], ['puerto', 'Puerto de Muestra', 'place'],
];
/** Who, whom and the type; what it says in `netRels`, in this order. */
const TIES: [string, string, string, boolean?][] = [
  ['marina', 'ps', 'post'], ['andres', 'ps', 'post'], ['nordica', 'ps', 'owner'], ['apm', 'ps', 'contract'],
  ['ps', 'nave', 'contract'], ['marina', 'nordica', 'owner'], ['lucia', 'marina', 'family'], ['lucia', 'valcarcel', 'post'],
  ['valcarcel', 'nave', 'owner'], ['nordica', 'buque', 'owner'], ['pablo', 'apm', 'post'], ['tomas', 'apm', 'post'],
  ['pablo', 'lusitana', 'owner', true], ['marina', 'lusitana', 'owner'], ['frio', 'apm', 'contract'], ['ute', 'apm', 'contract'],
  ['apm', 'puerto', 'place'], ['buque', 'puerto', 'place'],
];
const TYPE_IDS = ['post', 'owner', 'contract', 'family', 'place'];

/** The sample life: lane, from, to (`null` while it lasts) and what is disputed; titles in `pcPeriods`. */
const STAGES: [number, string, string | null, { disputed?: boolean; until?: string }?][] = [
  [0, '1997-09', '2002-06'], [0, '2003-09', '2004-06'], [1, '2004-07', '2009-02'], [2, '2009-03', null],
  [2, '2012', '2018', { until: '2020' }], [2, '2016-05', null], [3, '2011', '2013'], [3, '2014', '2021'],
  [3, '2019', '2019-04', { disputed: true }], [3, '2021-10', '2025-03'], [3, '2024-06', null],
  [4, '1979', '2004'], [4, '2004', '2009'], [4, '2009', null],
];
/** Its milestones; the featured ones are written first when two share a place. Titles in `pcMilestones`. */
const EVENTS: [string, boolean?, boolean?][] = [
  ['1979-05-14', true], ['2009-03-02', true], ['2022-06', true], ['2025-02'], ['2025-04', true], ['2025-06'], ['2026-04', false, true],
];
const STAGE_LANES = ['edu', 'work', 'own', 'posts', 'home'];

/** The story pieces with made-up data: a timeline, a network and a life line. */
export function StorySamples({ tr, lang }: { tr: StoryT; lang: string }): VNode {
  const lanes = tr('design.story.tlLanes').split('|').map((label, i) => ({ id: LANE_IDS[i]!, label }));
  const titles = tr('design.story.tlEvents').split('|');
  const sources = tr('design.story.tlSources').split('|');
  const who = new Map(PEOPLE.map(([id, label]) => [id, label]));
  const events: TimelineEvent[] = FACTS.map((f, i) => ({
    id: `f${i + 1}`, lane: LANE_IDS[f.lane]!, title: titles[i] ?? '', when: f.when, disputed: f.disputed, unreviewed: f.unreviewed,
    entities: f.who?.map((id) => ({ id, label: who.get(id) ?? id })),
    source: f.src === undefined ? undefined : { label: sources[f.src] ?? '', url: SOURCE_URLS[f.src] },
  }));
  const [show, setShow] = useState('all');
  const [chosen, setChosen] = useState<string | null>(null);
  const visible = show === 'all' ? null : new Set(events.filter((e) => (show === 'disputed' ? e.disputed : e.when.includes('T'))).map((e) => e.id));
  const name = (id: string | null) => events.find((e) => e.id === id)?.title;
  const columns = [tr('design.story.colDate'), tr('design.story.colLane'), tr('design.story.colFact'), tr('design.story.colState')];
  const subs = tr('design.story.netSubs').split('|');
  const rels = tr('design.story.netRels').split('|');
  const nodes: NetNode[] = PEOPLE.map(([id, label, kind], i) => ({ id, label, kind, sub: subs[i] }));
  const ties: NetEdge[] = TIES.map(([from, to, type, disputed], i) => ({ id: `r${i + 1}`, from, to, type, label: rels[i], disputed }));
  const types = tr('design.story.netTypes').split('|').map((label, i) => ({ id: TYPE_IDS[i]!, label }));
  const [node, setNode] = useState<string | null>(null);
  const pcLanes = tr('design.story.pcLanes').split('|').map((label, i) => ({ id: STAGE_LANES[i]!, label }));
  const stageTitles = tr('design.story.pcPeriods').split('|');
  const stages: Period[] = STAGES.map(([lane, from, to, extra], i) => ({ id: `s${i + 1}`, lane: STAGE_LANES[lane]!, title: stageTitles[i] ?? '', from, to, disputed: extra?.disputed, disputedUntil: extra?.until }));
  const marks = tr('design.story.pcMilestones').split('|');
  const lifeEvents: Milestone[] = EVENTS.map(([date, featured, disputed], i) => ({ id: `h${i + 1}`, date, title: marks[i] ?? '', featured, disputed }));
  const [stage, setStage] = useState<PeriodSelection | null>(null);
  const stageName = stage ? (stage.kind === 'period' ? stages.find((x) => x.id === stage.id)?.title : lifeEvents.find((x) => x.id === stage.id)?.title) : null;
  const count = (n: number) => tr(n === 1 ? 'design.story.relations_one' : 'design.story.relations_other', { n });
  return (
    <div class="design-stack">
      <FilterBar
        label={tr('design.story.show')}
        filters={[{
          id: 'show', label: tr('design.story.show'), value: show, onChange: setShow,
          options: [
            { value: 'all', label: tr('design.story.showAll') },
            { value: 'disputed', label: tr('design.story.showDisputed') },
            { value: 'timed', label: tr('design.story.showTimed') },
          ],
        }]}
      />
      <ChartGrid>
        <ChartFrame
          title={tr('design.story.tlTitle')}
          subtitle={tr('design.story.tlSub')}
          note={<>{tr('design.story.tlNote')} {chosen ? tr('design.story.chosen', { name: name(chosen) ?? '' }) : tr('design.story.noneChosen')}</>}
          table={timelineTable({ events, lanes, timeZone: 'Europe/Madrid', lang, visible, columns, disputed: tr('design.story.disputed'), unreviewed: tr('design.story.unreviewed') })}
          tableLabels={{ show: tr('design.story.showTable'), hide: tr('design.story.showChart') }}
        >
          <TimelineChart
            label={tr('design.story.tlLabel')}
            lanes={lanes}
            events={events}
            timeZone="Europe/Madrid"
            lang={lang}
            visible={visible}
            selected={chosen}
            onSelect={setChosen}
            window={['2024-06', '2026-12']}
            texts={{
              zoomIn: tr('design.story.zoomIn'),
              zoomOut: tr('design.story.zoomOut'),
              all: tr('design.story.all'),
              disputed: tr('design.story.disputed'),
              more: (n) => tr(n === 1 ? 'design.story.more_one' : 'design.story.more_other', { n }),
              badZone: (zone) => tr('design.story.badZone', { zone }),
              keys: tr('design.story.tlKeys'),
              empty: tr('design.story.tlEmpty'),
              unreviewed: tr('design.story.unreviewed'),
              nav: {
                level: tr('design.story.level'),
                years: tr('design.story.years'),
                months: tr('design.story.months'),
                days: tr('design.story.days'),
                previous: tr('design.story.previous'),
                next: tr('design.story.next'),
                goTo: tr('design.story.goTo'),
                goToHint: tr('design.story.goToHint'),
                goToButton: tr('design.story.goToButton'),
                goToBad: tr('design.story.goToBad'),
                entity: tr('design.story.entity'),
                allEntities: tr('design.story.allEntities'),
                lane: tr('design.story.lane'),
                allLanes: tr('design.story.allLanes'),
                detail: tr('design.story.detail'),
                close: tr('design.story.close'),
                entities: tr('design.story.entities'),
                source: tr('design.story.source'),
                newTab: tr('design.story.newTab'),
                sameDay: (n) => tr(n === 1 ? 'design.story.sameDay_one' : 'design.story.sameDay_other', { n }),
              },
            }}
          />
        </ChartFrame>
        <ChartFrame
          title={tr('design.story.netTitle')}
          subtitle={tr('design.story.netSub')}
          note={<>{tr('design.story.netNote')} {node ? tr('design.story.chosen', { name: nodes.find((n) => n.id === node)?.label ?? '' }) : ''}</>}
          table={networkTable({ nodes, edges: ties, types, columns: [tr('design.story.colFrom'), tr('design.story.colRelation'), tr('design.story.colTo'), tr('design.story.colState')], disputed: tr('design.story.disputedF') })}
          tableLabels={{ show: tr('design.story.showTable'), hide: tr('design.story.showChart') }}
        >
          <NetworkChart
            label={tr('design.story.netLabel')}
            nodes={nodes}
            edges={ties}
            types={types}
            center="ps"
            selected={node}
            onSelect={setNode}
            texts={{
              kinds: { person: tr('design.story.kindPerson'), org: tr('design.story.kindOrg'), asset: tr('design.story.kindAsset'), place: tr('design.story.kindPlace') },
              disputed: tr('design.story.disputedF'),
              relation: tr('design.story.relation'),
              relations: count,
              shown: (n, total) => tr('design.story.netShown', { n, total }),
              showMore: (n) => tr('design.story.netMore', { n }),
              others: tr('design.story.netOthers'),
              keys: tr('design.story.netKeys'),
              empty: tr('design.story.netEmpty'),
            }}
          />
        </ChartFrame>
        <ChartFrame
          title={tr('design.story.pcTitle')}
          subtitle={tr('design.story.pcSub')}
          note={<>{tr('design.story.pcNote')} {stageName ? tr('design.story.chosen', { name: stageName }) : ''}</>}
          table={periodTable({
            lanes: pcLanes, periods: stages, milestones: lifeEvents, today: TODAY, lang, todayText: tr('design.story.today'),
            columns: [tr('design.story.colLane'), tr('design.story.colWhat'), tr('design.story.colFromDate'), tr('design.story.colToDate'), tr('design.story.colState')],
            milestonesLabel: tr('design.story.milestones'), disputed: tr('design.story.disputed'),
          })}
          tableLabels={{ show: tr('design.story.showTable'), hide: tr('design.story.showChart') }}
        >
          <PeriodChart
            label={tr('design.story.pcLabel')}
            lanes={pcLanes}
            periods={stages}
            milestones={lifeEvents}
            today={TODAY}
            birth="1979-05-14"
            lang={lang}
            selected={stage}
            onSelect={setStage}
            texts={{
              today: tr('design.story.today'),
              age: (n) => tr(n === 1 ? 'design.story.age_one' : 'design.story.age_other', { n }),
              milestones: tr('design.story.milestones'),
              disputed: tr('design.story.disputed'),
              more: (n) => tr(n === 1 ? 'design.story.pcMore_one' : 'design.story.pcMore_other', { n }),
              keys: tr('design.story.pcKeys'),
              empty: tr('design.story.pcEmpty'),
            }}
          />
        </ChartFrame>
      </ChartGrid>
    </div>
  );
}
