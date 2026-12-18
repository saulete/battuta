import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { MailAccountSettings, MailFilterActionView, MailFilterAppliedView, MailFilterConditionView, MailFilterDraftView, MailFilterTestView, MailFilterView, MailTagView } from '../../../../src/shared/mail.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { api, ApiError } from '../../api.ts';
import { Button, Checkbox, Dialog, EmptyNotice, Field, GroupHeading, Input, ListRow, Select, StatusBadge, Switch } from '../../design/primitives.tsx';
import { ago } from '../../format.ts';
import { refreshMail } from '../../mail.ts';
import { appState, now, t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import './filters.css';

/**
 * The person's filters, in Ajustes › Correo and in the reader: the list with what each one did last,
 * the form that creates or edits one («Probar» counts the last 50), and the line a touched message
 * shows with its «Deshacer».
 */
const tr = (): typeof t.value => t.value;
const F = {
  title: 'settingsMail.filters.title',
  hint: 'settingsMail.filters.hint',
  empty: 'settingsMail.filters.empty',
  add: 'settingsMail.filters.add',
  edit: 'settingsMail.filters.edit',
  remove: 'settingsMail.filters.remove',
  removeTitle: 'settingsMail.filters.removeTitle',
  removeBody: 'settingsMail.filters.removeBody',
  removeFailed: 'settingsMail.filters.removeFailed',
  last: 'settingsMail.filters.last',
  never: 'settingsMail.filters.never',
  warningFolder: 'settingsMail.filters.warningFolder',
  warningTrash: 'settingsMail.filters.warningTrash',
  warningFailed: 'settingsMail.filters.warningFailed',
  enabled: 'settingsMail.filters.enabled',
  allAccounts: 'settingsMail.filters.allAccounts',
  actionTag: 'settingsMail.filters.actionTag',
  actionUntag: 'settingsMail.filters.actionUntag',
  actionMove: 'settingsMail.filters.actionMove',
  actionArchive: 'settingsMail.filters.actionArchive',
  actionStar: 'settingsMail.filters.actionStar',
  actionRead: 'settingsMail.filters.actionRead',
  actionTrash: 'settingsMail.filters.actionTrash',
  conditionFrom: 'settingsMail.filters.conditionFrom',
  conditionTo: 'settingsMail.filters.conditionTo',
  conditionSubject: 'settingsMail.filters.conditionSubject',
  conditionAttachment: 'settingsMail.filters.conditionAttachment',
  attachmentAny: 'settingsMail.filters.attachmentAny',
  attachmentYes: 'settingsMail.filters.attachmentYes',
  attachmentNo: 'settingsMail.filters.attachmentNo',
  newTitle: 'settingsMail.filters.newTitle',
  editTitle: 'settingsMail.filters.editTitle',
  name: 'settingsMail.filters.name',
  account: 'settingsMail.filters.account',
  conditions: 'settingsMail.filters.conditions',
  actions: 'settingsMail.filters.actions',
  noTag: 'settingsMail.filters.noTag',
  noMove: 'settingsMail.filters.noMove',
  test: 'settingsMail.filters.test',
  testResult: 'settingsMail.filters.testResult',
  testNone: 'settingsMail.filters.testNone',
  testFailed: 'settingsMail.filters.testFailed',
  trashConfirm: 'settingsMail.filters.trashConfirm',
  trashConfirmYes: 'settingsMail.filters.trashConfirmYes',
  save: 'settingsMail.filters.save',
  saved: 'settingsMail.filters.saved',
  failed: 'settingsMail.filters.failed',
  nameRequired: 'settingsMail.filters.nameRequired',
  conditionRequired: 'settingsMail.filters.conditionRequired',
  tagRequired: 'settingsMail.filters.tagRequired',
  folderRequired: 'settingsMail.filters.folderRequired',
  summaryDe: 'settingsMail.filters.summaryDe',
  summaryPara: 'settingsMail.filters.summaryPara',
  summaryAsunto: 'settingsMail.filters.summaryAsunto',
  summaryAdjunto: 'settingsMail.filters.summaryAdjunto',
  summarySinAdjunto: 'settingsMail.filters.summarySinAdjunto',
  summaryTag: 'settingsMail.filters.summaryTag',
  summaryUntag: 'settingsMail.filters.summaryUntag',
  summaryMove: 'settingsMail.filters.summaryMove',
  summaryArchive: 'settingsMail.filters.summaryArchive',
  summaryStar: 'settingsMail.filters.summaryStar',
  summaryRead: 'settingsMail.filters.summaryRead',
  summaryTrash: 'settingsMail.filters.summaryTrash',
  rowAccount: 'settingsMail.filters.rowAccount',
  filterTag: 'settingsMail.filters.filterTag',
  actionRequired: 'settingsMail.filters.actionRequired',
  no: 'settingsMail.filters.no',
  turnOnTitle: 'settingsMail.filters.turnOnTitle',
  trashConfirmOn: 'settingsMail.filters.trashConfirmOn',
} as const satisfies Record<string, Key>;

/** The text of a filter's action, as a sentence the person reads. */
export function filterText(applied: MailFilterAppliedView, label: (key: Key, vars?: Record<string, string | number>) => string): string {
  const name = applied.name;
  const who = label(applied.by === 'flow' ? 'mail.filterWhoFlow' : 'mail.filterWhoFilter');
  const move = applied.actions.find((a) => a.kind === 'move' || a.kind === 'archive' || a.kind === 'trash');
  if (move?.kind === 'move') return label('mail.filterLineMoved', { folder: move.folder ?? '', name, who });
  if (move?.kind === 'archive') return label('mail.filterLineArchived', { name, who });
  if (move?.kind === 'trash') return label('mail.filterLineTrashed', { name, who });
  const tag = applied.actions.find((a) => (a.kind === 'label' || a.kind === 'unlabel') && a.tagName);
  if (tag) return label('mail.filterLineTagged', { tag: tag.tagName ?? '', name, who });
  if (applied.actions.some((a) => a.kind === 'label' || a.kind === 'unlabel')) return label('mail.filterLineTaggedNoName', { name, who });
  if (applied.actions.some((a) => a.kind === 'star')) return label('mail.filterLineStarred', { name, who });
  if (applied.actions.some((a) => a.kind === 'read')) return label('mail.filterLineRead', { name, who });
  return label('mail.filterLineTouched', { name, who });
}

/** One touched message's line; in the reader it carries «Deshacer», in a row it is only the text. */
export function MailFilterLine({ applied, message, onUndone, compact = false }: {
  applied: MailFilterAppliedView;
  message: string;
  onUndone?: () => void;
  compact?: boolean;
}): preact.JSX.Element {
  const label = (key: Key, vars?: Record<string, string | number>): string => tr()(key, vars);
  const text = filterText(applied, label);
  const [busy, setBusy] = useState(false);
  if (compact) return <span class="meta" title={text}>{text}</span>;
  const undo = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await api.mail.undoFilter(message);
      showToast(label('mail.filterUndone'));
      refreshMail();
      onUndone?.();
    } catch (e: unknown) {
      const changed = e instanceof ApiError && e.status === 409;
      showToast(label(changed ? 'mail.filterUndoChanged' : 'mail.filterUndoFailed'), undefined, { alert: true });
    } finally { setBusy(false); }
  };
  return (
    <p class="bt-mail-filter-line" data-mail-filter={applied.id}>
      <span>{text}</span>
      <Button size="sm" variant="ghost" ariaBusy={busy} disabled={busy} onClick={() => void undo()}>{label('mail.filterUndo')}</Button>
    </p>
  );
}

