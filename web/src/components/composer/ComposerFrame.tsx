import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { t } from '../../store.ts';
import { Button, useMedia } from '../../design/primitives.tsx';
import { AttachList, addAttachments, pastedFiles } from '../Attachments.tsx';
import { CommandMenu, commandOptionId } from '../CommandMenu.tsx';
import { ComposerMoreMenu } from './ComposerMoreMenu.tsx';
import { mentionText, type ComposerInput } from './useComposerInput.ts';
import '../composers.css';

export interface ComposerFrameProps {
  input: ComposerInput;
  text: string;
  placeholder: string;
  rows: number;
  autoFocus?: boolean;
  /** The error under the box, by id, for the box's description. */
  errorId?: string;
  files: File[];
  setFiles: (files: File[]) => void;
  /** The row above the text: where a launch goes; in an app's project, its suggestions. */
  context?: ComponentChildren;
  /** A line under the context row (why the place was chosen). */
  why?: string | null;
  /** The engine's selectors, after the clip, `@` and `/`. */
  selectors: ComponentChildren;
  /** The right of the bar: what sends, and what goes with it. */
  right: ComponentChildren;
  error?: ComponentChildren;
  note?: ComponentChildren;
  /** The line under the box: one line of one height, its whole text in the tooltip. Not on a touch screen. */
  foot: string;
  narrow?: boolean;
  cardClass?: string;
  /** Folds to one line (the text and the right side) until it is used: see `useUnfolded`. */
  compact?: boolean;
  /**
   * A narrow touch screen: the bar keeps the text, «Enviar» and a «+», and the rest of the actions
   * (attach, `@`, `/`, the selectors and `more`) open in a sheet of their own, each with its name.
   */
  touchBar?: boolean;
  /** What the «+» opens after the common actions: a session's context, «Cuándo» and stop. */
  more?: (close: () => void, startClock: boolean) => ComponentChildren;
  /**
   * Registers what «Programar un mensaje…» opens: on a phone, the «+» sheet with «Cuándo» already
   * out; null while this box is not the one that owns it.
   */
  onLater?: (open: (() => void) | null) => void;
}

/**
 * The compact box unfolds when it is used (focus in its text, a press inside it, text or files) and
 * folds back only when it is empty, the focus is not in it, and the person went elsewhere: the click
 * of a press outside it (never at the press itself, so nothing moves under the pointer) or the
 * keyboard's focus outside it. Its menus are inside it in the page (the floating layer keeps them
 * there), so choosing in one keeps it open.
 */
