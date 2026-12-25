import { useEffect, useRef } from 'preact/hooks';
import { signal } from '@preact/signals';
import { routeQuery, routeRest } from '../store.ts';
import { norm } from '../text-match.ts';
import type { Section } from './settings-sections.ts';
import { optionTarget } from './settings-options.ts';

/**
 * Taking the person to one block or one option of an Ajustes page: it scrolls there, marks it and gives it
 * the focus. The pages read their data as they open, so what is looked for may take a moment to be drawn.
 */

const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], summary, [contenteditable="true"]';
const NAMES = 'label, legend, h2, h3, h4, button, a, summary, span, strong, [aria-label]';
/** How long it stays on it while the page's data arrives, how long without anything new is a page done, and how long the mark stays. */
const WAIT_MS = 6_000;
const QUIET_MS = 700;
const MARK_MS = 4_000;
/** What a person does with the page: from then on it is theirs. */
const BY_HAND = ['pointerdown', 'keydown', 'wheel', 'touchmove'] as const;

const clean = (s: string | null): string => norm((s ?? '').replace(/\s+/g, ' ').trim());

/** The first thing under `root` that carries this text as its name; whole first, then as a beginning. */
export function findOption(root: ParentNode, text: string): HTMLElement | null {
  const want = clean(text);
  const all = [...root.querySelectorAll<HTMLElement>(NAMES)];
  const named = (is: (s: string) => boolean) => all.find((el) => is(clean(el.getAttribute('aria-label'))) || is(clean(el.textContent)));
  return named((s) => s === want) ?? named((s) => s.startsWith(want)) ?? null;
}

/** The control a name belongs to: itself, what it labels, or the first of its row. */
export function controlOf(el: HTMLElement): HTMLElement | null {
  if (el.matches(FOCUSABLE)) return el;
  const inside = el.querySelector<HTMLElement>(FOCUSABLE);
  if (inside) return inside;
  const root = el.ownerDocument;
  const labelled = el.getAttribute('for') ? root.getElementById(el.getAttribute('for')!) : el.id ? root.querySelector<HTMLElement>(`[aria-labelledby~="${el.id}"]`) : null;
  if (labelled) return labelled.matches(FOCUSABLE) ? labelled : labelled.querySelector<HTMLElement>(FOCUSABLE);
  return el.closest<HTMLElement>('.ds-field, .st-line, .st-inline, .st-row, .mst-rule, label')?.querySelector<HTMLElement>(FOCUSABLE) ?? null;
}

