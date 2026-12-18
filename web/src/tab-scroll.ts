/** The left and right edges of a box on screen, as getBoundingClientRect gives them. */
export interface Edges { left: number; right: number }

/**
 * Where a tab bar wider than the screen scrolls to so its open tab is whole in view,
 * with a little room beside it: unchanged when the tab already shows, the least move otherwise.
 */
export function scrollToShow(bar: Edges, tab: Edges, scrollLeft: number, room = 8): number {
  if (tab.left < bar.left) return Math.max(0, scrollLeft - (bar.left - tab.left) - room);
  if (tab.right > bar.right) return scrollLeft + (tab.right - bar.right) + room;
  return scrollLeft;
}
