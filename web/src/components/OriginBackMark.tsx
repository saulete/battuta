import type { VNode } from 'preact';
import type { OriginBack } from '../session-origin.ts';
import { Button } from '../design/primitives.tsx';
import { t } from '../store.ts';

/**
 * «‹ origin» in a session's header (4C), and the arrow when the text link has no room (a phone, or
 * a narrow header). The link keeps its `href` (a new tab opens there) and goes through `back.go`,
 * which also puts the focus back on the section it returns to.
 */
export function OriginBackMark({ back, onMobileInbox }: { back?: OriginBack; onMobileInbox?: () => void }): VNode | null {
  const tr = t.value;
  if (!back && !onMobileInbox) return null;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        icon="chevron-left"
        class={back ? 'bt-mobile-back-btn bt-origin-back-btn' : 'bt-mobile-back-btn'}
        ariaLabel={back ? tr('session.backTo', { name: back.label }) : tr('session.back')}
        onClick={back ? back.go : onMobileInbox}
      />
      {back ? (
        <a
          class="bt-session-crumb bt-session-back"
          href={back.href}
          aria-label={tr('session.backTo', { name: back.label })}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            back.go();
          }}
        >
          <span aria-hidden="true">‹</span> {back.label}
        </a>
      ) : null}
    </>
  );
}
