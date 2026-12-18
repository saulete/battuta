import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { menusOpen, onMenusChange, useFloating } from './floating.ts';

/** A tooltip's words as a description (aria-describedby may point at hidden text). */
export function TipText({ id, text }: { id: string; text: string }): VNode {
  return <span id={id} hidden>{text}</span>;
}

/** A first tooltip waits this long under a resting pointer; the next one, moving along, shows at once. */
export const TIP_DELAY_MS = 300;
/** For this long after one hides, the next one is still «moving along». */
const TIP_WARM_MS = 500;

interface ShownTip {
  el: HTMLElement;
  text: string;
  key: number;
}

/** Whether a focus came from the keyboard (a click focuses a button too, and that one shows no tooltip). */
const keyboardFocus = (el: HTMLElement): boolean => {
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
};

/**
 * The tooltips of the whole page, from the `data-tip` of what the pointer rests on or the keyboard
 * reaches: one bubble, in the top layer, beside its element (above, or `data-tip-side`), never over
 * it nor under the pointer. Not on a touch, not while a menu is open; Esc, a click or leaving hide
 * it. Mounted once, at the app's root.
 */
export function TooltipLayer(): VNode | null {
  const delay = TIP_DELAY_MS;
  const [tip, setTip] = useState<ShownTip | null>(null);
  // The bubble's way to hide itself (its element went away): the layer's own hide.
  const hideRef = useRef<() => void>(() => {});
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: HTMLElement | null = null;
    // Hidden by a click or Esc: it does not come back until the pointer leaves that element.
    let quiet: HTMLElement | null = null;
    let shown = false;
    // Shown for a keyboard focus: then Esc is for it alone (one Esc, one thing).
    let byKeyboard = false;
    let hiddenAt = 0;
    let key = 0;
    const tipOf = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>('[data-tip]') : null);
    // While a menu is open the page's tooltips keep quiet, but not its own options': one that is
    // off says why there (the rule of menus).
    const held = (el: HTMLElement) => menusOpen() > 0 && !el.closest('[data-floating="open"]');
    const hide = () => {
      clearTimeout(timer);
      if (shown) hiddenAt = Date.now();
      shown = false;
      byKeyboard = false;
      current = null;
      setTip(null);
    };
    hideRef.current = hide;
    const want = (el: HTMLElement, keyboard: boolean) => {
      if (el === current || el === quiet) return;
      clearTimeout(timer);
      current = el;
      if (!el.dataset.tip || held(el)) {
        if (shown) hide();
        current = el;
        return;
      }
      const show = () => {
        const text = el.dataset.tip;
        if (current !== el || !el.isConnected || !text || held(el)) return;
        shown = true;
        byKeyboard = keyboard;
        setTip({ el, text, key: ++key });
      };
      if (shown || Date.now() - hiddenAt < TIP_WARM_MS) show();
      else timer = setTimeout(show, delay);
    };
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = tipOf(e.target);
      if (quiet && el !== quiet) quiet = null;
      if (el) want(el, false);
      else if (current) hide();
    };
    // Out of the window.
    const onOut = (e: PointerEvent) => {
      if (!e.relatedTarget) {
        quiet = null;
        hide();
      }
    };
    const onFocusIn = (e: FocusEvent) => {
      const el = tipOf(e.target);
      if (el && el === e.target && keyboardFocus(el)) want(el, true);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (current && current === e.target) hide();
    };
    const silence = () => {
      if (current) quiet = current;
      hide();
    };
    // Esc hides it (WCAG 1.4.13). One the keyboard opened is the piece on top: that Esc is its alone.
    // One under a resting pointer just goes, and the Esc goes on to the page (stopping a turn).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !current) return;
      const mine = shown && byKeyboard;
      silence();
      if (mine) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    const onMenus = () => {
      if (current && held(current)) hide();
    };
    const off = onMenusChange(onMenus);
    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointerout', onOut);
    document.addEventListener('pointerdown', silence, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(timer);
      off();
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerout', onOut);
      document.removeEventListener('pointerdown', silence, true);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [delay]);
  // A scroll moves the bubble with its element (useFloating); only an element gone from sight hides it.
  return tip ? <TipBubble key={tip.key} anchor={tip.el} text={tip.text} onGone={() => hideRef.current()} /> : null;
}

function TipBubble({ anchor, text: first, onGone }: { anchor: HTMLElement; text: string; onGone: () => void }): VNode {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  // What it says follows its element's data-tip (a count that changes); without one, it goes.
  const [text, setText] = useState(first);
  // Watching from the moment it is drawn: a change in the next frame is not missed.
  useLayoutEffect(() => {
    const watch = new MutationObserver(() => {
      const now = anchor.dataset.tip;
      // Gone from the page (the turn ended and «Parar» went): the bubble goes with it.
      if (!anchor.isConnected || !now) onGone();
      else setText(now);
    });
    watch.observe(anchor, { attributes: true, attributeFilter: ['data-tip'] });
    watch.observe(document.body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [anchor]);
  // Its own side, or its bar's (a bar at the top of a pane opens below, over the document; the
  // collapsed rail, to the right).
  const asked = anchor.closest<HTMLElement>('[data-tip-side]')?.dataset.tipSide;
  const side = asked === 'right' || asked === 'bottom' || asked === 'left' ? asked : 'top';
  const anchorEl = useCallback(() => anchor, [anchor]);
  useFloating(anchorEl, ref, true, { side, align: 'center', menu: false, onAway: onGone });
  // Described by it only when it says more than the element's own name (an icon button's tooltip is its name).
  useLayoutEffect(() => {
    if (anchor.hasAttribute('aria-describedby')) return;
    const name = (anchor.getAttribute('aria-label') ?? anchor.textContent ?? '').trim();
    if (name.includes(text.trim())) return;
    anchor.setAttribute('aria-describedby', id);
    return () => {
      if (anchor.getAttribute('aria-describedby') === id) anchor.removeAttribute('aria-describedby');
    };
  }, [anchor, text]);
  return (
    <div ref={ref} id={id} class="ds-tooltip" role="tooltip">
      {text}
    </div>
  );
}
