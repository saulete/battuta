import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { DesignIcon, type IconName } from '../design/Icon.tsx';
import { ActionMenu, IconButton, type ActionMenuItem } from '../design/primitives.tsx';
import { useIsMobile } from '../shell/WorkspaceSplit.tsx';
import { FileIcon } from './FileIcon.tsx';
import './deliverables-reader.css';

/** The reader's icons, in the order they leave its bar for «···» when it is narrow (spec 5.3). */
export type BarIcon = 'download' | 'print' | 'original' | 'expand';
const LEAVE_FIRST: readonly string[] = ['original', 'print', 'expand', 'download'];
/**
 * What each part of the bar takes, in px (drawn widths with their gap, rounded up). The name keeps
 * its own width up to `title` (`titleCompact` on a phone); its line takes what is left.
 */
const BAR = { icon: 36, title: 200, titleCompact: 120, more: 36, fileIcon: 28, gap: 10, readOnly: 93, close: 36, extra: 130 } as const;

/**
 * Which of `icons` fit in a bar `width` px wide (null: not measured, all of them) beside the name
 * (`nameW`, measured; 0: not yet, as if long), «Solo lectura», the back button (`leadW`, as drawn
 * with its words; `leadShrinks`: it can become an icon), the `actions` icon buttons («Pedir un
 * cambio», «Abrir chat»; none on a phone, where they go to «···» with their words) and «···».
 * `keep`: an icon that never leaves (the way back from the enlarged view). `tight`: the name would
 * keep less than `titleCompact`, so «Solo lectura» goes to «···» and the back button to an icon.
 * `nameRoom`: what the name is left with. `leaveFirst`: which icons go to «···» first.
 */
export function barFit<T extends string>(
  width: number | null,
  icons: readonly T[],
  o: { nameW: number; leadW: number; leadShrinks?: boolean; readOnly: boolean; actions: number; close: boolean; extra: boolean; keep?: T | undefined; leaveFirst?: readonly T[] },
): { shown: ReadonlySet<T>; tight: boolean; nameRoom: number | null } {
  if (!width) return { shown: new Set(icons), tight: false, nameRoom: null };
  const base = BAR.fileIcon + BAR.gap + BAR.more + (o.close ? BAR.close : 0) + (o.extra ? BAR.extra : 0);
  const lead = (shrunk: boolean) => (o.leadW ? (shrunk && o.leadShrinks ? BAR.icon : o.leadW) + BAR.gap : 0);
  const name = o.nameW ? Math.min(o.nameW, BAR.title) : BAR.title;
  const small = Math.min(name, BAR.titleCompact);
  const buttons = o.actions * BAR.icon;
  let fixed = base + lead(false) + (o.readOnly ? BAR.readOnly : 0);
  const wide = width - fixed - name - buttons;
  const tight = wide < 0 && (o.readOnly || (!!o.leadW && !!o.leadShrinks)) && width - fixed - buttons < small;
  if (tight) fixed = base + lead(true);
  const room = wide < 0 ? width - fixed - small - buttons : wide;
  const fit = Math.max(0, Math.floor(room / BAR.icon));
  const order = (o.leaveFirst ?? (LEAVE_FIRST as readonly T[]));
  const leaving = order.filter((i) => icons.includes(i) && i !== o.keep).slice(0, Math.max(0, icons.length - fit));
  const shown = icons.filter((i) => !leaving.includes(i));
  const nameRoom = width - fixed - buttons - shown.length * BAR.icon;
  return { shown: new Set(shown), tight, nameRoom };
}

/** A menu in groups: a line before each group that has something. */
function grouped(groups: readonly (readonly ActionMenuItem[])[]): ActionMenuItem[] {
  return groups.filter((g) => g.length).flatMap((g) => g.map((item, i) => (i === 0 ? { ...item, sep: true } : item)));
}

