import { useId } from 'preact/hooks';
import type { Ref, VNode } from 'preact';
import { IconButton } from '../buttons.tsx';
import { formatDay, formatHour, formatWhen, type Moment } from './time.ts';
import type { TimelineEvent, TimelineLane } from './timeline-layout.ts';
import type { TimelineNavTexts, TimelineTexts } from './timeline-texts.ts';

export interface DetailFact {
  e: TimelineEvent;
  m: Moment;
}

export interface TimelineDetailProps {
  /** The fact, or the facts of one day in one lane, in order of time. */
  facts: readonly DetailFact[];
  lanes: readonly TimelineLane[];
  zone: string;
  lang: string;
  texts: TimelineTexts;
  nav: TimelineNavTexts;
  onClose: () => void;
  /** Its heading, which takes the focus when it opens. */
  headRef: Ref<HTMLHeadingElement>;
}

/** Only a web address is a link: what a session wrote may be anything else. */
const webLink = (url: string | undefined) => (url && /^https?:\/\//i.test(url.trim()) ? url.trim() : null);

/**
 * What a fact says, under the chart: its date, its title, its line, who it is about and where it comes
 * from, and whether it is disputed or not reviewed yet. Esc or its button closes it.
 */
export function TimelineDetail({ facts, lanes, zone, lang, texts, nav, onClose, headRef }: TimelineDetailProps): VNode | null {
  const id = useId();
  const first = facts[0];
  if (!first) return null;
  const day = facts.length > 1;
  const when = day ? formatDay(first.m, zone, lang) : formatWhen(first.m, zone, lang);
  const laneOf = (e: TimelineEvent) => lanes.find((l) => l.id === e.lane)?.label ?? '';
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };
  return (
    <section class="ds-tl-detail" aria-label={`${nav.detail} · ${when}`} onKeyDown={onKeyDown}>
      <div class="ds-tl-detail-head">
        <h4 id={id} ref={headRef} tabIndex={-1} class="ds-tl-detail-when ds-tnum">
          {when}
          {day ? <span class="ds-meta">{` · ${nav.sameDay(facts.length)}`}</span> : null}
        </h4>
        <IconButton icon="close" size="sm" label={nav.close} onClick={onClose} />
      </div>
      <ul class="ds-tl-detail-facts">
        {facts.map(({ e, m }) => {
          const url = webLink(e.source?.url);
          return (
            <li key={e.id} class="ds-tl-detail-fact">
              <p class="ds-tl-detail-title">
                {e.title}
                {e.disputed ? <span class="ds-tl-tag">{texts.disputed}</span> : null}
                {e.unreviewed && texts.unreviewed ? <span class="ds-tl-tag ds-tl-tag--unreviewed">{texts.unreviewed}</span> : null}
              </p>
              <p class="ds-meta">{laneOf(e)}{day && m.hasTime ? ` · ${formatHour(m.start, zone, lang)}` : ''}</p>
              {e.detail ? <p class="ds-tl-detail-text">{e.detail}</p> : null}
              {e.entities?.length ? (
                <p class="ds-tl-detail-text"><span class="ds-meta">{`${nav.entities}: `}</span>{e.entities.map((x) => x.label).join(', ')}</p>
              ) : null}
              {e.source ? (
                <p class="ds-tl-detail-text">
                  <span class="ds-meta">{`${nav.source}: `}</span>
                  {url ? <a href={url} target="_blank" rel="noopener noreferrer">{e.source.label}<span class="sr-only">{` (${nav.newTab})`}</span></a> : e.source.label}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