/** The list of filters in Ajustes › Correo, with «Crear filtro» and each one's dialog. */
export function MailFiltersCard({ accounts, readOnly = false }: { accounts: MailAccountSettings[]; readOnly?: boolean }): preact.JSX.Element {
  const [filters, setFilters] = useState<MailFilterView[]>([]);
  const [editing, setEditing] = useState<{ filter?: MailFilterView; initial?: MailFilterConditionView } | null>(null);
  const [removing, setRemoving] = useState<MailFilterView | null>(null);
  /** Turning a trash filter on: the form's yes, with how many of the last 50 it would touch. */
  const [confirming, setConfirming] = useState<{ filter: MailFilterView; affected: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const lang = appState.value?.lang ?? 'es';

  const load = async (): Promise<void> => {
    try { setFilters(await api.mail.filters()); } catch { /* the module is off: the card says nothing */ }
  };
  useEffect(() => { void load(); }, []);

  const toggle = async (filter: MailFilterView, on: boolean, confirmed = false): Promise<void> => {
    setBusy(true);
    try {
      await api.mail.saveFilter({ ...draftOf(filter), enabled: on }, { id: filter.id, ...(confirmed ? { confirmed: true } : {}) });
      setConfirming(null);
      await load();
      refreshMail();
    } catch (e: unknown) {
      const body = e instanceof ApiError ? e.body as { error?: string; affected?: number } | null : null;
      if (!confirmed && on && body?.error === 'confirmation' && body.affected) {
        setConfirming({ filter, affected: body.affected });
        return;
      }
      showToast(tr()(F.failed), undefined, { alert: true });
    } finally { setBusy(false); }
  };

  const remove = async (): Promise<void> => {
    if (!removing) return;
    setBusy(true);
    try {
      await api.mail.removeFilter(removing.id);
      setRemoving(null);
      await load();
      refreshMail();
    } catch { showToast(tr()(F.removeFailed), undefined, { alert: true }); }
    finally { setBusy(false); }
  };

  return (
    <div class="panel mst-card" data-mail-filters>
      <h2 class="mst-title">{tr()(F.title)}</h2>
      <p class="meta">{tr()(F.hint)}</p>
      {filters.length ? (
        <div class="mst-list">
          {filters.map((filter) => (
            <ListRow
              key={filter.id}
              title={filter.name}
              subtitle={
                <span class="meta">
                  {conditionText(filter.condition, accounts)} · {actionsText(filter.actions, labelOfAction)}
                </span>
              }
              meta={filter.lastRunAt ? tr()(F.last, { when: ago(lang, filter.lastRunAt, now.value), n: filter.lastRunCount }) : tr()(F.never)}
              badge={filter.warning ? <StatusBadge tone="amber">{tr()(WARNING[filter.warning])}</StatusBadge> : undefined}
              trailing={
                <>
                  <Switch checked={filter.enabled} disabled={busy || readOnly} aria-label={tr()(F.enabled)} onChange={(on) => void toggle(filter, on)} />
                  <Button size="sm" disabled={busy || readOnly} onClick={() => setEditing({ filter })}>{tr()(F.edit)}</Button>
                  <Button size="sm" variant="danger" disabled={busy || readOnly} onClick={() => setRemoving(filter)}>{tr()(F.remove)}</Button>
                </>
              }
            />
          ))}
        </div>
      ) : <EmptyNotice>{tr()(F.empty)}</EmptyNotice>}
      <div class="mst-actions">
        <Button size="sm" disabled={readOnly || !accounts.length} onClick={() => setEditing({})}>{tr()(F.add)}</Button>
      </div>
      {editing ? (
        <MailFilterDialog
          open
          accounts={accounts}
          filter={editing.filter}
          initial={editing.initial}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); }}
        />
      ) : null}
      {confirming ? (
        <Dialog
          title={tr()(F.turnOnTitle)}
          onClose={() => setConfirming(null)}
          actions={
            <>
              <Button size="sm" onClick={() => setConfirming(null)}>{tr()(F.no)}</Button>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void toggle(confirming.filter, true, true)}>{tr()(F.trashConfirmYes)}</Button>
            </>
          }
        >
          <p role="alert">{tr()(F.trashConfirmOn, { n: confirming.affected })}</p>
        </Dialog>
      ) : null}
      {removing ? (
        <Dialog
          title={tr()(F.removeTitle, { name: removing.name })}
          alert
          onClose={() => setRemoving(null)}
          actions={
            <>
              <Button size="sm" onClick={() => setRemoving(null)}>{tr()('common.cancel')}</Button>
              <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove()}>{tr()(F.remove)}</Button>
            </>
          }
        >
          <p>{tr()(F.removeBody)}</p>
        </Dialog>
      ) : null}
    </div>
  );
}

