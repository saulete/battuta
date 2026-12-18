import { useState } from 'preact/hooks';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import type { MailAccountBrief, MailFolderView, MailInboxFilter, MailTagView } from '../../../../src/shared/mail.ts';
import { DesignIcon, type IconName } from '../../design/Icon.tsx';
import { Button, Field, GroupHeading, ListRow, Select, Tree, TreeItem } from '../../design/primitives.tsx';
import { mailAccount, mailDraftsView, mailFilter, mailFolder, mailTag } from '../../mail.ts';
import { t } from '../../store.ts';
import { legacyEntryShown, mailLegacy } from './legacy.tsx';

/** The filters of the four tabs over the inbox; the folders outside them are their own entries. */
export interface MailTab {
  value: MailInboxFilter;
  label: Key;
}

/** Inbox first: the four classification tabs, in the order the design asks for. */
export const MAIL_TABS: readonly MailTab[] = [
  { value: 'all', label: 'mail.filterAll' },
  { value: 'important', label: 'mail.filterImportant' },
  { value: 'normal', label: 'mail.filterNormal' },
  { value: 'bulletin', label: 'mail.filterBulletin' },
];

/** What the list says when a filter has nothing. */
export const MAIL_EMPTY_KEY: Record<MailInboxFilter, Key> = {
  important: 'mail.emptyImportant',
  all: 'mail.emptyAll',
  normal: 'mail.emptyNormal',
  bulletin: 'mail.emptyBulletin',
  spam: 'mail.emptySpam',
  archived: 'mail.emptyArchived',
  discarded: 'mail.emptyTrash',
  sent: 'mail.emptySent',
  flagged: 'mail.emptyFlagged',
  everywhere: 'mail.emptyEverywhere',
  folder: 'mail.emptyFolder',
  tag: 'mail.emptyTag',
};

/** One of the fixed entries of the column, before «Carpetas»: its filter, its name and its icon. */
interface MailFolderEntry {
  filter: MailInboxFilter;
  label: Key;
  icon: IconName;
  /** The inbox is one folder for the four tabs; the others are one filter each. */
  inbox?: boolean;
}

const RECEIVED: MailFolderEntry = { filter: 'all', label: 'mail.folderInbox', icon: 'inbox', inbox: true };
const STARRED: MailFolderEntry = { filter: 'flagged', label: 'mail.filterFlagged', icon: 'star' };
const SENT: MailFolderEntry = { filter: 'sent', label: 'mail.filterSent', icon: 'send' };
const EVERYWHERE: MailFolderEntry = { filter: 'everywhere', label: 'mail.folderAllMail', icon: 'mail' };
const SPAM: MailFolderEntry = { filter: 'spam', label: 'mail.filterSpam', icon: 'alert' };
/** The accounts' real Trash folders, all of them at once (or the chosen account's). */
const TRASH: MailFolderEntry = { filter: 'discarded', label: 'mail.folderTrash', icon: 'trash' };
/** What earlier versions archived or discarded only in Battuta: a row at the end while any is left. */
const ARCHIVED: MailFolderEntry = { filter: 'archived', label: 'mail.folderLegacy', icon: 'archive' };

/** Whether the filter is one of the inbox tabs (the folder «Recibidos» is the chosen one). */
export const isInboxTab = (filter: MailInboxFilter): boolean => MAIL_TABS.some((tab) => tab.value === filter);

/** The folder the list is showing, for the phone's heading and the way back from a thread. */
export const folderLabelOf = (filter: MailInboxFilter): Key =>
  [RECEIVED, STARRED, SENT, EVERYWHERE, SPAM, TRASH, ARCHIVED].find((folder) => (folder.inbox ? isInboxTab(filter) : folder.filter === filter))?.label
  ?? 'mail.folderInbox';

/**
 * The account picker: «Todas las cuentas» or one of them, each with what waits unread in it (Spam
 * left out, as in the server's count); one control, always in the column.
 */
export function MailAccountSelect({ accounts, unread = {}, onNavigate }: { accounts: readonly MailAccountBrief[]; unread?: Record<string, number>; onNavigate?: () => void }): preact.JSX.Element {
  const tr = t.value;
  return (
    <Field label={tr('mail.accountLabel')} hideLabel>
      <Select
        size="sm"
        aria-label={tr('mail.accountLabel')}
        value={mailAccount.value}
        onChange={(e) => {
          mailAccount.value = e.currentTarget.value;
          // A real folder belongs to its account: another one goes back to Recibidos, not to a
          // folder that is not there.
          if (mailFilter.value === 'folder' && e.currentTarget.value !== mailFolder.value?.account) {
            mailFilter.value = 'all';
            mailFolder.value = null;
          }
          onNavigate?.();
        }}
      >
        <option value="">{tr('mail.accountAll')}</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>{unread[a.id] ? tr('mail.accountUnread', { name: a.name, n: unread[a.id]! }) : a.name}</option>
        ))}
      </Select>
    </Field>
  );
}