/** One action of the bar: an icon with its name in the tooltip, or a line with its words in «···». */
export interface BarAction {
  id: string;
  label: string;
  icon: IconName;
  /** The tooltip, when it says more than the name. */
  tip?: string;
  /** A switch: pressed while on (Ficheros' «Cambios»). */
  pressed?: boolean;
  /** In «···» while pressed, what pressing it does then («Fichero», back from «Cambios»). */
  pressedLabel?: string;
  /** The way back from an enlarged document: it works while Battuta does not answer (app.css). */
  shrink?: boolean;
  /** It puts the AI to work: the accent and the ✦. */
  ai?: boolean;
  /** It asks Battuta for something: it waits, greyed, while Battuta does not answer. */
  server?: boolean;
  /** `back`: where the focus goes back after it (its own button, or «···»). */
  run: (back: HTMLElement | null) => void;
}

export interface DocumentBarProps {
  name: string;
  /** The file it shows, for its icon. */
  path: string;
  image?: boolean;
  nameId?: string;
  nameRef?: { current: HTMLHeadingElement | null };
  /** The line under the name. */
  meta?: ComponentChildren;
  /** «Solo lectura» beside the name, with why in its tooltip; to «···» when there is no room. */
  badge?: { label: string; why: string } | null;
  /** Before the file icon (the back button on a phone); as a function, `tight` asks for its icon-only form. */
  leading?: ComponentChildren | ((tight: boolean) => ComponentChildren);
  /** The icons, in the bar's order; what does not fit goes to «···» in `leaveFirst` order. */
  icons: readonly BarAction[];
  leaveFirst?: readonly string[];
  /** An icon that never leaves (the way back from the enlarged view). */
  keep?: string | undefined;
  /** Icon buttons that stay («Pedir un cambio», «Abrir chat»); on a phone they go to «···» with their words. */
  actions?: readonly BarAction[];
  /** A button with its words that never leaves (Ficheros' «Guardar»). */
  primary?: ComponentChildren;
  /** More at the end, before «···». */
  extra?: ComponentChildren;
  /** What «···» holds after what left the bar, in groups (a line between them). */
  menu: readonly (readonly ActionMenuItem[])[];
  menuLabel: string;
  onClose?: () => void;
  closeLabel?: string;
  closeRef?: { current: HTMLButtonElement | null };
  /** The bar itself, for whoever puts the focus back on its «···». */
  barRef?: { current: HTMLDivElement | null };
}

/**
 * The one bar to read a document in the whole app (the reader of Entregables, Ficheros): its icon,
 * its name and line, the icons that fit (the rest in «···», never a second line), the actions that
 * stay, and one «···». Its tooltips open below, over the document.
 */
