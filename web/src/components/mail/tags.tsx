import { useState } from 'preact/hooks';
import type { MailTagColor, MailTagRef, MailTagView, MailThreadRow } from '../../../../src/shared/mail.ts';
import { api } from '../../api.ts';
import { Button, IconButton, Input, ListRow, PopoverMenu, Select, StatusBadge, TypeLabel } from '../../design/primitives.tsx';
import { DesignIcon } from '../../design/Icon.tsx';
import { loadMailTags, mailTags, refreshMail } from '../../mail.ts';
import { go, t } from '../../store.ts';
import { showToast } from '../../toast.ts';

/** The colours a tag may have: the scheme's tones, never a colour written here. */
export const MAIL_TAG_COLORS: readonly MailTagColor[] = ['neutral', 'accent', 'green'];

const colorKey = (color: MailTagColor): 'mail.tagColorNeutral' | 'mail.tagColorAccent' | 'mail.tagColorGreen' =>
  color === 'accent' ? 'mail.tagColorAccent' : color === 'green' ? 'mail.tagColorGreen' : 'mail.tagColorNeutral';

/** The tags on a row or in the reader, each as its pill: the name, never only the colour. */
export function MailTagPills({ tags }: { tags?: MailTagRef[] }): preact.JSX.Element | null {
  if (!tags?.length) return null;
  return <>{tags.map((tag) => <StatusBadge key={tag.id} tone={tag.color}>{tag.name}</StatusBadge>)}</>;
}

export interface MailListTagMenuProps {
  /** The rows on screen, the review block included. */
  rows: MailThreadRow[];
  /** The row the keys act on, or null. */
  cursor: string | null;
  /** The chosen rows, when a selection is open. */
  checked: ReadonlySet<string>;
  selecting: boolean;
  moving: boolean;
}

/**
 * «Etiquetar» for the list: the chosen rows, else the cursor row, else the first. A common tag
 * goes on every chosen thread, whichever accounts they belong to.
 */
export function MailListTagMenu({ rows, cursor, checked, selecting, moving }: MailListTagMenuProps): preact.JSX.Element | null {
  const cursorThread = cursor ? rows.find((thread) => thread.id === cursor) : undefined;
  const chosen = selecting ? rows.filter((thread) => checked.has(thread.id)) : [];
  const threads = chosen.length ? chosen : cursorThread ? [cursorThread] : rows[0] ? [rows[0]] : [];
  if (!threads.length) return null;
  return <MailTagMenu threads={threads.map((thread) => ({ id: thread.id, tags: thread.tags }))} disabled={moving} />;
}

export interface MailTagMenuProps {
  /** The threads the menu acts on, with the tags they already carry. */
  threads: Array<{ id: string; tags?: MailTagRef[] }>;
  /** Only the icon, in the reader's bar. */
  iconOnly?: boolean;
  disabled?: boolean;
  /** The reader reads its thread again after a change. */
  onChanged?: () => void;
  class?: string;
}

/**
 * «Etiquetar»: the person's common tags on these threads, each as a check that puts it on or takes
 * it off every one, and a new one made at the moment (its per-account row is born only on use). A
 * tag that only lives in Battuta in an account says so once, here. The menu stays open, as a mail
 * program does, so several can be put on in one go.
 */
