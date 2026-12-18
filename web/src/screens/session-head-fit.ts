import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';

/**
 * What a session's header does when its second line (context on the left, tools on the right) runs
 * out of room. It measures the header itself, never the screen: the same pane is as narrow with the
 * list and a canvas beside it on a wide screen as alone on a small one.
 *
 * First the context gives way (its CSS cuts it down to `CONTEXT_MIN`); then the git pill moves into
 * «···» as its first entry; last, the work tabs fold into one button that opens them as a menu.
 */

/** What the context of the second line keeps before a tool gives way, in px. */
export const CONTEXT_MIN = 72;

export interface HeadWidths {
  /** The second line's inner width; 0 when nothing is laid out (a test's document), which folds nothing. */
  line: number;
  /** The work tabs at their full width; 0 without tabs (a canvas beside carries them). */
  tabs: number;
  /** The git pill; 0 without one. */
  git: number;
  /** The gap between the context and the tools, and between the tools. */
  gap: number;
  /** Whether the line has any context (meta, «responde a…», the routine) to keep room for. */
  context: boolean;
}

export interface HeadFit {
  gitInMenu: boolean;
  tabsFolded: boolean;
}

export const FULL: HeadFit = { gitInMenu: false, tabsFolded: false };

/** The fit for these widths: everything on the line, or git into «···», or the tabs folded too. */
export function headFit(w: HeadWidths): HeadFit {
  if (w.line <= 0) return FULL;
  const room = w.line - (w.context ? CONTEXT_MIN + w.gap : 0);
  const both = w.tabs + w.git + (w.tabs && w.git ? w.gap : 0);
  if (both <= room) return FULL;
  if (!w.tabs || w.tabs <= room) return { gitInMenu: w.git > 0, tabsFolded: false };
  return { gitInMenu: w.git > 0, tabsFolded: true };
}

type HeadPart = 'tabs' | 'fold' | 'git';

/** Which of the parts that fold or move holds `el` (with its menu or panel, drawn in the top layer but inside it in the page). */
function partOf(el: Element | null): HeadPart | null {
  if (!(el instanceof Element)) return null;
  if (el.closest('.bt-session-head .bt-session-panels')) return 'tabs';
  if (el.closest('.bt-work-tabs-fold, .ds-work-tabs-menu')) return 'fold';
  if (el.closest('.git-pill, .git-pill-pop')) return 'git';
  return null;
}

/**
 * The header's fit, followed as its width changes (a ResizeObserver on the second line and on the
 * tools, which keep their full size while they are folded or moved away: drawn hidden, so they can
 * still be measured). `key` names what changes the tools' words (the tabs, the active one, git's
 * count, the language), to measure again at once.
 */
export function useHeadFit(key: string): { ref: RefObject<HTMLElement | null>; fit: HeadFit } {
  const ref = useRef<HTMLElement>(null);
  const [fit, setFit] = useState<HeadFit>(FULL);
  // Where the focus was when the fit changed, to hand it on if that part is now out of sight.
  const focusWas = useRef<HeadPart | null>(null);
  const measure = () => {
    const head = ref.current;
    const line = head?.querySelector<HTMLElement>('.bt-session-head-sub');
    if (!head || !line) return;
    const tabs = line.querySelector<HTMLElement>('.bt-session-panels');
    const git = line.querySelector<HTMLElement>('.git-pill');
    const gap = parseFloat(getComputedStyle(line).columnGap) || 0;
    const next = headFit({
      line: line.clientWidth,
      tabs: tabs ? Math.ceil(tabs.scrollWidth) : 0,
      git: git ? Math.ceil(git.offsetWidth) : 0,
      gap,
      context: !!line.querySelector('.bt-session-head-context > *'),
    });
    setFit((cur) => {
      if (cur.gitInMenu === next.gitInMenu && cur.tabsFolded === next.tabsFolded) return cur;
      focusWas.current = partOf(document.activeElement);
      return next;
    });
  };
  useLayoutEffect(measure, [key]);
  // The part that held the focus went out of sight (its menu or panel closed with it): the focus goes
  // to what stands for it now, never to the page's body.
  useLayoutEffect(() => {
    const was = focusWas.current;
    focusWas.current = null;
    const head = ref.current;
    if (!was || !head) return;
    const to =
      was === 'tabs' && fit.tabsFolded ? head.querySelector<HTMLElement>('.bt-work-tabs-fold')
      : was === 'fold' && !fit.tabsFolded ? head.querySelector<HTMLElement>('.bt-session-panels [role="tab"][tabindex="0"]')
      : was === 'git' && fit.gitInMenu ? head.querySelector<HTMLElement>('.bt-session-more-btn')
      : null;
    to?.focus();
  }, [fit]);
  useLayoutEffect(() => {
    const line = ref.current?.querySelector('.bt-session-head-sub');
    if (!line || typeof ResizeObserver !== 'function') return;
    // Measured in the next frame, not inside the observer's own call: what the new fit draws would
    // change the sizes it is reporting («ResizeObserver loop completed with undelivered notifications»).
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    ro.observe(line);
    for (const el of line.querySelectorAll('.bt-session-panels, .git-pill')) ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [key, fit]);
  return { ref, fit };
}
