import { useCallback, useEffect, useId, useRef, useState } from 'preact/hooks';
import { Input } from './fields.tsx';
import type { ComponentChildren, RefObject, VNode } from 'preact';
import { DesignIcon, type IconName } from './Icon.tsx';
import type { Tone } from './tone.ts';
import { PageTabs, type PageTabsProps } from './tabs.tsx';
import { useEscDismiss } from './dismiss.ts';
import { useFloating } from './floating.ts';
import { TipText } from './tooltip.tsx';

export interface ColumnHeadProps {
  /** The column's name («Bandeja», «Entregables», «Automatizar»): the screen's heading. */
  title?: ComponentChildren;
  /** 1 by default: the column's title is its screen's heading. */
  level?: 1 | 2;
  /** How many, small, after the title. */
  count?: number;
  /** At the right of the title: the column's own actions, small. */
  actions?: ComponentChildren;
  /** The column's views, as underlined tabs (never pills). */
  views?: PageTabsProps<string>;
  /** A row of tools under the views: the search (ColumnSearch), then the create button. */
  tools?: ComponentChildren;
  /** The filters that are on (FilterChip): the row is only drawn with some. */
  chips?: ComponentChildren;
  /** Notices about the list (a filter by routine, a failed refresh). */
  notices?: ComponentChildren;
  /** One more class, for what the screen needs of this head (hiding it on a phone). */
  class?: string;
}

/**
 * The top of a list column, the same in Bandeja, Entregables and Automatizar: title with its count
 * and actions; the views as underlined tabs; an optional row of tools; the filters on, if any.
 */
export function ColumnHead({ title, level = 1, count, actions, views, tools, chips, notices, class: cls }: ColumnHeadProps): VNode {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <header class={['ds-col-head', cls ?? ''].filter(Boolean).join(' ')}>
      {title || actions ? (
        <div class="ds-col-title-row">
          {title ? (
            <Heading class="ds-col-title">
              <span>{title}</span>
              {count !== undefined && count > 0 ? <span class="ds-col-count ds-tnum">{count}</span> : null}
            </Heading>
          ) : <span />}
          {actions ? <div class="ds-col-actions">{actions}</div> : null}
        </div>
      ) : null}
      {views ? <PageTabs {...views} class={['ds-col-views', views.class ?? ''].filter(Boolean).join(' ')} /> : null}
      {tools ? <div class="ds-col-tools">{tools}</div> : null}
      {chips ? <div class="ds-col-chips">{chips}</div> : null}
      {notices ? <div class="ds-col-notices">{notices}</div> : null}
    </header>
  );
}

export interface ColumnSearchProps {
  value: string;
  /** What it searches («Buscar en Recetas»): also its accessible name. */
  placeholder: string;
  onInput: (value: string) => void;
  /** To give it the focus (back from another view of the column). */
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Its own keys (Esc, the arrows, Intro), when the column moves through what it finds. */
  onKeyDown?: (e: KeyboardEvent) => void;
  /** One more class, to find it. */
  class?: string;
}

/** The search of a column's tools row: it takes what the row leaves beside the create button. */
export function ColumnSearch({ value, placeholder, onInput, inputRef, onKeyDown, class: cls }: ColumnSearchProps): VNode {
  return (
    <Input
      ref={inputRef}
      class={['ds-col-search', cls ?? ''].filter(Boolean).join(' ')}
      onKeyDown={onKeyDown}
      type="search"
      value={value}
      placeholder={placeholder}
      aria-label={placeholder}
      onInput={(e) => onInput((e.target as HTMLInputElement).value)}
    />
  );
}

export interface InfoTipProps {
  /** The ⓘ's accessible name («Qué es Tuyas»). */
  label: string;
  /** The sentence it explains with. */
  text: string;
  class?: string;
}