/** Opens what keeps it out of sight: a folded sheet or a closed detail. */
function unfold(el: HTMLElement): void {
  for (let d = el.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
  el.closest('.ds-sheet--folded')?.querySelector<HTMLElement>('.ds-sheet-fold')?.click();
}

/** Counts what was asked for again at the address that is already open: the page goes to it once more. */
export const again = signal(0);
export const askAgain = (): void => { again.value += 1; };

/** The row of «Avanzado» last opened, to come back to it. */
let lastRow = '';
export const opened = (href: string): void => { lastRow = href; };

/** What the page goes to: its place, and what takes the focus. */
interface Goal { el: HTMLElement; focus: HTMLElement; block: ScrollLogicalPosition; mark: boolean }

/** A section's title: the one the page paints over it, or the one its content says. */
function titleOf(section: Section): Goal | null {
  const block = document.getElementById(`st-${section}`);
  const el = document.getElementById(`st-${section}-title`) ?? block?.querySelector<HTMLElement>('h2, h3') ?? null;
  return el ? { el, focus: el, block: 'start', mark: false } : null;
}

/**
 * Goes to what the address names: `?option=` looks for that option, `/key` for the key of Claude Code, and a
 * block that is not the first of its page is opened on its title. What is above may still be reading its
 * data, so it stays on it until the page settles, and lets go as soon as the person does something.
 */
export function useGoTo(section: Section, first: boolean): void {
  const option = routeQuery.value.get('option');
  const key = section === 'providers' && routeRest.value === 'key';
  const times = again.value;
  useEffect(() => {
    const body = document.getElementById('st-body');
    if (!body) return;
    const target = option ? optionTarget(section, option) : key ? optionTarget('providers', 'settings.assistantHow') : null;
    if (!target && first) return;
    const find = (settled: boolean): Goal | null => {
      if (!target) return titleOf(section);
      const field = key ? document.getElementById('entry-key') : null;
      if (field) return { el: field, focus: field, block: 'center', mark: true };
      if (key && !settled) return null;
      // The option itself; only when the page is done and does not have it, what is nearest.
      for (const text of settled ? target.texts : target.texts.slice(0, 1)) {
        const el = findOption(document.getElementById(`st-${section}`) ?? body, text);
        if (el) return { el, focus: controlOf(el) ?? el, block: 'center', mark: true };
      }
      return settled ? titleOf(section) : null;
    };
    let goal: Goal | null = null;
    let landed = false;
    /** What it went to is only the nearest: the option itself, if it comes later, takes its place. */
    let nearest = false;
    const place = (settled: boolean) => {
      // Drawn again by its data: the new one is looked for.
      if (goal && !goal.el.isConnected) goal = null;
      const exact = !goal || nearest ? find(false) : null;
      const now = exact ?? goal ?? (settled ? find(true) : null);
      if (!now) return;
      if (now !== goal && now.el !== goal?.el) {
        goal = now;
        landed = false;
        nearest = !exact;
        unfold(now.el);
        if (now.focus === now.el && !now.el.matches(FOCUSABLE) && !now.el.hasAttribute('tabindex')) now.el.tabIndex = -1;
        if (now.mark) { now.el.classList.add('st-found'); setTimeout(() => now.el.classList.remove('st-found'), MARK_MS); }
      }
      if (!landed || !document.activeElement || document.activeElement === document.body) {
        now.focus.focus({ preventScroll: true });
        landed = document.activeElement === now.focus;
      }
      now.el.scrollIntoView?.({ block: now.block });
    };
    const seen = new MutationObserver(() => { place(false); clearTimeout(quiet); quiet = setTimeout(() => place(true), QUIET_MS); });
    const stop = () => { seen.disconnect(); clearTimeout(quiet); clearTimeout(end); for (const e of BY_HAND) window.removeEventListener(e, stop, true); };
    // Nothing new drawn for a moment: what it does not have by now, it does not have.
    let quiet = setTimeout(() => place(true), QUIET_MS);
    const end = setTimeout(() => { place(true); stop(); }, WAIT_MS);
    for (const e of BY_HAND) window.addEventListener(e, stop, true);
    seen.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] });
    place(false);
    return stop;
  }, [section, option, key, first, times]);
}

/**
 * The keyboard's place when the row pressed goes away with its page: the title of the one that opens, and on
 * «Avanzado» again the row it was opened from. Whoever has the focus somewhere keeps it.
 */
export function useKeepPlace(section: Section): void {
  const before = useRef(section);
  useEffect(() => {
    const was = before.current;
    before.current = section;
    const title = document.querySelector<HTMLElement>('.st-page .ds-page-title');
    // The title keeps it by itself from the page before: no one's choice either.
    if (was === section || (document.activeElement && document.activeElement !== document.body && document.activeElement !== title)) return;
    const rows = section === 'advanced' ? [...document.querySelectorAll<HTMLElement>('#st-body a.ds-row')] : [];
    const own = `#/settings/${was}`;
    const row = rows.find((a) => a.getAttribute('href') === lastRow && lastRow.split('?')[0] === own) ?? rows.find((a) => a.getAttribute('href') === own);
    const to = row ?? title;
    if (!to) return;
    if (!row) to.tabIndex = -1;
    to.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: 'center' });
  }, [section]);
}