export function MailTagMenu({ threads, iconOnly = false, disabled = false, onChanged, class: cls }: MailTagMenuProps): preact.JSX.Element {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState<MailTagColor>('neutral');
  const [local, setLocal] = useState(false);
  const tags = mailTags.value;
  const ids = threads.map((one) => one.id);
  const on = (tag: MailTagView): boolean => threads.length > 0 && threads.every((one) => one.tags?.some((it) => it.id === tag.id));
  const close = (): void => setOpen(false);

  const toggle = async (tag: MailTagView): Promise<void> => {
    if (busy || !ids.length) return;
    const before = threads.map((one) => one.tags?.some((it) => it.id === tag.id) ?? false);
    const next = !on(tag);
    // Undo restores exactly what the click changed: takes it off the newly labelled ones, or puts
    // it back on the ones it was taken from.
    const undoIds = next ? ids.filter((_, i) => !before[i]) : ids;
    setBusy(true);
    try {
      const result = await api.mail.tagThreads(ids, tag.id, next);
      if (result.mode === 'local' || (result.local?.length ?? 0) > 0) setLocal(true);
      await loadMailTags();
      refreshMail();
      onChanged?.();
      if (undoIds.length) {
        showToast(tr(next ? 'mail.tagApplied' : 'mail.tagRemoved', { name: tag.name }), async () => {
          try {
            await api.mail.tagThreads(undoIds, tag.id, !next);
          } finally {
            await loadMailTags();
            refreshMail();
            onChanged?.();
          }
        }, { ms: 15_000 });
      }
    } catch {
      showToast(tr('mail.tagFailed'), undefined, { alert: true });
    } finally { setBusy(false); }
  };

  const create = async (): Promise<void> => {
    const wanted = name.trim();
    if (!wanted || busy) return;
    setBusy(true);
    try {
      const { tag } = await api.mail.createTag(wanted, color);
      mailTags.value = [...mailTags.value, tag];
      setName('');
      // Made from this menu: it goes on the threads it was made for, in one go.
      if (ids.length) {
        const result = await api.mail.tagThreads(ids, tag.id, true);
        if (result.mode === 'local' || (result.local?.length ?? 0) > 0) setLocal(true);
        refreshMail();
        onChanged?.();
      }
    } catch (e: unknown) {
      const code = e && typeof e === 'object' && 'body' in e ? (e as { body?: { error?: unknown } }).body?.error : undefined;
      showToast(tr(code === 'exists' ? 'mail.tagExists' : 'mail.tagNameBad'), undefined, { alert: true });
    } finally { setBusy(false); }
  };

  return (
    <PopoverMenu
      open={open}
      onClose={close}
      label={tr('mail.tagAction')}
      align="left"
      role="dialog"
      class={['bt-mail-tagmenu', cls ?? ''].filter(Boolean).join(' ')}
      trigger={iconOnly ? (
        <IconButton
          icon="tag"
          size="sm"
          label={tr('mail.tagAction')}
          disabled={disabled}
          expanded={open}
          ariaHaspopup="dialog"
          onClick={() => setOpen((v) => !v)}
        />
      ) : (
        <Button
          size="sm"
          variant="ghost"
          icon="tag"
          disabled={disabled}
          ariaExpanded={open}
          ariaHaspopup="dialog"
          onClick={() => setOpen((v) => !v)}
        >
          {tr('mail.tagAction')}
        </Button>
      )}
    >
      <div class="bt-mail-tagmenu-body">
        <TypeLabel tone="muted">{tr('mail.tagTitle')}</TypeLabel>
        {tags.length ? (
          <div class="bt-mail-tagmenu-list">
            {tags.map((tag) => (
              <ListRow
                key={tag.id}
                dot={tag.color}
                title={tag.name}
                ariaPressed={on(tag)}
                trailing={on(tag) ? <DesignIcon name="check" size={14} /> : null}
                onClick={() => void toggle(tag)}
              />
            ))}
          </div>
        ) : <p class="ds-meta">{tr('mail.tagNone')}</p>}
        {local ? <p class="ds-meta bt-mail-tagmenu-note" role="note">{tr('mail.tagLocalNote')}</p> : null}
        <div class="bt-mail-tagmenu-new">
          <Input
            size="sm"
            value={name}
            maxLength={40}
            placeholder={tr('mail.tagNew')}
            aria-label={tr('mail.tagNew')}
            onInput={(e) => setName(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void create(); } }}
          />
          <Select size="sm" aria-label={tr('mail.tagColor')} value={color} onChange={(e) => setColor(e.currentTarget.value as MailTagColor)}>
            {MAIL_TAG_COLORS.map((one) => <option key={one} value={one}>{tr(colorKey(one))}</option>)}
          </Select>
          <Button size="sm" disabled={busy || !name.trim()} onClick={() => void create()}>{tr('mail.tagCreate')}</Button>
        </div>
        <Button size="sm" variant="ghost" class="bt-mail-tagmenu-settings" onClick={() => { close(); go('settings', 'mailTags'); }}>
          {tr('mail.tagManage')}
        </Button>
      </div>
    </PopoverMenu>
  );
}
