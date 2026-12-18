import type { ComponentChildren } from 'preact';
import { StatusBadge, badgeTone } from '../design/primitives.tsx';

/** The small state chip of Ajustes › Conectores, on the StatusBadge piece. */
export function Chip({ tone, children }: { tone?: 'ok' | 'attn' | 'accent' | 'bad'; children: ComponentChildren }) {
  return <StatusBadge tone={badgeTone(tone)}>{children}</StatusBadge>;
}
