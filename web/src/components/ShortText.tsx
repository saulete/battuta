import { shortTitle } from '../../../src/shared/tool-view.ts';

/** The most of the whole text a hover shows (the rest is in the unfolded row). */
const HOVER_MAX = 300;

/**
 * A command's or a background task's short title: the description, else the first line with
 * «…». When it leaves something out, the whole text is in the accessible name (after the description,
 * when there is one) and, cut, on hover. The same for both assistants; never for a permission card.
 */
export function ShortText({ text, description, class: cls }: { text: string | null | undefined; description?: string | null | undefined; class?: string }) {
  const short = shortTitle(text, description);
  const whole = (text ?? '').trim();
  if (!whole || short === whole) return <span class={cls}>{short}</span>;
  const said = description?.trim() ? `${short}: ${whole}` : whole;
  // `short-text`: the hidden whole text is placed inside this span, so the box that cuts the title
  // cuts it too. Placed where the long text would end, it widened the chat's scroll sideways.
  return (
    <span class={`short-text${cls ? ` ${cls}` : ''}`} title={whole.length > HOVER_MAX ? `${whole.slice(0, HOVER_MAX)}…` : whole}>
      <span aria-hidden="true">{short}</span><span class="sr-only">{said}</span>
    </span>
  );
}
