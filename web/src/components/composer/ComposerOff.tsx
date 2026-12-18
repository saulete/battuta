import type { VNode } from 'preact';
import { t } from '../../store.ts';
import '../composers.css';

/**
 * The box when nothing can be written here (a session read-only, one outside Battuta, a cloud run):
 * the same card, off, with why in its placeholder and, when there is more to say, in the line under it.
 */
export function ComposerOff({ placeholder, reason, rows = 3 }: { placeholder: string; reason?: string; rows?: number }): VNode {
  return (
    <div class="bt-composer-wrap">
      <div class="bt-composer-card is-disabled">
        <textarea class="bt-composer-textarea" rows={rows} disabled placeholder={placeholder} aria-label={t.value('session.message')} />
      </div>
      {/* It never changes while shown, so it wraps rather than being cut: its end is readable on a phone. */}
      {reason ? <span class="ds-meta bt-composer-foot">{reason}</span> : null}
    </div>
  );
}
