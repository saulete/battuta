import type { ComponentChildren, VNode } from 'preact';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { GroupHeading } from '../../design/primitives.tsx';
import { t } from '../../store.ts';

/** A titled group of rows of the home, on its own surface. */
export function HomeGroup({ id, name, count, end, children }: { id: string; name: Key; count: number; end?: ComponentChildren; children: ComponentChildren }): VNode {
  return (
    <section class="ah-group" aria-labelledby={id}>
      <GroupHeading id={id} label={t.value(name)} count={count} end={end} />
      {children}
    </section>
  );
}