/**
 * An ⓘ that explains something in a sentence. A click, a tap, Enter or Space opens a small bubble with
 * it, the same on a computer, a phone and with the keyboard; Esc, a touch outside or pressing it again
 * close it, with the focus on the ⓘ. Closed, a resting pointer still shows the sentence as a tooltip,
 * and a screen reader hears it as the ⓘ's description.
 */
export function InfoTip({ label, text, class: cls }: InfoTipProps): VNode {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();
  // Closed from the ⓘ (Esc, a second press): the focus on the ⓘ, unless it is already somewhere else.
  const closeHere = useCallback(() => {
    setOpen(false);
    const at = document.activeElement;
    if (!at || at === document.body || wrapRef.current?.contains(at)) btnRef.current?.focus();
  }, []);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!open || !wrap) return;
    const onDown = (e: Event) => {
      if (!wrap.contains(e.target as Node)) setOpen(false);
    };
    // The keyboard goes on to something else: it closes, as the menus do, and the focus stays there.
    const onFocusOut = (e: FocusEvent) => {
      const to = e.relatedTarget as Node | null;
      if (to && !wrap.contains(to)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    wrap.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      wrap.removeEventListener('focusout', onFocusOut);
    };
  }, [open]);
  useEscDismiss(open, panelRef, closeHere);
  // Counted as a menu while open: no tooltip over it saying the same again.
  useFloating(btnRef, panelRef, open, { side: 'bottom', align: 'start', onAway: () => setOpen(false) });
  return (
    <span ref={wrapRef} class={['ds-infotip-wrap', cls ?? ''].filter(Boolean).join(' ')}>
      <button
        ref={btnRef}
        type="button"
        class="ds-icon-btn ds-infotip-btn"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-describedby={id}
        data-tip={open ? undefined : text}
        onClick={() => (open ? closeHere() : setOpen(true))}
      >
        <DesignIcon name="info" size={16} />
      </button>
      {open ? <div ref={panelRef} id={id} class="ds-popover ds-infotip">{text}</div> : <TipText id={id} text={text} />}
    </span>
  );
}

export interface GroupHeadingProps {
  id?: string;
  /** 2 by default (under a column whose title is the screen's h1); 3 under a second-level one. */
  level?: 2 | 3;
  /** The group's name («Tuyas», «Hoy»). */
  label: string;
  /** A dot before the name, in its tone: what waits (amber), what is done (green). */
  dot?: Tone;
  /** How many it holds: «Tuyas · 6». */
  count?: number;
  /** What the group is, behind an ⓘ (InfoTip) instead of a paragraph in the list. */
  info?: string;
  /** The ⓘ's accessible name («Qué es Tuyas»); the label alone when not given. */
  infoLabel?: string;
  /** At the right end of the band («Solo lectura»). */
  end?: ComponentChildren;
  /**
   * Inside a column that already carries its own side inset (Correo's folders): the band keeps its
   * height and its line and gives up the padding of its sides, so the name is not inset twice.
   */
  flush?: boolean;
}

/**
 * One heading for every group of a list column: «NAME · n» on the soft band, an ⓘ that explains the
 * group, a label at the end. The ⓘ sits beside the heading, so the heading's name is its words alone.
 */
export function GroupHeading({ id, level = 2, label, dot, count, info, infoLabel, end, flush = false }: GroupHeadingProps): VNode {
  const Heading = level === 3 ? 'h3' : 'h2';
  return (
    <div class={`ds-md-group ds-group-heading${flush ? ' ds-group-heading--flush' : ''}`}>
      {dot ? <span class={`ds-group-heading-dot ds-group-heading-dot--${dot}`} aria-hidden="true" /> : null}
      <Heading class="ds-group-heading-title" id={id}>{count !== undefined ? `${label} · ${count}` : label}</Heading>
      {info ? <InfoTip class="ds-group-heading-info" label={infoLabel ?? label} text={info} /> : null}
      {end ? <span class="ds-group-heading-end">{end}</span> : null}
    </div>
  );
}

