import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button, Input, PopoverMenu } from '../../design/primitives.tsx';
import { t } from '../../store.ts';
import { laterFor } from './session-state.ts';

/** When the message goes in while a turn runs: now or at its end. It comes before «Programar». */
export type SendMode = 'now' | 'after';

export interface SendWhenProps {
  /** The session whose scheduled-send menu this is («Programar un mensaje» opens it). */
  sessionId: string;
  /** A turn is running: the menu offers «Ahora / Al acabar» above «Programar». */
  running: boolean;
  mode: SendMode;
  onMode: (mode: SendMode) => void;
  /** Schedules this message: the box writes it, this only closes the menu and asks. */
  onSchedule: (at: number) => void;
  /** Where «Programar un mensaje» leaves the person: the box, ready to write. */
  focusBox: () => void;
  /** Its name next to the clock: in the «+» menu every action says what it is. */
  showName?: boolean;
  /** Open it as soon as it is drawn: «Programar un mensaje…» on a phone, inside the «+» sheet. */
  startOpen?: boolean;
  /**
   * Registers this menu as the one «Programar un mensaje…» opens. Off inside the «+» sheet: there
   * the box's frame owns it, so it also works while the sheet is closed.
   */
  registerLater?: boolean;
}

interface WhenOptionProps {
  checked: boolean;
  label: string;
  onPick: () => void;
}

function WhenOption({ checked, label, onPick }: WhenOptionProps): VNode {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      class={`menu-item mode-item${checked ? ' on' : ''}`}
      onClick={onPick}
    >
      <span class="mode-text">
        <span class="mode-name">{label}</span>
      </span>
      {checked ? <DesignIcon name="check" size={14} class="tick" /> : null}
    </button>
  );
}

/**
 * The box's «Cuándo» control: the clock that schedules the message («Más tarde») and, while a turn
 * runs, the mode that decides whether it goes in now or at the turn's end. One control, one menu.
 */
export function SendWhen({ sessionId, running, mode, onMode, onSchedule, focusBox, showName = false, startOpen = false, registerLater = true }: SendWhenProps): VNode {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [customAt, setCustomAt] = useState('');
  const focusBoxNow = useRef(focusBox);
  focusBoxNow.current = focusBox;

  const close = () => {
    setOpen(false);
    setCustom(false);
  };

  // «Programar un mensaje», from the session's ···: this menu, with the box ready to write.
  useEffect(() => {
    if (!registerLater) return;
    const openFn = () => {
      setOpen(true);
      focusBoxNow.current();
    };
    laterFor.open = openFn;
    return () => {
      if (laterFor.open === openFn) laterFor.open = null;
    };
  }, [sessionId, registerLater]);

  // «Programar un mensaje…» on a phone opens the box's «+» sheet; the clock comes in already open.
  useEffect(() => {
    if (startOpen) setOpen(true);
  }, [startOpen]);

  const tonight = new Date();
  tonight.setHours(22, 0, 0, 0);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);

  const pickLater = (ms: number) => {
    close();
    onSchedule(ms);
  };

  const pickMode = (next: SendMode) => {
    onMode(next);
    close();
  };

  const name = running ? tr('later.when', { mode: tr(mode === 'after' ? 'session.after' : 'session.now') }) : tr('later.button');

  return (
    <PopoverMenu
      open={open}
      onClose={close}
      align="right"
      role="menu"
      label={running ? tr('session.whenSend') : tr('routines.schedule.title')}
      side="top"
      class="bt-popover bt-later-menu"
      trigger={
        <Button
          class="bt-when-btn"
          variant="ghost"
          size="sm"
          icon="clock"
          active={open || (running && mode === 'after')}
          ariaLabel={name}
          tip={running ? tr('later.whenHint') : tr('later.hint')}
          ariaExpanded={open}
          ariaHaspopup="menu"
          onClick={() => setOpen((v) => !v)}
        >
          {showName ? name : running && mode === 'after' ? tr('session.after') : null}
        </Button>
      }
    >
      {running ? (
        <>
          <span key="when-head" class="menu-info">{tr('session.whenSend')}</span>
          <WhenOption key="now" checked={mode === 'now'} label={tr('session.now')} onPick={() => pickMode('now')} />
          <WhenOption key="after" checked={mode === 'after'} label={tr('session.after')} onPick={() => pickMode('after')} />
          <div key="sep" role="separator" class="ds-menu-sep" />
          <span key="schedule-head" class="menu-info">{tr('later.schedule')}</span>
        </>
      ) : (
        <span key="later-head" class="menu-info">{tr('routines.schedule.title')}</span>
      )}
      <button key="in15" type="button" role="menuitem" class="menu-item" onClick={() => pickLater(Date.now() + 15 * 60_000)}>
        {tr('later.in15')}
      </button>
      <button key="in1h" type="button" role="menuitem" class="menu-item" onClick={() => pickLater(Date.now() + 60 * 60_000)}>
        {tr('later.in1h')}
      </button>
      {tonight.getTime() > Date.now() + 10 * 60_000 ? (
        <button key="tonight" type="button" role="menuitem" class="menu-item" onClick={() => pickLater(tonight.getTime())}>
          {tr('later.tonight')}
        </button>
      ) : null}
      <button key="tomorrow" type="button" role="menuitem" class="menu-item" onClick={() => pickLater(tomorrow.getTime())}>
        {tr('later.tomorrow')}
      </button>
      {custom ? (
        <div key="custom" class="bt-later-custom">
          <Input
            class="bt-later-input"
            type="datetime-local"
            autoFocus
            value={customAt}
            aria-label={tr('routines.schedule.at')}
            onInput={(e) => setCustomAt((e.target as HTMLInputElement).value)}
          />
          <Button
            variant="primary"
            size="sm"
            disabled={!customAt || !(new Date(customAt).getTime() > Date.now())}
            onClick={() => pickLater(new Date(customAt).getTime())}
          >
            {tr('routines.schedule.go')}
          </Button>
        </div>
      ) : (
        <button key="pick" type="button" role="menuitem" class="menu-item" onClick={() => setCustom(true)}>
          {tr('later.pick')}
        </button>
      )}
      <span key="foot" class="menu-info menu-foot">{tr('later.note')}</span>
    </PopoverMenu>
  );
}