function useUnfolded(compact: boolean, wrap: { current: HTMLElement | null }, used: boolean): [boolean, () => void] {
  const [opened, setOpened] = useState(false);
  const usedNow = useRef(used);
  usedNow.current = used;
  useEffect(() => {
    if (!compact || !opened) return;
    let pressing = false;
    const outside = (target: EventTarget | null) => {
      const w = wrap.current;
      return !!w && target instanceof Node && !w.contains(target);
    };
    const fold = () => {
      const w = wrap.current;
      if (w && !usedNow.current && !w.contains(document.activeElement)) setOpened(false);
    };
    const down = (e: Event) => {
      pressing = outside(e.target);
    };
    const up = () => {
      setTimeout(() => {
        pressing = false;
      }, 0);
    };
    const click = (e: Event) => {
      pressing = false;
      if (outside(e.target)) fold();
    };
    const focus = (e: Event) => {
      if (!pressing && outside(e.target)) fold();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('click', click, true);
    document.addEventListener('focusin', focus, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('focusin', focus, true);
    };
  }, [compact, opened]);
  return [!compact || opened || used, () => setOpened(true)];
}

/**
 * The box both modes draw: the card, its attachments, the text, the bar (clip, `@`, `/`, the engine's
 * selectors, and the right side the mode brings), the `/` and `@` menus, and the line of keys.
 */
export function ComposerFrame(p: ComposerFrameProps): VNode {
  const tr = t.value;
  const { input } = p;
  const fileInput = useRef<HTMLInputElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const addFiles = (list: FileList | File[] | null) => p.setFiles(addAttachments(p.files, list));
  const menu = input.menu;
  const [open, unfold] = useUnfolded(!!p.compact, wrap, p.text !== '' || p.files.length > 0);
  // A finger has no Enter, Shift or Tab to read about: on a touch screen the line of keys is not drawn.
  const touch = useMedia('(pointer: coarse)');
  const [moreOpen, setMoreOpen] = useState(false);
  const [startClock, setStartClock] = useState(false);
  const setMore = (next: boolean) => {
    setMoreOpen(next);
    if (!next) setStartClock(false);
  };
  // «Programar un mensaje…» from the session's ···: with the sheet closed its «Cuándo» is not in the
  // page, so the box opens it with the clock already out. On the desk, the clock registers itself.
  useEffect(() => {
    if (!p.touchBar || !p.onLater) return;
    const openLater = () => {
      setMoreOpen(true);
      setStartClock(true);
    };
    p.onLater(openLater);
    return () => p.onLater?.(null);
  }, [p.touchBar, p.onLater]);
  // The sheet belongs to a phone: leaving that width closes it instead of bringing it back open.
  useEffect(() => {
    if (!p.touchBar) setMore(false);
  }, [p.touchBar]);

  return (
    <div
      ref={wrap}
      class={`bt-composer-wrap${p.narrow ? ' is-narrow' : ''}${open ? '' : ' is-compact'}`}
      onPointerDown={unfold}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        addFiles(e.dataTransfer?.files ?? null);
      }}
    >
      <div class={`bt-composer-card${p.cardClass ? ` ${p.cardClass}` : ''}`}>
        {open && p.context ? <div class="bt-launch-context">{p.context}</div> : null}
        {open && p.why ? <span class="ds-meta bt-launch-why">{p.why}</span> : null}
        {open ? <AttachList files={p.files} onRemove={(i) => p.setFiles(p.files.filter((_, j) => j !== i))} /> : null}
        <textarea
          ref={input.area}
          class="bt-composer-textarea"
          rows={open ? p.rows : 1}
          autoFocus={p.autoFocus}
          value={p.text}
          placeholder={p.placeholder}
          aria-label={tr('session.message')}
          aria-describedby={p.error && p.errorId ? p.errorId : undefined}
          aria-controls={menu ? input.menuId : undefined}
          aria-activedescendant={menu ? commandOptionId(input.menuId, menu.at) : undefined}
          onInput={input.onInput}
          onFocus={() => {
            unfold();
            input.onFocus();
          }}
          onBlur={input.onBlur}
          onPaste={(e) => {
            const fs = pastedFiles(e);
            if (fs.length) addFiles(fs);
          }}
          onKeyDown={input.onKeyDown}
        />
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles((e.target as HTMLInputElement).files);
            (e.target as HTMLInputElement).value = '';
          }}
        />
        {/* One bar in both states: folded it shows only its right side, so what is pressed to
            unfold it (Crear) is the same button when its click arrives. */}
        <div class="bt-composer-bar">
          {open ? (
            p.touchBar ? (
              <div class="bt-composer-left">
                <ComposerMoreMenu
                  open={moreOpen}
                  onOpenChange={setMore}
                  selectors={p.selectors}
                  extra={p.more ? (close) => p.more!(close, startClock) : undefined}
                  onAttach={() => fileInput.current?.click()}
                  onMention={() => input.insert('@')}
                  onCommands={() => input.insert('/')}
                />
              </div>
            ) : (
              <div class="bt-composer-left">
                <Button
                  variant="ghost"
                  size="sm"
                  icon="paperclip"
                  ariaLabel={tr('session.attach')}
                  tip={tr('session.attach')}
                  onClick={() => fileInput.current?.click()}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  icon="at-sign"
                  ariaLabel={tr('session.mention')}
                  tip={tr('session.mention')}
                  onClick={() => input.insert('@')}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  icon="slash"
                  ariaLabel={tr('session.commands')}
                  tip={tr('session.commands')}
                  onClick={() => input.insert('/')}
                />
                <span class="bt-bar-sep" aria-hidden="true" />
                {p.selectors}
              </div>
            )
          ) : null}
          <div class="bt-composer-right">{p.right}</div>
        </div>
      </div>

      {menu?.kind === 'command' ? (
        <CommandMenu id={input.menuId} class="bt-composer-popup" lines={menu.lines} at={menu.at} onPick={input.pick} />
      ) : null}

      {menu?.kind === 'mention' ? (
        <ul id={input.menuId} class="bt-composer-popup" role="listbox" aria-label={tr('session.mention')}>
          {menu.files.map((f, i) => (
            <li
              key={mentionText(f)}
              id={commandOptionId(input.menuId, i)}
              role="option"
              aria-selected={i === menu.at}
              class={`bt-mention-row${i === menu.at ? ' is-active' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                input.pick(i);
              }}
            >
              <span class={typeof f === 'string' ? 'ds-mono' : undefined}>{typeof f === 'string' ? f.split('/').pop() : f.label}</span>
              <span class="ds-meta">{typeof f === 'string' ? f : f.meta}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {p.note}
      {p.error}

      {open && !touch ? (
        <span class="ds-meta bt-composer-foot bt-composer-keys" data-tip={p.foot}>
          {p.foot}
        </span>
      ) : null}
    </div>
  );
}
