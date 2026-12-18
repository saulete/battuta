/**
 * Where the pinned detail card goes: next to its chip, above it when there is room and below it
 * otherwise, and always inside the panel. Pure maths so jsdom can test the flip and the clamps
 * without a layout.
 */
export type TipBox = { left: number; top: number; width: number; height: number };

export type TipPlacement = { left: number; top: number };

export function placeTip({ panel, anchor, card, gap = 8, margin = 8 }: {
  panel: { width: number; height: number };
  anchor: TipBox;
  card: { width: number; height: number };
  gap?: number;
  margin?: number;
}): TipPlacement {
  const maxLeft = Math.max(margin, panel.width - card.width - margin);
  const left = Math.min(Math.max(margin, anchor.left + anchor.width / 2 - card.width / 2), maxLeft);
  const above = anchor.top - card.height - gap;
  const below = anchor.top + anchor.height + gap;
  const wanted = above >= margin ? above : below;
  const maxTop = Math.max(margin, panel.height - card.height - margin);
  const top = Math.min(Math.max(margin, wanted), maxTop);
  return { left, top };
}