export function DocumentBar({
  name, path, image, nameId, nameRef, meta, badge, leading, icons, leaveFirst, keep, actions = [], primary, extra, menu, menuLabel, onClose, closeLabel, closeRef, barRef,
}: DocumentBarProps): VNode {
  const ownBar = useRef<HTMLDivElement>(null);
  const [barWidth, setBarWidth] = useState<number | null>(null);
  // A phone, or any screen without hover, has no tooltips to the touch: the actions that stay go
  // to «···» with their words.
  const narrow = useIsMobile();
  const phone = narrow || (typeof matchMedia === 'function' && matchMedia('(hover: none)').matches);
  // The bar's width, the name's own and the back button's (phones), so what does not fit goes to
  // «···» instead of a second line, and a short name leaves its room to the icons.
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const leadRef = useRef<HTMLSpanElement>(null);
  const [parts, setParts] = useState({ nameW: 0, leadW: 0 });
  const measureParts = () => {
    const nameW = Math.ceil(titleRef.current?.scrollWidth ?? 0);
    // The back button as drawn with its words: while it is an icon, the last width it had stays.
    const lead = leadRef.current;
    const drawn = Math.ceil(lead?.firstElementChild?.getBoundingClientRect().width ?? 0);
    setParts((p) => {
      const leadW = lead?.hasAttribute('data-tight') && drawn ? p.leadW : drawn;
      return p.nameW === nameW && p.leadW === leadW ? p : { nameW, leadW };
    });
  };
  useEffect(() => {
    const el = ownBar.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setBarWidth(Math.round(w));
      measureParts();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(measureParts, [name, !!leading]);

  const ids = icons.map((i) => i.id);
  const leadShrinks = typeof leading === 'function';
  const { shown, tight } = barFit(barWidth, ids, {
    ...parts, leadShrinks, readOnly: !!badge, actions: phone ? 0 : actions.length, close: !!onClose, extra: !!extra || !!primary,
    keep, ...(leaveFirst ? { leaveFirst } : {}),
  });
  const lead = typeof leading === 'function' ? leading(tight) : leading;
  /** Where focus goes back after an action run from «···»: the menu's own button. */
  const moreTrigger = (): HTMLElement | null => (ownBar.current?.querySelector('.ds-action-trigger') as HTMLElement | null) ?? null;
  const items = grouped([
    // On a phone (no tooltips to the touch), the actions that stay, with their words, first.
    phone ? actions.map((a) => ({ label: a.label, icon: a.icon, ...(a.ai ? { ai: true } : {}), onClick: () => a.run(moreTrigger()) })) : [],
    // With no room for it, «Solo lectura» opens the menu: said, not a button.
    badge && tight ? [{ label: badge.label, ariaLabel: badge.why, tip: badge.why, icon: 'lock' as const, disabled: true, onClick: () => {} }] : [],
    icons.filter((i) => !shown.has(i.id)).map((i) => ({ label: i.pressed && i.pressedLabel ? i.pressedLabel : i.label, icon: i.icon, ...(i.server ? { server: true } : {}), ...(i.ai ? { ai: true } : {}), onClick: () => i.run(moreTrigger()) })),
    ...menu,
  ]);

  return (
    <div
      ref={(el) => {
        ownBar.current = el;
        if (barRef) barRef.current = el;
      }}
      class="bt-reader-head"
      role="group"
      aria-label={name}
      data-tip-side="bottom"
    >
      {lead ? <span ref={leadRef} class="bt-reader-lead" data-tight={tight && leadShrinks ? '' : undefined}>{lead}</span> : null}
      <FileIcon name={path} image={image} size={18} class="dl-icon" />
      <div class="bt-reader-titles">
        <h2
          id={nameId}
          ref={(el) => {
            titleRef.current = el;
            if (nameRef) nameRef.current = el;
          }}
          tabIndex={-1}
          class="bt-reader-title"
          title={name}
        >
          {name}
        </h2>
        {meta ? <div class="bt-reader-meta">{meta}</div> : null}
      </div>
      {/* Beside the name's row, which cuts what does not fit: the label stays, and its tooltip is not clipped. */}
      {badge && !tight ? (
        <span class="ds-badge bt-reader-ro" role="note" tabIndex={0} aria-label={badge.why} data-tip={badge.why}>
          {badge.label}
        </span>
      ) : null}

      <div class="bt-reader-actions">
        {icons.filter((i) => shown.has(i.id)).map((i) => (
          <IconButton key={i.id} icon={i.icon} label={i.label} tip={i.tip} pressed={i.pressed} ai={i.ai} class={i.shrink ? 'bt-doc-shrink' : undefined} onClick={(e) => i.run(e.currentTarget as HTMLElement)} />
        ))}
        {/* Icons with their name in the tooltip, so the name and its line keep their room; on a
            phone they are in «···» with their words. */}
        {!phone ? actions.map((a) => (
          <IconButton key={a.id} icon={a.icon} label={a.label} tip={a.tip} ai={a.ai} expanded={a.pressed} onClick={(e) => a.run(e.currentTarget as HTMLElement)} />
        )) : null}
        {primary}
        {extra}
        {items.length ? <ActionMenu label={menuLabel} items={items} /> : null}
        {onClose ? (
          <button
            type="button"
            ref={closeRef}
            class="ds-btn ds-btn--ghost ds-btn--sm bt-reader-close"
            aria-label={closeLabel}
            onClick={onClose}
          >
            <DesignIcon name="close" size={14} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
