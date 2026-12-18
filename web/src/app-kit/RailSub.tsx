import type { ComponentChildren, VNode } from 'preact';

/**
 * One of an app's own places in the rail, unfolded beneath it (`AppRail.subs`): a row with its name,
 * an optional number after it, and an optional dot before it (`dot` false: an empty one, to keep the
 * column). `deep`: a place inside the one above.
 */
export function RailSub({ label, active, onClick, extra, dot, deep = false }: {
  label: string;
  active: boolean;
  onClick: () => void;
  extra?: ComponentChildren;
  dot?: boolean;
  deep?: boolean;
}): VNode {
  return (
    <li>
      <button type="button" class={`bt-rail-item bt-rail-sub${deep ? ' bt-rail-sub--deep' : ''}${active ? ' is-active' : ''}`} aria-current={active ? 'page' : undefined} onClick={onClick}>
        {dot !== undefined ? <span class={`bt-rail-sub-dot${dot ? ' is-waiting' : ''}`} aria-hidden="true" /> : null}
        <span class="bt-rail-item-label">{label}</span>
        {extra}
      </button>
    </li>
  );
}
