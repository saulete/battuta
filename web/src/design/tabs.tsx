import { useEffect, useId, useRef } from 'preact/hooks';
import { Fragment, type ComponentChildren, type VNode } from 'preact';
import { DesignIcon, type IconName } from './Icon.tsx';
import { Field, Select } from './fields.tsx';
import { NARROW_QUERY } from './layout.ts';
import { scrollToShow } from '../tab-scroll.ts';
import { showToast } from '../toast.ts';
import { TipText } from './tooltip.tsx';
import { useMedia } from './use-media.ts';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  icon?: IconName;
  count?: number;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  /** On a phone: automatic (four or more options become a Select), always segments, or always a Select. */
  phone?: 'auto' | 'segments' | 'select';
  class?: string;
}

/** Accessible single-select segmented control implementing the ARIA radiogroup pattern. */
export function SegmentedControl<T extends string = string>({
  label,
  value,
  options,
  onChange,
  size = 'md',
  phone = 'auto',
  class: cls,
}: SegmentedControlProps<T>): VNode {
  const narrow = useMedia(NARROW_QUERY);
  const groupRef = useRef<HTMLDivElement>(null);
  const asSelect = phone === 'select' || (phone === 'auto' && narrow && options.length >= 4);
  if (asSelect) {
    return (
      <Field label={label} hideLabel class={['ds-seg-select', cls ?? ''].filter(Boolean).join(' ')}>
        <Select value={value} size={size === 'sm' ? 'sm' : undefined} onChange={(e) => onChange((e.target as HTMLSelectElement).value as T)}>
          {options.map((opt) => (
            <option key={opt.value} value={opt.value} disabled={opt.disabled}>
              {opt.label}{opt.count !== undefined ? ` (${opt.count})` : ''}
            </option>
          ))}
        </Select>
      </Field>
    );
  }
  const activeIdx = options.findIndex((o) => o.value === value && !o.disabled);
  const firstEnabledIdx = options.findIndex((o) => !o.disabled);
  const tabStopIdx = activeIdx >= 0 ? activeIdx : firstEnabledIdx;

  const onKeyDown = (e: KeyboardEvent, idx: number) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const enabled = options.filter((o) => !o.disabled);
    if (enabled.length <= 1) return;
    e.preventDefault();
    const step = e.key === 'ArrowRight' ? 1 : -1;
    const current = options[idx];
    const curEnabled = current ? enabled.findIndex((o) => o.value === current.value) : 0;
    const next = enabled[(curEnabled + step + enabled.length) % enabled.length];
    if (!next) return;
    const nextIdx = options.findIndex((o) => o.value === next.value);
    const radios = groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    radios?.[nextIdx]?.focus();
    onChange(next.value);
  };

  return (
    <div ref={groupRef} role="radiogroup" aria-label={label} class={['ds-seg', size === 'sm' ? 'ds-seg--sm' : '', cls ?? ''].filter(Boolean).join(' ')}>
      {options.map((opt, idx) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={idx === tabStopIdx ? 0 : -1}
            disabled={opt.disabled}
            class={`ds-seg-btn${active ? ' is-active' : ''}`}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => onKeyDown(e, idx)}
          >
            {opt.icon ? <DesignIcon name={opt.icon} size={13} /> : null}
            <span>{opt.label}</span>
            {opt.count !== undefined ? <span class="ds-seg-count">{opt.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export interface PageTabOption<T extends string = string> {
  value: T;
  label: string;
  count?: number;
  title?: string;
  /** Its accessible name, when the visible label plus the count is not enough («4 sin leer»). */
  ariaLabel?: string;
}

export interface PageTabsProps<T extends string = string> {
  label: string;
  value: T;
  options: readonly PageTabOption<T>[];
  onChange: (value: T) => void;
  class?: string;
  /** Inside a column that already has padding: no side padding of its own, so the first tab lines up with the text. */
  flush?: boolean;
  /** Each tab gets the id `${idPrefix}-${value}`, so a `tabpanel` can be labelled by it. */
  idPrefix?: string;
  /** With it, each tab says it controls the panel `${panelPrefix}-${value}`. */
  panelPrefix?: string;
}

/** Page navigation: underlined text with an optional count, never a pill. */
export function PageTabs<T extends string = string>({
  label,
  value,
  options,
  onChange,
  class: cls,
  flush = false,
  idPrefix,
  panelPrefix,
}: PageTabsProps<T>): VNode {
  const listRef = useRef<HTMLElement>(null);
  const activeIdx = options.findIndex((o) => o.value === value);
  const firstIdx = options.length > 0 ? 0 : -1;
  const tabStopIdx = activeIdx >= 0 ? activeIdx : firstIdx;

  // The tab chosen is always in sight, also one past the right edge of a narrow window: the bar
  // scrolls sideways, never the page.
  useEffect(() => {
    const nav = listRef.current;
    const tab = nav?.querySelectorAll<HTMLElement>('[role="tab"]')[activeIdx];
    if (!nav || !tab) return;
    const n = nav.getBoundingClientRect();
    const r = tab.getBoundingClientRect();
    if (r.left < n.left) nav.scrollLeft -= n.left - r.left + 16;
    else if (r.right > n.right) nav.scrollLeft += r.right - n.right + 16;
  }, [activeIdx]);

  // One stop of Tab; the arrows walk the tabs and Inicio and Fin go to the first and the last (WAI-ARIA's tabs).
  const onKeyDown = (e: KeyboardEvent, idx: number) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const n = options.length;
    if (n <= 1) return;
    const to = e.key === 'ArrowRight' ? (idx + 1) % n : e.key === 'ArrowLeft' ? (idx - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    const next = options[to];
    if (!next) return;
    listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[to]?.focus();
    onChange(next.value);
  };

  return (
    <nav ref={listRef} class={['ds-page-tabs', flush ? 'ds-page-tabs--flush' : '', cls ?? ''].filter(Boolean).join(' ')} aria-label={label} role="tablist">
      {options.map((opt, idx) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            id={idPrefix ? `${idPrefix}-${opt.value}` : undefined}
            aria-controls={panelPrefix && active ? `${panelPrefix}-${opt.value}` : undefined}
            aria-selected={active}
            tabIndex={idx === tabStopIdx ? 0 : -1}
            title={opt.title}
            aria-label={opt.ariaLabel}
            class={`ds-page-tab${active ? ' is-active' : ''}`}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => onKeyDown(e, idx)}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && opt.count > 0 ? <span class="ds-page-tab-count">{opt.count}</span> : null}
          </button>
        );
      })}
    </nav>
  );
}