/** The form: its condition, its actions, «Probar», and the trash's yes. It loads its tags itself. */
export function MailFilterDialog({ open, onClose, onSaved, filter, initial, accounts: given }: {
  open: boolean;
  onClose: () => void;
  onSaved: (filter: MailFilterView) => void;
  filter?: MailFilterView;
  initial?: MailFilterConditionView;
  accounts?: MailAccountSettings[];
}): preact.JSX.Element {
  const [accounts, setAccounts] = useState<MailAccountSettings[]>(given ?? []);
  const [tags, setTags] = useState<MailTagView[]>([]);
  const [name, setName] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [account, setAccount] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [attachment, setAttachment] = useState<'any' | 'yes' | 'no'>('any');
  const [tagAction, setTagAction] = useState<'' | 'label' | 'unlabel'>('');
  const [tag, setTag] = useState('');
  const [move, setMove] = useState('');
  const [archive, setArchive] = useState(false);
  const [star, setStar] = useState(false);
  const [read, setRead] = useState(false);
  const [trash, setTrash] = useState(false);
  const [test, setTest] = useState<MailFilterTestView | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [error, setError] = useState<Key | null>(null);
  const [busy, setBusy] = useState(false);

  useLayoutEffect(() => {
    if (!open) return;
    const condition = filter?.condition ?? initial ?? {};
    setName(filter?.name ?? '');
    setEnabled(filter?.enabled ?? true);
    setAccount(condition.account ?? '');
    setFrom(condition.from ?? '');
    setTo(condition.to ?? '');
    setSubject(condition.subject ?? '');
    setAttachment(condition.hasAttachment === true ? 'yes' : condition.hasAttachment === false ? 'no' : 'any');
    setTagAction(filter?.actions.some((a) => a.kind === 'unlabel') ? 'unlabel' : filter?.actions.some((a) => a.kind === 'label') ? 'label' : '');
    setTag(filter?.actions.find((a) => a.kind === 'label' || a.kind === 'unlabel')?.tag ?? '');
    setMove(filter?.actions.find((a) => a.kind === 'move')?.folder ?? '');
    setArchive(!!filter?.actions.some((a) => a.kind === 'archive'));
    setStar(!!filter?.actions.some((a) => a.kind === 'star'));
    setRead(!!filter?.actions.some((a) => a.kind === 'read'));
    setTrash(!!filter?.actions.some((a) => a.kind === 'trash'));
    setTest(null);
    setConfirm(null);
    setError(null);
    if (!given) void api.mail.settings().then((v) => setAccounts(v.accounts), () => {});
    void api.mail.tags().then(setTags, () => {});
  }, [open, filter?.id]);

  const draft = (): MailFilterDraftView => {
    const condition: MailFilterConditionView = {};
    if (account) condition.account = account;
    if (from.trim()) condition.from = from.trim();
    if (to.trim()) condition.to = to.trim();
    if (subject.trim()) condition.subject = subject.trim();
    if (attachment !== 'any') condition.hasAttachment = attachment === 'yes';
    const actions: MailFilterActionView[] = [];
    if (tagAction && tag) actions.push({ kind: tagAction, tag });
    if (move) actions.push({ kind: 'move', folder: move });
    if (archive) actions.push({ kind: 'archive' });
    if (star) actions.push({ kind: 'star' });
    if (read) actions.push({ kind: 'read' });
    if (trash) actions.push({ kind: 'trash' });
    return { name: name.trim(), enabled, condition, actions };
  };

  const problem = (): Key | null => {
    if (!name.trim()) return 'settingsMail.filters.nameRequired';
    if (!from.trim() && !to.trim() && !subject.trim() && attachment === 'any') return 'settingsMail.filters.conditionRequired';
    if (tagAction && !tag) return 'settingsMail.filters.tagRequired';
    if (!(tagAction && tag) && !move && !archive && !star && !read && !trash) return 'settingsMail.filters.actionRequired';
    return null;
  };

  const runTest = async (): Promise<void> => {
    const invalid = problem();
    if (invalid) { setError(invalid); return; }
    setError(null);
    setBusy(true);
    try { setTest(await api.mail.testFilter(draft())); }
    catch { setError('settingsMail.filters.testFailed'); }
    finally { setBusy(false); }
  };

  const save = async (confirmed = false): Promise<void> => {
    const invalid = problem();
    if (invalid) { setError(invalid); return; }
    setError(null);
    setBusy(true);
    try {
      const { filter: saved } = await api.mail.saveFilter(draft(), { ...(filter?.id ? { id: filter.id } : {}), ...(confirmed ? { confirmed: true } : {}) });
      showToast(tr()(F.saved));
      onSaved(saved);
      onClose();
    } catch (e: unknown) {
      const body = e instanceof ApiError ? e.body as { error?: string; affected?: number } | null : null;
      if (body?.error === 'confirmation' && body.affected) { setConfirm(body.affected); return; }
      setError('settingsMail.filters.failed');
    } finally { setBusy(false); }
  };

  const folders = folderOptions(accounts, account);
  return (
    <Dialog
      title={filter ? tr()(F.editTitle) : tr()(F.newTitle)}
      size="wide"
      onClose={onClose}
      actions={confirm ? (
        <>
          <Button size="sm" onClick={() => setConfirm(null)}>{tr()(F.no)}</Button>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void save(true)}>{tr()(F.trashConfirmYes)}</Button>
        </>
      ) : (
        <>
          <Button size="sm" onClick={onClose}>{tr()('common.cancel')}</Button>
          <Button size="sm" ariaBusy={busy} disabled={busy} onClick={() => void runTest()}>{tr()(F.test)}</Button>
          <Button size="sm" variant="primary" disabled={busy || !accounts.length} onClick={() => void save()}>{tr()(F.save)}</Button>
        </>
      )}
    >
      {accounts.length ? null : <p class="mst-note is-warn">{tr()('settingsMail.noAccounts')}</p>}
      <div class="bt-filter-form">
        <Field label={tr()(F.name)}><Input value={name} maxLength={100} onInput={(e) => setName(e.currentTarget.value)} /></Field>
        <Field label={tr()(F.account)}>
          <Select value={account} onChange={(e) => setAccount(e.currentTarget.value)}>
            <option value="">{tr()(F.allAccounts)}</option>
            {accounts.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
          </Select>
        </Field>
        <Field label={tr()(F.conditionFrom)}><Input value={from} maxLength={320} onInput={(e) => setFrom(e.currentTarget.value)} /></Field>
        <Field label={tr()(F.conditionTo)}><Input value={to} maxLength={320} onInput={(e) => setTo(e.currentTarget.value)} /></Field>
        <Field label={tr()(F.conditionSubject)}><Input value={subject} maxLength={200} onInput={(e) => setSubject(e.currentTarget.value)} /></Field>
        <Field label={tr()(F.conditionAttachment)}>
          <Select value={attachment} onChange={(e) => setAttachment(e.currentTarget.value as 'any' | 'yes' | 'no')}>
            <option value="any">{tr()(F.attachmentAny)}</option>
            <option value="yes">{tr()(F.attachmentYes)}</option>
            <option value="no">{tr()(F.attachmentNo)}</option>
          </Select>
        </Field>
      </div>
      <div class="bt-filter-actions">
        <GroupHeading level={3} label={tr()(F.actions)} />
        <div class="bt-filter-actions-grid">
          <Field label={tr()(F.actionTag)}>
            <Select value={tagAction} onChange={(e) => setTagAction(e.currentTarget.value as '' | 'label' | 'unlabel')}>
              <option value="">{tr()(F.noTag)}</option>
              <option value="label">{tr()(F.actionTag)}</option>
              <option value="unlabel">{tr()(F.actionUntag)}</option>
            </Select>
          </Field>
          {tagAction ? (
            <Field label={tr()(F.filterTag)}>
              <Select value={tag} onChange={(e) => setTag(e.currentTarget.value)}>
                <option value="">{tr()(F.noTag)}</option>
                {tags.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
              </Select>
            </Field>
          ) : null}
          <Field label={tr()(F.actionMove)}>
            <Select value={move} onChange={(e) => setMove(e.currentTarget.value)}>
              <option value="">{tr()(F.noMove)}</option>
              {folders.map((one) => <option key={one.name} value={one.name}>{one.display}</option>)}
            </Select>
          </Field>
          <Field label={tr()(F.actionArchive)} inline><Checkbox checked={archive} onChange={(e) => setArchive(e.currentTarget.checked)} /></Field>
          <Field label={tr()(F.actionStar)} inline><Checkbox checked={star} onChange={(e) => setStar(e.currentTarget.checked)} /></Field>
          <Field label={tr()(F.actionRead)} inline><Checkbox checked={read} onChange={(e) => setRead(e.currentTarget.checked)} /></Field>
          <Field label={tr()(F.actionTrash)} inline><Checkbox checked={trash} onChange={(e) => setTrash(e.currentTarget.checked)} /></Field>
        </div>
      </div>
      <div class="bt-filter-foot">
        <Field label={tr()(F.enabled)} inline><Switch checked={enabled} aria-label={tr()(F.enabled)} onChange={setEnabled} /></Field>
        {test ? <p class="meta" role="status">{test.affected ? tr()(F.testResult, { n: test.affected }) : tr()(F.testNone)}</p> : null}
        {confirm ? <p class="mst-note is-warn" role="alert">{tr()(F.trashConfirm, { n: confirm })}</p> : null}
        {error ? <p class="error" role="alert">{tr()(error)}</p> : null}
      </div>
    </Dialog>
  );
}

const WARNING: Record<NonNullable<MailFilterView['warning']>, Key> = {
  folder: 'settingsMail.filters.warningFolder',
  trash: 'settingsMail.filters.warningTrash',
  failed: 'settingsMail.filters.warningFailed',
};

const labelOfAction = (key: string, vars?: Record<string, string | number>): string => tr()(F[key as keyof typeof F], vars);

function draftOf(filter: MailFilterView): MailFilterDraftView {
  return {
    name: filter.name, enabled: filter.enabled,
    condition: { ...filter.condition },
    actions: filter.actions.map((a) => ({ kind: a.kind, ...(a.tag ? { tag: a.tag } : {}), ...(a.folder ? { folder: a.folder } : {}) })),
  };
}

function conditionText(condition: MailFilterConditionView, accounts: MailAccountSettings[]): string {
  const parts: string[] = [];
  const account = accounts.find((a) => a.id === condition.account);
  if (account) parts.push(tr()(F.rowAccount, { name: account.name }));
  if (condition.from) parts.push(tr()(F.summaryDe, { value: condition.from }));
  if (condition.to) parts.push(tr()(F.summaryPara, { value: condition.to }));
  if (condition.subject) parts.push(tr()(F.summaryAsunto, { value: condition.subject }));
  if (condition.hasAttachment === true) parts.push(tr()(F.summaryAdjunto));
  if (condition.hasAttachment === false) parts.push(tr()(F.summarySinAdjunto));
  return parts.join(' · ');
}

function actionsText(actions: MailFilterActionView[], label: (key: string, vars?: Record<string, string | number>) => string): string {
  return actions.map((a) => {
    if (a.kind === 'label') return a.tagName ? label('summaryTag', { name: a.tagName }) : label('actionTag');
    if (a.kind === 'unlabel') return a.tagName ? label('summaryUntag', { name: a.tagName }) : label('actionUntag');
    if (a.kind === 'move') return label('summaryMove', { folder: a.folder ?? '' });
    if (a.kind === 'archive') return label('summaryArchive');
    if (a.kind === 'star') return label('summaryStar');
    if (a.kind === 'read') return label('summaryRead');
    return label('summaryTrash');
  }).join(' · ');
}

interface FolderOption { name: string; display: string }

function folderOptions(accounts: MailAccountSettings[], account: string): FolderOption[] {
  const out = new Map<string, FolderOption>();
  for (const one of accounts.filter((a) => !account || a.id === account)) {
    for (const folder of one.folderCatalog ?? []) {
      if (!folder.selectable) continue;
      if (folder.role && ['inbox', 'sent', 'drafts', 'junk', 'flagged', 'trash'].includes(folder.role)) continue;
      if (!out.has(folder.name)) out.set(folder.name, { name: folder.name, display: folder.display || folder.name });
    }
  }
  return [...out.values()].sort((a, b) => a.display.localeCompare(b.display));
}
