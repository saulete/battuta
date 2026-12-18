import type { VNode } from 'preact';
import { t } from '../store.ts';
import { DesignIcon, ICON_NAMES } from './Icon.tsx';
import { Sheet } from './sheets.tsx';

/** The icon set, every name with its mark: the whole door in one sheet. */
export function DesignIcons(): VNode {
  const tr = t.value;
  return (
    <Sheet title={tr('design.iconsTitle')} subtitle={`${ICON_NAMES.length}`}>
      <div class="design-row-wrap">
        {ICON_NAMES.map((name) => (
          <span key={name} class="ds-badge" data-tip={name}>
            <DesignIcon name={name} size={16} />
            <span class="ds-mono">{name}</span>
          </span>
        ))}
      </div>
    </Sheet>
  );
}
