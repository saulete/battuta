import type { VNode } from 'preact';
import { focusArrival, go, inboxHref, routeQuery, t } from '../store.ts';
import { parseOrigin } from '../origin.ts';
import { originBack, type OriginBack } from '../session-origin.ts';

/**
 * «‹ origin» at the top of Entregables when the section was opened from outside: Te toca or a
 * section. `from` is read from the address, so a reload, a link and «atrás» keep it. No `from`, or
 * one whose section is gone: no way back is drawn.
 */
export function DeliverablesBack(): VNode | null {
  const tr = t.value;
  const from = parseOrigin(routeQuery.value.get('from'));
  if (!from || from.kind === 'deliverables') return null;
  const back: OriginBack | null = from.kind === 'inbox'
    ? { label: tr('rail.yourTurn'), href: inboxHref(from.projectId), go: () => { focusArrival(); go('your-turn', undefined, undefined, from.projectId ? { project: from.projectId } : undefined); } }
    : originBack(from);
  if (!back) return null;
  return (
    <a
      class="ds-btn ds-btn--link bt-deliv-back"
      href={back.href}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        back.go();
      }}
    >
      <span aria-hidden="true">‹</span> {back.label}
    </a>
  );
}
