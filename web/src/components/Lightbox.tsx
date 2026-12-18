import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { t } from '../store.ts';
import { Button, IconButton } from '../design/primitives.tsx';
import { FIT, CLICK_SCALE, zoomTo, wheelScale, panBy, keepInside, type View } from '../zoom.ts';

type Point = { x: number; y: number };
/** A press: on the picture or around it, and whether it has moved enough to be a drag. */
interface Press { onPicture: boolean; start: Point; last: Point; moved: boolean }
interface Pinch { dist: number; mid: Point; view: View; centre: Point }

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
/** How far a press may move and still be a click. */
const CLICK_SLOP = 4;

/**
 * A picture in large, over all of Battuta (spec 6): a dark backdrop, fitted to the
 * screen; the wheel or a click zooms (a click again fits it), dragging moves it, two fingers pinch;
 * Esc, × or a click around it closes; «Open in Files» if given. It shows a picture the page has
 * already read (a blob URL), so it reads nothing by itself. While open it has every key: none of
 * the page's shortcuts (J, K, ⌘K, Esc to stop the turn) runs behind it.
 */
export function Lightbox({ src, alt, onClose, onOpen }: { src: string; alt: string; onClose: () => void; onOpen?: () => void }) {
  const tr = t.value;
  const [v, setV] = useState<View>(FIT);
  const view = useRef(v);
  view.current = v;
  const box = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const press = useRef<Press | null>(null);
  const pinch = useRef<Pinch | null>(null);
  const closing = useRef(onClose);
  closing.current = onClose;
  // A press around the picture that ended as a click: it closes on the click itself, so on a phone
  // the click the browser makes from the tap never lands on the chat under it.
  const closeOnClick = useRef(false);
  // Gone to Files: focus stays there instead of going back to the chat.
  const keepFocus = useRef(false);
  // The room the picture has (the stage less its padding), measured on opening and on resizing.
  const room = useRef({ w: 0, h: 0 });

  /** The middle of where the picture is drawn (the stage's padding is the same on both sides). */
  const centre = (): Point => {
    const r = stage.current?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 };
  };
  /** A view kept on the screen, for the picture's fitted size and the stage's room. */
  const place = (next: View): View => {
    const img = picture.current;
    return img ? keepInside(next, { w: img.offsetWidth, h: img.offsetHeight }, room.current) : next;
  };
  const measure = () => {
    const el = stage.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    room.current = { w: el.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0'), h: el.clientHeight - parseFloat(cs.paddingTop || '0') - parseFloat(cs.paddingBottom || '0') };
  };
  const change = (f: (x: View) => View) => setV((x) => place(f(x)));

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Before anyone else's, and no further: the page behind never sees a key while this is open.
      e.stopImmediatePropagation();
      if (e.key === 'Escape') { e.preventDefault(); closing.current(); return; }
      if (e.key === 'Tab') {
        // Focus stays inside while it is open.
        const all = [...(box.current?.querySelectorAll<HTMLElement>('button') ?? [])];
        if (!all.length) return;
        const i = all.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        all[(i + (e.shiftKey ? all.length - 1 : 1)) % all.length]!.focus();
        return;
      }
      // With ⌘, Ctrl or Alt they are the browser's (its own zoom), left alone.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const zoomBy = e.key === '+' || e.key === '=' ? 1.25 : e.key === '-' ? 1 / 1.25 : null;
      if (zoomBy) { e.preventDefault(); const c = centre(); change((x) => zoomTo(x, x.scale * zoomBy, c, c)); }
      else if (e.key === '0') { e.preventDefault(); setV(FIT); }
    };
    window.addEventListener('keydown', onKey, true);
    // A smaller window or a turned phone: measured again, and the picture kept on the screen.
    measure();
    const onResize = () => { measure(); setV((x) => place(x)); };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
      if (!keepFocus.current) before?.focus?.();
    };
  }, []);
  // The wheel zooms where the pointer is, anywhere over it; the page behind does not scroll.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const at = { x: e.clientX, y: e.clientY };
      const c = centre();
      // Lines (a mouse wheel in Firefox) or pages, as pixels.
      const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1);
      change((x) => zoomTo(x, wheelScale(x.scale, dy), at, c));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  /** Two fingers from where they are now: a new start for the pinch (also when one of three lifts). */
  const startPinch = () => {
    const [a, b] = [...pointers.current.values()] as [Point, Point];
    pinch.current = { dist: Math.max(1, dist(a, b)), mid: mid(a, b), view: view.current, centre: centre() };
    if (press.current) press.current.moved = true;
  };
  const down = (e: PointerEvent) => {
    // Only the main button (a finger or a pen counts as it): a right or middle click does nothing here.
    if (e.button !== 0) return;
    const p = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, p);
    // A pointer the page no longer has, or an engine without capture: capture is only a help.
    try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch { /* the stage's own listeners still hear it */ }
    if (pointers.current.size === 1) press.current = { onPicture: e.target === picture.current, start: p, last: p, moved: false };
    else startPinch();
  };
  const move = (e: PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    const p = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, p);
    const g = pinch.current;
    if (pointers.current.size >= 2 && g) {
      const [a, b] = [...pointers.current.values()] as [Point, Point];
      const m = mid(a, b);
      const next = panBy(zoomTo(g.view, g.view.scale * (dist(a, b) / g.dist), g.mid, g.centre), m.x - g.mid.x, m.y - g.mid.y);
      setV(place(next));
      return;
    }
    const pr = press.current;
    if (!pr) return;
    if (!pr.moved && dist(p, pr.start) <= CLICK_SLOP) return;
    // The first move past the slop takes the way from the start, so the picture stays under the pointer.
    const from = pr.moved ? pr.last : pr.start;
    pr.moved = true;
    pr.last = p;
    const dx = p.x - from.x;
    const dy = p.y - from.y;
    change((x) => panBy(x, dx, dy));
  };
  const up = (e: PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (pointers.current.size >= 2) { startPinch(); return; }
    if (pointers.current.size === 1) {
      // From two fingers to one: it goes on as a drag, never as a click.
      const rest = [...pointers.current.values()][0]!;
      press.current = { onPicture: false, start: rest, last: rest, moved: true };
      pinch.current = null;
      return;
    }
    const pr = press.current;
    press.current = null;
    pinch.current = null;
    // Only a press that ended where it began is a click (not one cancelled or whose capture was lost).
    if (!pr || pr.moved || e.type !== 'pointerup') return;
    // A click on the picture zooms there (or fits it again). Around it: closes, or first fits a
    // zoomed one again (so a picture moved away never leaves a dark screen that does nothing).
    if (pr.onPicture) { const c = centre(); change((x) => (x.scale === 1 ? zoomTo(x, CLICK_SCALE, pr.start, c) : FIT)); }
    else if (view.current.scale === 1) closeOnClick.current = true;
    else setV(FIT);
  };
  const click = () => { if (closeOnClick.current) { closeOnClick.current = false; closing.current(); } };
  const openFiles = onOpen && (() => { keepFocus.current = true; onOpen(); });

  return createPortal(
    <div ref={box} class="lightbox" role="dialog" aria-modal="true" aria-label={alt}>
      <div ref={stage} class={`lightbox-stage${v.scale > 1 ? ' zoomed' : ''}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onClick={click}>
        <img ref={picture} class="lightbox-img" src={src} alt={alt} draggable={false} style={{ transform: `translate(${v.x}px, ${v.y}px) scale(${v.scale})` }} />
      </div>
      <div class="lightbox-bar">
        <span class="lightbox-title ellipsis">{alt}</span>
        {openFiles && <Button size="sm" class="lightbox-button" type="button" onClick={openFiles}>{tr('session.openInFiles')}</Button>}
        <IconButton ref={closeButton} icon="close" class="lightbox-button" label={tr('lightbox.close')} onClick={onClose} />
      </div>
      <div class="meta lightbox-hint"><span class="hint-mouse">{tr('lightbox.hintMouse')}</span><span class="hint-touch">{tr('lightbox.hintTouch')}</span></div>
    </div>,
    document.body,
  );
}