export interface WorkTabOption<T extends string = string> {
  id: T;
  label: string;
  icon: IconName;
  badge?: number;
  disabled?: boolean;
  disabledReason?: string;
}

export interface WorkTabsProps<T extends string = string> {
  label: string;
  tabs: readonly WorkTabOption<T>[];
  active: T | null;
  onSelect: (tab: T) => void;
  class?: string;
}

/**
 * Work panels: the active one says its name (on a phone, its icon too); the others are icons with an
 * instant tooltip. One stop of Tab; the arrows, Inicio and Fin move the focus, Intro or Espacio opens
 * (moving the focus opens no panel by itself).
 */
export function WorkTabs<T extends string = string>({
  label,
  tabs,
  active,
  onSelect,
  class: cls,
}: WorkTabsProps<T>): VNode {
  const listRef = useRef<HTMLElement>(null);
  const tipBase = useId();
  // Narrow, the open tab is its icon too: then it gets its name as a tooltip, like the others.
  const narrow = useMedia(NARROW_QUERY);
  const stop = tabs.find((t) => t.id === active)?.id ?? tabs.find((t) => !t.disabled)?.id ?? tabs[0]?.id;

  // A strip that slides (a phone with many panels): the open tab is brought into its view.
  useEffect(() => {
    const nav = listRef.current;
    const tab = nav ? [...nav.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) => b.dataset.tab === active) : undefined;
    if (!nav || !tab || nav.scrollWidth <= nav.clientWidth) return;
    nav.scrollLeft = scrollToShow(nav.getBoundingClientRect(), tab.getBoundingClientRect(), nav.scrollLeft);
  }, [active]);

  // Every tab is reached, an off one too: its reason is heard there (the menus' rule).
  const onKeyDown = (e: KeyboardEvent, id: T) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const i = tabs.findIndex((t) => t.id === id);
    const n = tabs.length;
    if (i < 0 || n < 2) return;
    const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    const target = tabs[to]!.id;
    [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])].find((b) => b.dataset.tab === target)?.focus();
  };

  return (
    <nav ref={listRef} class={['ds-work-tabs', cls ?? ''].filter(Boolean).join(' ')} role="tablist" aria-label={label}>
      {tabs.map((tab, i) => {
        const isActive = active === tab.id;
        const tip = tab.disabledReason ?? tab.label;
        const badge = tab.badge && tab.badge > 0 ? tab.badge : 0;
        const reasonId = tab.disabled && tab.disabledReason ? `${tipBase}-why-${i}` : undefined;
        return (
          <Fragment key={tab.id}>
            {/* Off, it keeps the focus (aria-disabled), so its reason can be reached and heard. */}
            <button
              type="button"
              role="tab"
              data-tab={tab.id}
              aria-selected={isActive}
              aria-label={tab.label}
              aria-disabled={tab.disabled ? 'true' : undefined}
              aria-describedby={reasonId}
              tabIndex={tab.id === stop ? 0 : -1}
              class={`ds-work-tab${isActive ? ' is-active' : ''}`}
              data-tip={isActive ? (tab.disabledReason ?? (narrow ? tab.label : undefined)) : tip}
              onClick={() => {
                // Pressed while off, it says why (a phone has no tooltips to the touch).
                if (tab.disabled) {
                  if (tab.disabledReason) showToast(tab.disabledReason);
                  return;
                }
                onSelect(tab.id);
              }}
              onKeyDown={(e) => onKeyDown(e, tab.id)}
            >
              <DesignIcon name={tab.icon} size={14} />
              {isActive ? <span class="ds-work-tab-label">{tab.label}</span> : null}
              {isActive && badge ? <span class="ds-work-tab-count">{badge}</span> : null}
              {/* The open tab's dot only shows on a phone, where its name and number give way to the icon. */}
              {badge ? <span class={`ds-work-tab-dot${isActive ? ' ds-work-tab-dot--narrow' : ''}`} aria-hidden="true" /> : null}
            </button>
            {reasonId ? <TipText id={reasonId} text={tab.disabledReason!} /> : null}
          </Fragment>
        );
      })}
    </nav>
  );
}