export interface GroupHeadProps {
  /** What marks the group (a ProjectAvatar, an icon): drawn only, never the identity. */
  leading?: ComponentChildren;
  /** The group's name, in the band's small capitals, at the interface's size. */
  label: string;
  /** What the group holds («2 activas · 1 te espera»), at the far end. */
  count?: ComponentChildren;
  /** Said to the ear only, after the name: what pressing the band does. */
  hint?: string;
  /** It is chosen: the band is marked (a toggle's pressed state). */
  pressed?: boolean;
  /** Without it, a plain band; with it, the band is a button. */
  onClick?: () => void;
  class?: string;
}

/**
 * The head of a group whose band is a button (Sesiones' projects): the band and end label of a
 * GroupHeading, with its own title, a leading mark and, pressed, the selected background.
 */
export function GroupHead({ leading, label, count, hint, pressed, onClick, class: cls }: GroupHeadProps): VNode {
  const body = (
    <>
      {leading ? <><span class="ds-group-head-leading">{leading}</span>{' '}</> : null}
      <span class="ds-group-head-label">{label}</span>
      {hint ? <>{' '}<span class="sr-only">{hint}</span></> : null}
      {count !== undefined && count !== null ? <>{' '}<span class="ds-group-head-end">{count}</span></> : null}
    </>
  );
  return (
    <div class={['ds-md-group', 'ds-group-head', pressed ? 'is-selected' : '', cls ?? ''].filter(Boolean).join(' ')}>
      {onClick ? (
        <button type="button" class="ds-group-head-button" aria-pressed={pressed} onClick={onClick}>{body}</button>
      ) : (
        <div class="ds-group-head-button">{body}</div>
      )}
    </div>
  );
}

export interface ListColumnProps {
  /** The column's accessible name. */
  label: string;
  head?: ColumnHeadProps;
  /** `aside` on its own; `div` inside a region that is already named (the inbox in WorkspaceSplit). */
  as?: 'aside' | 'div';
  class?: string;
  /** Extra class on the part that scrolls. */
  scrollClass?: string;
  /** Below the rows, it stays (Bandeja's legend of keys). */
  foot?: ComponentChildren;
  children?: ComponentChildren;
}

/** A list column: its head stays at the top while its rows scroll below it. */
export function ListColumn({ label, head, as = 'aside', class: cls, scrollClass, foot, children }: ListColumnProps): VNode {
  const Tag = as;
  return (
    <Tag class={['ds-col', cls ?? ''].filter(Boolean).join(' ')} aria-label={as === 'aside' ? label : undefined}>
      {head ? <ColumnHead {...head} /> : null}
      <div class={['ds-col-scroll', scrollClass ?? ''].filter(Boolean).join(' ')}>{children}</div>
      {foot}
    </Tag>
  );
}

export interface EmptyPaneProps {
  /** The section's icon. */
  icon: IconName;
  /** Its own sentence: what to do here («Elige un entregable para leerlo»). */
  title: string;
  /** What the thing is, in a sentence under the title («Una rutina hace un trabajo sola…»). */
  body?: string;
  /** One way on, when the column does not already give it. */
  action?: ComponentChildren;
}

/**
 * The detail pane with nothing chosen, the same in Bandeja, Entregables and Automatizar (a computer:
 * on a phone the list comes first). Its sentence is a second-level heading: the column's title is the
 * screen's first.
 */
export function EmptyPane({ icon, title, body, action }: EmptyPaneProps): VNode {
  return (
    <div class="ds-empty-pane">
      <span class="ds-empty-pane-icon" aria-hidden="true">
        <DesignIcon name={icon} size={20} />
      </span>
      <h2 class="ds-empty-pane-title">{title}</h2>
      {body ? <p class="ds-meta ds-empty-pane-body">{body}</p> : null}
      {action ? <div class="ds-empty-pane-action">{action}</div> : null}
    </div>
  );
}