/** A folder and the folders under it, as the server nests them. */
interface FolderNode {
  folder: MailFolderView;
  kids: FolderNode[];
}

/** The folders that have a row of their own, nested by the server's delimiter. Sent, Drafts, the
 * Trash and `\All` are fixed entries of their own, never a second row in the tree; the account's
 * junk is a real folder here, with its own icon. */
function folderNodes(folders: readonly MailFolderView[]): FolderNode[] {
  // Every folder the account has (except the fixed entries and the ones the person hid), including
  // those outside the pass's cap: they show without content, as the catalogue says.
  const shown = folders.filter((f) =>
    f.role !== 'inbox' && f.role !== 'sent' && f.role !== 'drafts' && f.role !== 'all' && f.role !== 'trash'
    && !f.hidden);
  const names = new Set(shown.map((f) => f.name));
  const byName = new Map<string, FolderNode>(shown.map((f) => [f.name, { folder: f, kids: [] }]));
  const roots: FolderNode[] = [];
  for (const node of byName.values()) {
    const parent = node.folder.parent ? byName.get(node.folder.parent) : undefined;
    if (parent) parent.kids.push(node);
    else if (!node.folder.parent || !names.has(node.folder.parent)) roots.push(node);
  }
  // A folder the server will not open is only a level to hold the ones inside it: without a
  // selectable row below it, it is not drawn.
  const holds = (node: FolderNode): boolean => node.folder.selectable || node.kids.some(holds);
  return roots.filter(holds).map(function prune(node: FolderNode): FolderNode {
    return { folder: node.folder, kids: node.kids.filter(holds).map(prune) };
  });
}

/**
 * The folders of Correo inside its navigation column: the fixed entries of a mail client
 * (Recibidos, Destacados, Borradores, Enviados, «Todos los correos», Spam and Papelera) and, below
 * «Carpetas», the account's real folders as their last LIST nested them, each with what the server
 * says it has unread (UNSEEN). A real folder picks its account, so «folder» always names one.
 */