export interface ClosableTab {
  key: string;
  name: string;
  /** Beside the name, smaller: the folder of two files with the same name. */
  sub?: string;
  /** The tab's native tooltip (a file's whole path). */
  title?: string;
  /** Changes not saved: a dot in the ×'s place until the mouse is over it. */
  dirty?: boolean;
  /** Said to a screen reader after the name while `dirty`. */
  dirtyLabel?: string;
  /** Greyed (a terminal whose shell ended). */
  muted?: boolean;
  /** A short word after the name («terminó»). */
  badge?: string;
  closeLabel: string;
}

export interface ClosableTabsProps {
  label: string;
  /** How the keyboard works here, in the strip's tooltip. */
  keysHint: string;
  tabs: readonly ClosableTab[];
  active: string | null;
  tabId: (key: string) => string;
  /** The id of the panel a tab controls. */
  controls: (key: string) => string;
  onOpen: (key: string) => void;
  onClose: (key: string) => void;
  /** After the strip, on its line (the Terminal's «+ otra terminal», a phone's list of files). */
  trailing?: ComponentChildren;
  class?: string;
}

/**
 * Tabs that close: the open files of Ficheros and the terminals. Each tab is its name level with
 * its ×; a proper tablist (one tab in the Tab order, ←/→, Inicio and Fin move, Supr or ⌫ closes and
 * the focus goes on to the tab open then); the middle button closes too. Wider than its place, the
 * strip scrolls sideways with the open tab kept in view.
 */
