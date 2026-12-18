import { useEffect, useRef } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { LAYOUT, NARROW_QUERY } from './layout.ts';
import { ColumnHead, type ColumnHeadProps } from './column.tsx';
import { Button } from './buttons.tsx';
import { PaperSheet } from './sheets.tsx';

export interface MasterDetailNav {
  /** The navigation column's accessible name («Carpetas»). */
  label: string;
  /** Its content: the column's own head and the folders, as the screen builds them. */
  children: ComponentChildren;
}

export interface MasterDetailProps {
  /** The rows (and what goes between them): the column scrolls on its own. */
  list: ComponentChildren;
  /** The detail of the chosen row, on a sheet. */
  detail: ComponentChildren;
  /** The list column's accessible name. */
  listLabel: string;
  /** The column's head (ColumnHead): it stays while the rows scroll. */
  head?: ColumnHeadProps;
  /**
   * The list as it comes, with its own `ListColumn` and head: the shell adds neither (Correo's list).
   * It is a `ListColumn as="div"`: the `aside` around it is already the named landmark, and one
   * landmark cannot hold another.
   */
  bareList?: boolean;
  /** The detail as it comes, without the sheet: one that brings its own bar and desk (Entregables' reader). */
  bareDetail?: boolean;
  /** Which pane a phone (< 900 px) shows: one at a time. Wider, both. */
  pane?: 'list' | 'detail';
  /**
   * `split` (the default): the list column beside the detail. `nav`: a narrow navigation column and
   * one wide work area on the desk, where the list takes the whole width and the detail replaces it,
   * at every width (`pane`). Below 900 px the navigation column is not drawn: the screen offers it
   * in an `OverlayDrawer`.
   */
  variant?: 'split' | 'nav';
  /** The navigation column of the `nav` variant. */
  nav?: MasterDetailNav;
  /**
   * The phone's way back from the detail to the list; both or neither. A bare detail that brings its
   * own back marks it `ds-md-back-target`: MasterDetail reads that class to give it the focus when a
   * phone changes pane.
   */
  onBack?: () => void;
  backLabel?: string;
  class?: string;
}

/** A pane change this soon after a click or key in the MasterDetail is the person's (an address may take a moment). */
const MD_ACTED_MS = 1500;
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A list and the detail of its chosen row: a `LAYOUT.inboxW` column on the panel colour, and the
 * detail on a sheet beside it. Below 900 px one pane at a time, the detail with a way back.
 * The `nav` variant is the same idea for a screen whose folder list comes first: a narrow
 * `--s-nav-col-w` navigation column and one wide work area where the list and the detail take turns.
 */
export function MasterDetail({ list, detail, listLabel, head, bareList = false, bareDetail = false, pane = 'list', variant = 'split', nav, onBack, backLabel, class: cls }: MasterDetailProps): VNode {
  const isNav = variant === 'nav';
  const listRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const workRef = useRef<HTMLElement>(null);
  const shownPane = useRef(pane);
  // The row that opened the detail: the focus goes back to it when the list comes back.
  const opener = useRef<HTMLElement | null>(null);
  // When the person last clicked or pressed a key in here: only a pane change they started moves
  // the focus, never one from an address resolved late (a deep link, data that arrives after).
  const actedAt = useRef(0);
  // The row that was under the person's hand when they opened the detail: taken at the click, before
  // the detail's own bar takes the focus, so the way back can give it to the row again.
  const acted = (e: Event) => {
    actedAt.current = Date.now();
    if (!isNav || pane !== 'list') return;
    const active = document.activeElement as HTMLElement | null;
    const target = e.target as HTMLElement | null;
    opener.current = active && active !== document.body ? active : (target?.closest('button') ?? null);
  };
  // On a phone one pane hides the other: the focus follows the pane that shows, never left on a
  // hidden element (WCAG 2.4.3). Wider, both stay and the focus is left where it is. In the `nav`
  // variant the list and the detail share one place at every width, so the focus moves always.
  useEffect(() => {
    if (shownPane.current === pane) return;
    shownPane.current = pane;
    const byPerson = Date.now() - actedAt.current < MD_ACTED_MS;
    actedAt.current = 0;
    if (!byPerson || (!isNav && (typeof matchMedia !== 'function' || !matchMedia(NARROW_QUERY).matches))) {
      opener.current = null;
      return;
    }
    const area = isNav ? workRef.current : detailRef.current;
    if (pane === 'detail') {
      const active = document.activeElement as HTMLElement | null;
      const source = isNav ? workRef.current : listRef.current;
      if (!opener.current) opener.current = active && source?.contains(active) ? active : null;
      // The way back (MasterDetail's own, or the one a bare detail brings in its bar), else its title.
      const target = area?.querySelector<HTMLElement>('.ds-md-back button, .ds-md-back-target') ?? area?.querySelector<HTMLElement>('.ds-detail-title');
      if (target && !target.matches('button')) target.tabIndex = -1;
      target?.focus();
      return;
    }
    const back = opener.current?.isConnected ? opener.current : null;
    opener.current = null;
    const backArea = isNav ? workRef.current : listRef.current;
    const target = back
      ?? backArea?.querySelector<HTMLElement>('[aria-current="true"], [aria-current="page"]')
      ?? backArea?.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus();
  }, [pane, isNav]);
  if (isNav) {
    return (
      <div class={['ds-md', 'ds-md--nav', cls ?? ''].filter(Boolean).join(' ')} data-pane={pane} onClickCapture={acted} onKeyDownCapture={acted}>
        {nav ? <nav class="ds-md-nav" aria-label={nav.label}>{nav.children}</nav> : null}
        <section ref={workRef} class="ds-md-work">
          <PaperSheet class="ds-md-desk">
            {/* Both stay mounted and one shows: the list keeps its place and its selection while the
                detail takes its place. */}
            <div class={['ds-md-pane', 'ds-md-pane--list', pane === 'list' ? 'is-shown' : ''].filter(Boolean).join(' ')}>{list}</div>
            <div class={['ds-md-pane', 'ds-md-pane--detail', pane === 'detail' ? 'is-shown' : ''].filter(Boolean).join(' ')}>{detail}</div>
          </PaperSheet>
        </section>
      </div>
    );
  }
  return (
    <div class={['ds-md', cls ?? ''].filter(Boolean).join(' ')} data-pane={pane} style={{ '--ds-md-list-w': `${LAYOUT.inboxW}px` }} onClickCapture={acted} onKeyDownCapture={acted}>
      <aside ref={listRef} class="ds-md-list ds-col" aria-label={listLabel}>
        {bareList ? list : (
          <>
            {head ? <ColumnHead {...head} /> : null}
            <div class="ds-col-scroll">{list}</div>
          </>
        )}
      </aside>
      <section ref={detailRef} class="ds-md-detail">
        {onBack && backLabel ? (
          <div class="ds-md-back">
            <Button variant="ghost" size="sm" icon="chevron-left" onClick={onBack}>{backLabel}</Button>
          </div>
        ) : null}
        {bareDetail ? detail : <PaperSheet class="ds-md-desk">{detail}</PaperSheet>}
      </section>
    </div>
  );
}
