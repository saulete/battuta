import type { ComponentChildren, VNode } from 'preact';
import { Button, IconButton, PopoverMenu } from '../../design/primitives.tsx';
import { t } from '../../store.ts';

export interface ComposerMoreMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAttach: () => void;
  onMention: () => void;
  onCommands: () => void;
  /** The engine's selectors: the model with its effort, and the permissions. */
  selectors: ComponentChildren;
  /** What only a session has: its context, «Cuándo» and, while a turn runs, stop. */
  extra?: (close: () => void) => ComponentChildren;
}

/**
 * The box on a narrow touch screen: a «+» that opens the rest of its actions, each with its name,
 * so the bar keeps only the text and «Enviar». On a phone it opens as a sheet from the bottom, the
 * same shape as the model's.
 */
export function ComposerMoreMenu({ open, onOpenChange, onAttach, onMention, onCommands, selectors, extra }: ComposerMoreMenuProps): VNode {
  const tr = t.value;
  const close = () => onOpenChange(false);
  const then = (run: () => void) => () => {
    close();
    run();
  };
  return (
    <PopoverMenu
      open={open}
      onClose={close}
      role="dialog"
      label={tr('session.moreActions')}
      side="top"
      align="left"
      sheet
      class="bt-more-menu"
      trigger={
        <Button
          variant="ghost"
          size="sm"
          icon="plus"
          class="bt-more-trigger"
          active={open}
          ariaLabel={tr('session.moreActions')}
          tip={tr('session.moreActions')}
          ariaExpanded={open}
          ariaHaspopup="dialog"
          onClick={() => onOpenChange(!open)}
        />
      }
    >
      <div class="bt-more-body">
        <div class="bt-more-head">
          <span class="bt-more-title">{tr('session.moreActions')}</span>
          <IconButton icon="close" size="sm" label={tr('common.close')} onClick={close} />
        </div>
        <Button class="bt-more-row" variant="ghost" icon="paperclip" onClick={then(onAttach)}>
          {tr('session.attach')}
        </Button>
        <Button class="bt-more-row" variant="ghost" icon="at-sign" onClick={then(onMention)}>
          {tr('session.mention')}
        </Button>
        <Button class="bt-more-row" variant="ghost" icon="slash" onClick={then(onCommands)}>
          {tr('session.commands')}
        </Button>
        <div class="ds-menu-sep" role="separator" />
        <div class="bt-more-selectors">{selectors}</div>
        {extra?.(close)}
      </div>
    </PopoverMenu>
  );
}
