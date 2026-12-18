import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import type { IconName } from '../design/Icon.tsx';
import { LAYOUT, NARROW_QUERY, computeWorkspaceColumns } from '../design/layout.ts';
import { Button, CanvasBar, IconButton, WorkTabs } from '../design/primitives.tsx';
import { t, type Tab } from '../store.ts';
import { setWorkCanvasOpen } from './rail-fold.ts';
import './shell.css';

export interface WorkTabItem {
  id: Tab;
  label: string;
  icon: IconName;
  badge?: number;
  disabled?: boolean;
  disabledReason?: string;
}

export interface WorkspaceSplitProps {
  inbox: ComponentChildren;
  work: ComponentChildren;
  chat: ComponentChildren;
  workTabs: readonly WorkTabItem[];
  activeWork: Tab | null;
  onSelectWork: (tab: Tab) => void;
  onCloseWork: () => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  isMobile?: boolean;
  mobilePane?: 'inbox' | 'work' | 'chat';
  onBackToChat?: () => void;
  /** No list beside the session (4C): the chat and the canvas take the room. */
  noList?: boolean;
}

/** Below `LAYOUT.mobileBp` the split shows one column at a time; `explicit` overrides the media query. */
export function useIsMobile(explicit?: boolean): boolean {
  const query = NARROW_QUERY;
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false,
  );

  useEffect(() => {
    if (explicit !== undefined || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    setMatches(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [explicit, query]);

  return explicit ?? matches;
}

/**
 * Spatial workspace split enforcing the anti-4-columns invariant via `computeWorkspaceColumns`.
 * Inbox and work are never mounted simultaneously; active work tab shows text, inactive tabs show icon + `data-tip`.
 */
export function WorkspaceSplit({
  inbox,
  work,
  chat,
  workTabs,
  activeWork,
  onSelectWork,
  onCloseWork,
  fullscreen,
  onToggleFullscreen,
  isMobile: explicitMobile,
  mobilePane,
  onBackToChat,
  noList,
}: WorkspaceSplitProps): VNode {
  const tr = t.value;
  const isMobile = useIsMobile(explicitMobile);
  const effectiveWork = activeWork === 'chat' ? null : activeWork;
  const cols = computeWorkspaceColumns({
    workPanel: effectiveWork,
    workFullscreen: fullscreen,
    isMobile,
    mobilePane,
    noList,
  });
  // With its canvas open on a computer the rail folds (rail-fold.ts): never four columns.
  const canvasOpen = cols.showWork && !isMobile;
  // Before the browser paints: no frame with the wide rail beside the canvas.
  useLayoutEffect(() => { setWorkCanvasOpen(canvasOpen); }, [canvasOpen]);
  useLayoutEffect(() => () => setWorkCanvasOpen(false), []);

  return (
    <div class="bt-workspace">
      {cols.showInbox ? (
        <section
          class="bt-col-inbox"
          data-pane="inbox"
          // The mark of the top bar sends the focus here when the Bandeja is already the screen.
          tabIndex={-1}
          style={isMobile ? undefined : { width: `${LAYOUT.inboxW}px` }}
        >
          {inbox}
        </section>
      ) : null}

      {cols.showWork ? (
        <section
          class={`bt-col-work${cols.workFull ? ' is-full' : ''}`}
          data-pane="work"
          style={cols.workFull ? { flex: '1 1 100%' } : { flex: `${LAYOUT.workPct} 1 0` }}
        >
          <CanvasBar
            class="bt-work-toolbar"
            label={tr('shell.workspaceCanvas')}
            start={
              <Button
                variant="ghost"
                size="sm"
                icon="menu"
                ariaLabel={tr(noList ? 'shell.backToChat' : 'shell.backToInbox')}
                tip={tr(noList ? 'shell.backToChat' : 'shell.backToInbox')}
                onClick={onCloseWork}
              />
            }
            tabs={
              <WorkTabs
                label={tr('shell.workspaceTabs')}
                tabs={workTabs}
                active={effectiveWork}
                onSelect={onSelectWork}
              />
            }
            end={
              <>
                {isMobile && onBackToChat ? (
                  <Button variant="ghost" size="sm" onClick={onBackToChat}>
                    {tr('shell.backToChat')}
                  </Button>
                ) : null}
                {/* On a phone the work panel already fills the screen: «Ampliar» would do nothing. */}
                {isMobile ? null : (
                  <IconButton
                    icon={fullscreen ? 'shrink' : 'expand'}
                    label={tr(fullscreen ? 'shell.exitFullscreen' : 'design.geometryFull')}
                    pressed={fullscreen}
                    onClick={onToggleFullscreen}
                  />
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  icon="close"
                  ariaLabel={tr('shell.closeWorkPanel')}
                  tip={tr('shell.closeWorkPanel')}
                  onClick={onCloseWork}
                />
              </>
            }
          />

          <div class="bt-work-body">{work}</div>
        </section>
      ) : null}

      {cols.showChat ? (
        <section
          class="bt-col-chat"
          data-pane="chat"
          style={
            isMobile
              ? undefined
              : cols.showWork
                ? { flex: `${LAYOUT.chatPct} 1 0`, minWidth: `${LAYOUT.chatMin}px`, maxWidth: `${LAYOUT.chatMax}px` }
                : { flex: '1 1 0', minWidth: `${LAYOUT.chatMin}px` }
          }
        >
          {chat}
        </section>
      ) : null}
    </div>
  );
}
