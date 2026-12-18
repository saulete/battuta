import { useState } from 'preact/hooks';
import type { MailFolderView } from '../../../../src/shared/mail.ts';
import { DesignIcon, type IconName } from '../../design/Icon.tsx';
import { Button, PopoverMenu } from '../../design/primitives.tsx';
import { mailFolders } from '../../mail.ts';
import { t } from '../../store.ts';

/** Folders a message cannot be moved into from here: Drafts, Sent, Spam (its label moves it) and the starred view. */
const NOT_TARGETS = new Set(['drafts', 'sent', 'junk', 'flagged']);

/** The folders «Mover a» offers for one account: every one it can open, but where the thread already is. */
export function moveTargets(folders: readonly MailFolderView[], account: string, current: string | null): MailFolderView[] {
  const out = folders.filter((f) => f.account === account && f.selectable && !NOT_TARGETS.has(f.role ?? '') && f.name !== current);
  // Recibidos first, then the rest in the server's order.
  return [...out.filter((f) => f.role === 'inbox'), ...out.filter((f) => f.role !== 'inbox')];
}

const iconOf = (role: string | null): IconName =>
  role === 'inbox' ? 'inbox' : role === 'trash' ? 'trash' : role === 'archive' || role === 'all' ? 'archive' : 'folder';

/**
 * «Mover a»: a button with the account's folders under it, as the column nests them. The threads
 * of several accounts have no folder in common: it is off, and says why.
 */
export function MailMoveMenu({ account, current, disabled, side = 'bottom', onPick }: {
  /** The account of the chosen threads, or null when they are of several. */
  account: string | null;
  /** Where it opens when there is room: above from the selection bar, at the foot of the list. */
  side?: 'top' | 'bottom';
  /** The folder on screen, left out of the list. */
  current: string | null;
  disabled?: boolean;
  onPick: (folder: string) => void;
}): preact.JSX.Element {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const targets = account ? moveTargets(mailFolders.value, account, current) : [];
  const off = !account ? tr('mail.moveToMixed') : !targets.length ? tr('mail.moveToNone') : undefined;
  return (
    <PopoverMenu
      open={open}
      onClose={() => setOpen(false)}
      label={tr('mail.moveTo')}
      side={side}
      class="bt-mail-move-menu"
      trigger={
        <Button
          size="sm"
          iconRight="chevron-down"
          class="bt-mail-move-to"
          disabled={disabled}
          offReason={off}
          ariaHaspopup="menu"
          ariaExpanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {tr('mail.moveTo')}
        </Button>
      }
    >
      {targets.map((folder) => (
        <button
          key={folder.name}
          type="button"
          role="menuitem"
          class="ds-menu-item"
          data-folder={folder.name}
          onClick={() => { setOpen(false); onPick(folder.name); }}
        >
          <DesignIcon name={iconOf(folder.role)} size={14} />
          <span>{folder.role === 'inbox' ? tr('mail.folderInbox') : folder.display}</span>
        </button>
      ))}
    </PopoverMenu>
  );
}