export function MailFolders({ accounts, folders, counts = {}, draftsCount, tags = [], tagged, onNavigate, onTag, onCompose }: {
  accounts: readonly MailAccountBrief[];
  folders: readonly MailFolderView[];
  counts?: Partial<Record<MailInboxFilter, number>>;
  /** The drafts waiting in the account(s): the count of «Borradores». */
  draftsCount?: number;
  /** The person's own tags, shown under the folders of each account. */
  tags?: readonly MailTagView[];
  /** The tag the list shows now, to mark its row. */
  tagged?: string;
  onNavigate?: () => void;
  onTag?: (tag: MailTagView) => void;
  onCompose?: () => void;
}): preact.JSX.Element {
  const tr = t.value;
  const filter = mailFilter.value;
  const draftsOn = mailDraftsView.value;
  const [allTags, setAllTags] = useState(false);
  const picked = mailFolder.value;
  const shown = mailAccount.value ? accounts.filter((a) => a.id === mailAccount.value) : accounts;
  const shownIds = new Set(shown.map((a) => a.id));
  const catalog = folders.filter((f) => shownIds.has(f.account));
  const tagsAtOnce = 12;
  const inboxUnread = catalog.filter((f) => f.role === 'inbox').reduce((n, f) => n + f.unread, 0);
  /** Before the first LIST, the inbox's number comes from the view's count, as it did. */
  const inboxCount = catalog.some((f) => f.role === 'inbox') ? inboxUnread : counts.all ?? 0;

  /** A fixed entry: the inbox keeps the tab the person was on; the rest are their own filter. */
  const goEntry = (entry: MailFolderEntry): void => {
    mailDraftsView.value = false;
    mailFolder.value = null;
    mailTag.value = null;
    if (entry.inbox) {
      if (!isInboxTab(filter)) mailFilter.value = 'all';
    } else {
      mailFilter.value = entry.filter;
    }
    onNavigate?.();
  };
  const goFolder = (one: MailFolderView): void => {
    mailDraftsView.value = false;
    mailAccount.value = one.account;
    mailFolder.value = { account: one.account, name: one.name, display: one.display };
    mailTag.value = null;
    mailFilter.value = 'folder';
    onNavigate?.();
  };
  const goDrafts = (): void => {
    mailDraftsView.value = true;
    mailFolder.value = null;
    mailTag.value = null;
    onNavigate?.();
  };
  const entryActive = (entry: MailFolderEntry): boolean => !draftsOn && (entry.inbox ? isInboxTab(filter) : filter === entry.filter);
  const folderActive = (one: MailFolderView): boolean =>
    !draftsOn && filter === 'folder' && picked?.account === one.account && picked.name === one.name;
  const iconOf = (one: MailFolderView): IconName =>
    one.role === 'junk' ? 'alert' : one.role === 'trash' ? 'trash' : one.role === 'archive' ? 'archive' : 'folder';

  const icon = (name: IconName): preact.JSX.Element => (
    <span class="bt-mail-nav-icon" aria-hidden="true"><DesignIcon name={name} size={15} /></span>
  );
  const countOf = (n: number): string | undefined => (n > 0 ? String(n) : undefined);

  const entryRow = (entry: MailFolderEntry): preact.JSX.Element => {
    const count = entry.inbox ? inboxCount : counts[entry.filter] ?? 0;
    return (
      <ListRow
        key={entry.filter}
        selected={entryActive(entry)}
        leading={icon(entry.icon)}
        title={tr(entry.label)}
        meta={countOf(count)}
        ariaLabel={count ? `${tr(entry.label)}, ${tr('mail.unread', { n: count })}` : undefined}
        onClick={() => goEntry(entry)}
      />
    );
  };
  const folderRow = (one: MailFolderView, label: string, glyph: IconName): preact.JSX.Element => {
    const note = one.synced ? '' : tr('mail.folderNotSynced');
    return (
      <ListRow
        key={`${one.account}:${one.name}`}
        selected={folderActive(one)}
        leading={icon(glyph)}
        title={label}
        subtitle={note ? <span class="ds-meta">{note}</span> : undefined}
        meta={countOf(one.unread)}
        ariaLabel={[label, note, one.unread ? tr('mail.unread', { n: one.unread }) : ''].filter(Boolean).join(', ') || undefined}
        onClick={() => goFolder(one)}
      />
    );
  };

  const renderNodes = (nodes: readonly FolderNode[], nested = false): preact.JSX.Element => (
    <Tree nested={nested}>
      {nodes.map((node) => (
        <TreeItem key={node.folder.name}>
          {node.folder.selectable
            ? folderRow(node.folder, node.folder.display, iconOf(node.folder))
            : <span class="bt-mail-nav-parent">{node.folder.display}</span>}
          {node.kids.length ? renderNodes(node.kids, true) : null}
        </TreeItem>
      ))}
    </Tree>
  );

  const groups = shown
    .map((account) => ({ account, nodes: folderNodes(catalog.filter((f) => f.account === account.id)) }))
    .filter((group) => group.nodes.length > 0);
  const tagTotal = tags.length;
  const shownTags = (list: readonly MailTagView[]): readonly MailTagView[] => allTags ? list : list.slice(0, tagsAtOnce);

  return (
    <div class="bt-mail-nav">
      {onCompose ? (
        <Button variant="primary" icon="pencil" class="bt-mail-compose-new" onClick={onCompose}>{tr('mail.compose')}</Button>
      ) : null}
      {entryRow(RECEIVED)}
      {entryRow(STARRED)}
      <ListRow
        key="drafts"
        selected={draftsOn}
        leading={icon('file')}
        title={tr('mail.folderDrafts')}
        meta={countOf(draftsCount ?? 0)}
        ariaLabel={draftsCount ? `${tr('mail.folderDrafts')}, ${tr('mail.draftsCount', { n: draftsCount })}` : undefined}
        onClick={goDrafts}
      />
      {entryRow(SENT)}
      {entryRow(EVERYWHERE)}
      {entryRow(SPAM)}
      {entryRow(TRASH)}
      {legacyEntryShown(mailLegacy.value) ? (
        <ListRow
          key="legacy"
          selected={entryActive(ARCHIVED)}
          leading={icon(ARCHIVED.icon)}
          title={tr(ARCHIVED.label)}
          meta={String(mailLegacy.value!.archived + mailLegacy.value!.discarded)}
          onClick={() => goEntry(ARCHIVED)}
        />
      ) : null}
      {groups.length ? <GroupHeading label={tr('mail.folderGroup')} flush /> : null}
      {groups.map((group) => (
        <div key={group.account.id} class="bt-mail-nav-account">
          {groups.length > 1 ? <GroupHeading level={3} label={group.account.name} flush /> : null}
          {renderNodes(group.nodes)}
        </div>
      ))}
      {tagTotal ? <GroupHeading label={tr('mail.tagGroup')} flush /> : null}
      {tagTotal ? (
        <div class="bt-mail-nav-account bt-mail-nav-tags">
          {shownTags(tags).map((tag) => (
            <ListRow
              key={tag.id}
              selected={filter === 'tag' && tagged === tag.id}
              dot={tag.color}
              title={tag.name}
              onClick={() => onTag?.(tag)}
            />
          ))}
        </div>
      ) : null}
      {tagTotal > tagsAtOnce ? (
        <Button size="sm" variant="ghost" class="bt-mail-tagall" ariaExpanded={allTags} onClick={() => setAllTags((v) => !v)}>
          {allTags ? tr('mail.tagShowLess') : tr('mail.tagShowAll', { n: tagTotal })}
        </Button>
      ) : null}
    </div>
  );
}
