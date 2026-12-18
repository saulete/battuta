import { useId, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { PageTabs, type PageTabsProps } from './tabs.tsx';
import { Button } from './buttons.tsx';
import { DesignIcon } from './Icon.tsx';

export interface PageBack {
  /** «Tareas»: the link is read as «‹ Tareas». */
  label: string;
  /** The list's address (`#/tasks`): a real link, so it opens in another tab too. */
  href: string;
  /** Called on a plain click; it closes over the history when the list is one step back. */
  onClick?: (e: MouseEvent) => void;
}

export interface PageAside {
  /** The column's name for a screen reader (the `<aside>` label). */
  label: string;
  /** The first row: the main action and the others. */
  actions?: ComponentChildren;
  /** The rest: sheets with the data, the short history… */
  children: ComponentChildren;
  /** On a phone: folded under the header (`fold`, by default) or after the body. */
  phone?: 'fold' | 'after';
  /** The button that unfolds it on a phone («Datos»); needed with `fold`. */
  foldLabel?: string;
}

export interface PageProps {
  /** The screen's h1. */
  title: ComponentChildren;
  /** One line under the title: a grey fact («9 abiertas»). */
  subtitle?: ComponentChildren;
  /** Before the title: a project's avatar (Proyecto). */
  leading?: ComponentChildren;
  /** To the right of the title: at most one primary Button. */
  actions?: ComponentChildren;
  /** The page's views, underlined under the header (Proyecto). */
  views?: PageTabsProps<string>;
  /** Under the header: search, filters, a SegmentedControl. */
  tools?: ComponentChildren;
  /** `wide` by default; `narrow` for Ajustes, Estado, Buscar, Nueva sesión. */
  width?: 'wide' | 'narrow';
  /** `flow` by default; `fill` for a tool that takes the rest of the screen. */
  body?: 'flow' | 'fill';
  /** A side column of data and actions, next to the body. */
  aside?: PageAside;
  /** The way back to the list this page was opened from. */
  back?: PageBack;
  class?: string;
  /** The blocks: Sheet, GroupHeading, Banner, EmptyNotice. */
  children?: ComponentChildren;
}

/**
 * A whole screen of its own: title, actions, views and tools over the desk, with its blocks in
 * sheets. The list-and-detail screens use MasterDetail instead.
 */
export function Page({
  title, subtitle, leading, actions, views, tools, width = 'wide', body = 'flow',
  aside, back, class: cls, children,
}: PageProps): VNode {
  const asideContent = useId();
  const [open, setOpen] = useState(false);
  const phone = aside?.phone ?? 'fold';
  const classes = [
    'ds-page',
    `ds-page--${width}`,
    body === 'fill' ? 'ds-page--fill' : '',
    aside ? 'ds-page--aside' : '',
    cls ?? '',
  ].filter(Boolean).join(' ');
  return (
    <div class={classes}>
      <div class="ds-page-inner">
        {back ? (
          <a
            class="ds-btn ds-btn--link ds-btn--sm ds-page-back"
            href={back.href}
            onClick={(e) => {
              // A modified click is the browser's: it opens the list in another tab, as the href says.
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              back.onClick?.(e);
            }}
          >
            <DesignIcon name="chevron-left" size={14} />
            {back.label}
          </a>
        ) : null}
        <header class="ds-page-head">
          {leading ? <div class="ds-page-leading">{leading}</div> : null}
          <div class="ds-page-titles">
            <h1 class="ds-page-title">{title}</h1>
            {subtitle ? <p class="ds-page-sub">{subtitle}</p> : null}
          </div>
          {actions ? <div class="ds-page-actions">{actions}</div> : null}
        </header>
        {views ? <div class="ds-page-views"><PageTabs {...views} /></div> : null}
        {tools ? <div class="ds-page-tools">{tools}</div> : null}
        {aside ? (
          <div class="ds-page-columns" data-phone={phone}>
            <aside class="ds-page-aside" aria-label={aside.label} data-phone={phone}>
              <div class="ds-page-aside-actions">
                {aside.actions}
                {phone === 'fold' && aside.foldLabel ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    class="ds-page-fold"
                    ariaExpanded={open}
                    ariaControls={asideContent}
                    iconRight={open ? 'chevron-up' : 'chevron-down'}
                    onClick={() => setOpen((x) => !x)}
                  >
                    {aside.foldLabel}
                  </Button>
                ) : null}
              </div>
              <div id={asideContent} class="ds-page-aside-content" data-folded={phone === 'fold' && !open ? '' : undefined}>
                {aside.children}
              </div>
            </aside>
            <div class="ds-page-body">{children}</div>
          </div>
        ) : (
          <div class="ds-page-body">{children}</div>
        )}
      </div>
    </div>
  );
}