export function ClosableTabs({ label, keysHint, tabs, active, tabId, controls, onOpen, onClose, trailing, class: cls }: ClosableTabsProps): VNode {
  const bar = useRef<HTMLDivElement>(null);
  const shown = active !== null && tabs.some((x) => x.key === active) ? active : null;
  useEffect(() => {
    const el = bar.current;
    const on = el?.querySelector<HTMLElement>('.ds-ctab.is-active');
    if (el && on && el.scrollWidth > el.clientWidth) el.scrollLeft = scrollToShow(el.getBoundingClientRect(), on.getBoundingClientRect(), el.scrollLeft);
  }, [shown, tabs.length]);
  // Closed from the keyboard: the focus goes on to the tab that is open now, not lost to the page.
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    // Down at once: a close the person called off (a terminal's question) leaves nothing pending.
    refocus.current = false;
    const at = document.activeElement;
    if (at && at !== document.body && at.isConnected) return;
    const to = bar.current?.querySelector('[role="tab"][aria-selected="true"]') ?? bar.current?.querySelector('[role="tab"]');
    if (to instanceof HTMLElement) to.focus();
  }, [tabs.length, shown]);
  const focusAt = (i: number) => (bar.current?.querySelectorAll('[role="tab"]')[i] as HTMLElement | undefined)?.focus();
  const onKey = (e: KeyboardEvent, i: number) => {
    const n = tabs.length;
    // Supr, and the Mac laptop's ⌫ (it has no Supr).
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); refocus.current = true; onClose(tabs[i]!.key); return; }
    const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    onOpen(tabs[to]!.key);
    focusAt(to);
  };
  return (
    <div class={['ds-ctabs-band', cls ?? ''].filter(Boolean).join(' ')}>
      <div class="ds-ctabs" role="tablist" aria-label={label} title={keysHint} ref={bar}>
        {tabs.map((x, i) => {
          const on = x.key === shown;
          return (
            <div key={x.key} role="presentation" class={`ds-ctab${on ? ' is-active' : ''}${x.dirty ? ' is-dirty' : ''}${x.muted ? ' is-muted' : ''}`}
              // The middle button closes, as in editors (and never starts the page's autoscroll).
              onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
              onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(x.key); } }}>
              <button type="button" role="tab" id={tabId(x.key)} aria-selected={on} aria-controls={controls(x.key)} tabIndex={on || (!shown && i === 0) ? 0 : -1}
                class="ds-ctab-name" title={x.title} onClick={() => onOpen(x.key)} onKeyDown={(e) => onKey(e, i)}>
                <span>{x.name}</span>
                {x.sub ? <span class="ds-ctab-sub">{x.sub}</span> : null}
                {x.badge ? <span class="ds-ctab-sub">{x.badge}</span> : null}
                {x.dirty && x.dirtyLabel ? <span class="visually-hidden">{x.dirtyLabel}</span> : null}
              </button>
              {/* For the mouse and touch: from the keyboard, Supr on the tab. */}
              <button type="button" class="ds-ctab-x" tabIndex={-1} aria-hidden="true" title={x.closeLabel} onClick={() => onClose(x.key)}>
                <span class="ds-ctab-dot" />
                <DesignIcon name="close" size={12} />
              </button>
            </div>
          );
        })}
      </div>
      {trailing}
    </div>
  );
}
