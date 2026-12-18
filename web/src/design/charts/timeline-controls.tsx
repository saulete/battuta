import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { Button, IconButton } from '../buttons.tsx';
import { Field, Input, Select } from '../fields.tsx';
import { SegmentedControl } from '../tabs.tsx';
import type { TimelineLane, TimelineLevel } from './timeline-layout.ts';
import type { TimelineNavTexts, TimelineTexts } from './timeline-texts.ts';
import './timeline-nav.css';

export interface TimelineBarProps {
  /** The window in sight, written («1 ene 2025 – 31 dic 2025»). */
  range: string;
  texts: TimelineTexts;
  level: TimelineLevel;
  canBack: boolean;
  canForward: boolean;
  canZoomOut: boolean;
  canAll: boolean;
  onLevel: (level: TimelineLevel) => void;
  onPan: (dir: 1 | -1) => void;
  onZoom: (factor: number) => void;
  onAll: () => void;
}

/**
 * Above the drawing: the window in sight between the period before and after, the levels (years,
 * months, days) and the zoom. The levels and the periods only with their words (`texts.nav`).
 */
export function TimelineBar(p: TimelineBarProps): VNode {
  const nav = p.texts.nav;
  return (
    <div class="ds-tl-bar">
      <span class="ds-tl-range">
        {nav ? <IconButton icon="chevron-left" size="sm" label={nav.previous} onClick={() => p.onPan(-1)} disabled={!p.canBack} /> : null}
        <span class="ds-meta ds-tnum">{p.range}</span>
        {nav ? <IconButton icon="chevron-right" size="sm" label={nav.next} onClick={() => p.onPan(1)} disabled={!p.canForward} /> : null}
      </span>
      <span class="ds-tl-zoom">
        {nav ? (
          <SegmentedControl<TimelineLevel>
            size="sm"
            phone="segments"
            label={nav.level}
            value={p.level}
            onChange={p.onLevel}
            options={[{ value: 'year', label: nav.years }, { value: 'month', label: nav.months }, { value: 'day', label: nav.days }]}
          />
        ) : null}
        <Button variant="ghost" size="sm" icon="plus" onClick={() => p.onZoom(0.5)}>{p.texts.zoomIn}</Button>
        <Button variant="ghost" size="sm" icon="minus" onClick={() => p.onZoom(2)} disabled={!p.canZoomOut}>{p.texts.zoomOut}</Button>
        <Button variant="ghost" size="sm" onClick={p.onAll} disabled={!p.canAll}>{p.texts.all}</Button>
      </span>
    </div>
  );
}

export interface TimelineToolsProps {
  nav: TimelineNavTexts;
  entities: readonly { id: string; label: string }[];
  entity: string;
  onEntity: (id: string) => void;
  lanes: readonly TimelineLane[];
  lane: string;
  onLane: (id: string) => void;
  /** «Ir a» a date as written; whether it was one. */
  onGoTo: (text: string) => boolean;
}

/** «Ir a» a date, and the filters by entity (when the facts name any) and by lane (when there are two or more). */
export function TimelineTools(p: TimelineToolsProps): VNode {
  const { nav } = p;
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const submit = (e: Event) => {
    e.preventDefault();
    setBad(!p.onGoTo(text));
  };
  return (
    <div class="ds-tl-tools">
      <form class="ds-tl-goto" onSubmit={submit}>
        <Field label={nav.goTo} error={bad ? nav.goToBad : undefined} class="ds-tl-goto-field">
          <Input
            size="sm"
            value={text}
            placeholder={nav.goToHint}
            autocomplete="off"
            onInput={(e) => { setText((e.currentTarget as HTMLInputElement).value); if (bad) setBad(false); }}
          />
        </Field>
        <Button size="sm" type="submit">{nav.goToButton}</Button>
      </form>
      {p.entities.length ? (
        <Field label={nav.entity} class="ds-tl-filter">
          <Select size="sm" value={p.entity} onChange={(e) => p.onEntity((e.currentTarget as HTMLSelectElement).value)}>
            <option value="">{nav.allEntities}</option>
            {p.entities.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </Select>
        </Field>
      ) : null}
      {p.lanes.length > 1 ? (
        <Field label={nav.lane} class="ds-tl-filter">
          <Select size="sm" value={p.lane} onChange={(e) => p.onLane((e.currentTarget as HTMLSelectElement).value)}>
            <option value="">{nav.allLanes}</option>
            {p.lanes.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
          </Select>
        </Field>
      ) : null}
    </div>
  );
}
