import { useEffect, useState } from 'preact/hooks';
import type { MailTagColor, MailTagView } from '../../../src/shared/mail.ts';
import { api } from '../api.ts';
import { Button, Dialog, Field, Input, ListRow, Select } from '../design/primitives.tsx';
import { loadMailTags, refreshMail } from '../mail.ts';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';

const COLORS: readonly MailTagColor[] = ['neutral', 'accent', 'green'];
const colorKey = (color: MailTagColor): 'settingsMail.tagColorNeutral' | 'settingsMail.tagColorAccent' | 'settingsMail.tagColorGreen' =>
  color === 'accent' ? 'settingsMail.tagColorAccent' : color === 'green' ? 'settingsMail.tagColorGreen' : 'settingsMail.tagColorNeutral';

/**
 * The person's common tags in Ajustes › Correo, once for every account: create one without
 * writing to any account, rename it, change its colour, and remove it from every account and every
 * message with one confirmation. Removing a tag never deletes a message.
 */
export function MailTagsCard({ readOnly = false }: { readOnly?: boolean }): preact.JSX.Element {
  const tr = t.value;
  const [tags, setTags] = useState<MailTagView[]>([]);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState<MailTagColor>('neutral');
  const [renaming, setRenaming] = useState<MailTagView | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [removing, setRemoving] = useState<MailTagView | null>(null);

  const load = async (): Promise<void> => {
    try { setTags(await api.mail.tags()); } catch { /* the module is off: the card says nothing */ }
  };
  useEffect(() => { void load(); }, []);

  const after = async (): Promise<void> => {
    await load();
    await loadMailTags();
    refreshMail();
  };

  const errorCode = (e: unknown): string | undefined =>
    e && typeof e === 'object' && 'body' in e ? (e as { body?: { error?: unknown } }).body?.error as string | undefined : undefined;

  const create = async (): Promise<void> => {
    const wanted = name.trim();
    if (!wanted || busy) return;
    setBusy(true);
    try {
      await api.mail.createTag(wanted, color);
      setName('');
      await after();
    } catch (e: unknown) {
      const code = errorCode(e);
      showToast(tr(code === 'exists' ? 'settingsMail.tagExists' : 'settingsMail.tagNameBad'), undefined, { alert: true });
    } finally { setBusy(false); }
  };

  const recolor = async (tag: MailTagView, next: MailTagColor): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try { await api.mail.updateTag(tag.id, { color: next }); await after(); }
    catch { showToast(tr('settingsMail.tagFailed'), undefined, { alert: true }); }
    finally { setBusy(false); }
  };

  const rename = async (): Promise<void> => {
    if (!renaming || busy) return;
    const wanted = renameValue.trim();
    if (!wanted) return;
    setBusy(true);
    try {
      await api.mail.updateTag(renaming.id, { name: wanted });
      setRenaming(null);
      await after();
    } catch (e: unknown) {
      const code = errorCode(e);
      showToast(tr(code === 'exists' ? 'settingsMail.tagExists' : 'settingsMail.tagNameBad'), undefined, { alert: true });
    } finally { setBusy(false); }
  };

  const remove = async (): Promise<void> => {
    if (!removing || busy) return;
    setBusy(true);
    try {
      await api.mail.removeTag(removing.id);
      const name = removing.name;
      setRemoving(null);
      await after();
      showToast(tr('settingsMail.tagRemoved', { name }));
    } catch { showToast(tr('settingsMail.tagFailed'), undefined, { alert: true }); }
    finally { setBusy(false); }
  };

  return (
    <div class="panel mst-card" data-mail-tags>
      <h2 class="mst-title">{tr('settingsMail.tags', { n: tags.length })}</h2>
      <p class="meta">{tr('settingsMail.tagsHint')}</p>
      {tags.some((tag) => (tag.local?.length ?? 0) > 0) ? <p class="mst-note is-warn">{tr('settingsMail.tagsLocal')}</p> : null}
      {tags.length ? (
        <div class="mst-list">
          {tags.map((tag) => (
            <ListRow
              key={tag.id}
              dot={tag.color}
              title={tag.name}
              trailing={
                <>
                  <Select
                    size="sm"
                    aria-label={`${tr('settingsMail.tagColor')}: ${tag.name}`}
                    value={tag.color}
                    disabled={busy || readOnly}
                    onChange={(e) => void recolor(tag, e.currentTarget.value as MailTagColor)}
                  >
                    {COLORS.map((one) => <option key={one} value={one}>{tr(colorKey(one))}</option>)}
                  </Select>
                  <Button size="sm" disabled={busy || readOnly} onClick={() => { setRenaming(tag); setRenameValue(tag.name); }}>{tr('settingsMail.tagRename')}</Button>
                  <Button size="sm" variant="danger" disabled={busy || readOnly} onClick={() => setRemoving(tag)}>{tr('settingsMail.tagRemove')}</Button>
                </>
              }
            />
          ))}
        </div>
      ) : <p class="ds-meta">{tr('settingsMail.tagsNone')}</p>}
      <div class="mst-actions">
        <Input
          size="sm"
          value={name}
          maxLength={40}
          placeholder={tr('settingsMail.tagNew')}
          aria-label={tr('settingsMail.tagNew')}
          disabled={busy || readOnly}
          onInput={(e) => setName(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void create(); } }}
        />
        <Select size="sm" aria-label={tr('settingsMail.tagColor')} value={color} disabled={busy || readOnly} onChange={(e) => setColor(e.currentTarget.value as MailTagColor)}>
          {COLORS.map((one) => <option key={one} value={one}>{tr(colorKey(one))}</option>)}
        </Select>
        <Button size="sm" disabled={busy || readOnly || !name.trim()} onClick={() => void create()}>{tr('settingsMail.tagCreate')}</Button>
      </div>
      {renaming ? (
        <Dialog
          title={tr('settingsMail.tagRename')}
          onClose={() => setRenaming(null)}
          actions={
            <>
              <Button size="sm" onClick={() => setRenaming(null)}>{tr('common.cancel')}</Button>
              <Button size="sm" variant="primary" disabled={busy || !renameValue.trim()} onClick={() => void rename()}>{tr('settingsMail.save')}</Button>
            </>
          }
        >
          <Field label={tr('settingsMail.tagName')}>
            <Input value={renameValue} maxLength={40} onInput={(e) => setRenameValue(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void rename(); } }} />
          </Field>
        </Dialog>
      ) : null}
      {removing ? (
        <Dialog
          title={tr('settingsMail.tagRemoveTitle', { name: removing.name })}
          onClose={() => setRemoving(null)}
          alert
          actions={
            <>
              <Button size="sm" onClick={() => setRemoving(null)}>{tr('common.cancel')}</Button>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove()}>{tr('settingsMail.tagRemove')}</Button>
            </>
          }
        >
          <p>{tr('settingsMail.tagRemoveBody')}</p>
        </Dialog>
      ) : null}
    </div>
  );
}
