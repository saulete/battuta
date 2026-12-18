/**
 * The folders of an account, from its `LIST`: what each one is for (SPECIAL-USE, or a known name
 * when the server says nothing), how the names nest with the server's delimiter, and which part of
 * the name the column shows. The name LIST gave is kept as it is: it is the key of the folder and
 * what `EXAMINE` gets back, quoted. Modified UTF-7 is decoded to be read, and a Gmail label that
 * this version writes is encoded with it, as Gmail does with a folder's name.
 */
export type MailFolderRole = 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive' | 'all' | 'flagged';

/** One mailbox as `LIST` gave it. */
export interface MailFolderInfo { name: string; flags: string[]; delimiter: string | null }

/** One mailbox with what the column, the sync and the store need to place and read it. */
export interface MailFolderNode extends MailFolderInfo {
  role: MailFolderRole | null;
  /** The last part of the name, decoded: what the column writes. */
  display: string;
  /** The name of the folder that holds this one, when the server nests them and it was listed. */
  parent: string | null;
  /** How many parents it has: the column indents it this many times. */
  depth: number;
  /** The server lets it be opened (`\Noselect` says no: it only groups others). */
  selectable: boolean;
}

const ROLES: ReadonlyArray<readonly [string, MailFolderRole]> = [
  ['\\INBOX', 'inbox'], ['\\SENT', 'sent'], ['\\DRAFTS', 'drafts'], ['\\TRASH', 'trash'],
  ['\\JUNK', 'junk'], ['\\ARCHIVE', 'archive'], ['\\ALL', 'all'], ['\\FLAGGED', 'flagged'],
];

/** The names servers give a special folder when they do not say its role with SPECIAL-USE. */
const KNOWN: ReadonlyArray<readonly [MailFolderRole, RegExp]> = [
  ['inbox', /^inbox$/i],
  ['sent', /^(sent|sent items|sent mail|sent messages|enviados|enviadas|elementos enviados|correo enviado|gesendet)$/i],
  ['drafts', /^(drafts?|borradores?|brouillons|entwürfe|bozze)$/i],
  ['trash', /^(trash|deleted items|deleted messages|papelera|eliminados|eliminadas|bin|corbeille|papierkorb)$/i],
  ['junk', /^(junk|junk e-?mail|spam|correo no deseado|indesejables|courrier ind(é|&AMk-)sirable)$/i],
  ['all', /^(all|all mail|todos|todos los mensajes|tous les messages|alle nachrichten)$/i],
  ['archive', /^(archive|archivo|archivados?|archives)$/i],
];

/** The role of a mailbox: its SPECIAL-USE flag first, then a name the common servers use. */
export function folderRole(folder: MailFolderInfo): MailFolderRole | null {
  const flags = folder.flags.map((f) => f.toUpperCase());
  for (const [flag, role] of ROLES) if (flags.includes(flag)) return role;
  const parts = folder.delimiter ? folder.name.split(folder.delimiter) : [folder.name];
  // A known name only means its role at the first level or just under INBOX: «Proyectos/Enviados»
  // is one of the person's folders, not the account's Sent.
  const knownHere = parts.length === 1 || (parts.length === 2 && /^inbox$/i.test(parts[0]!));
  if (!knownHere) return null;
  const last = displayName(folder);
  for (const [role, pattern] of KNOWN) if (pattern.test(last)) return role;
  return null;
}

/** Whether the server allows the folder to be opened. */
export function isSelectable(folder: MailFolderInfo): boolean {
  return !folder.flags.some((f) => f.toUpperCase() === '\\NOSELECT');
}

/** The last part of the name, decoded: what the column writes. */
export function displayName(folder: Pick<MailFolderInfo, 'name' | 'delimiter'>): string {
  const delimiter = folder.delimiter;
  const parts = delimiter ? folder.name.split(delimiter) : [folder.name];
  return decodeModifiedUtf7(parts[parts.length - 1] ?? folder.name);
}

/**
 * A modified UTF-7 mailbox name (RFC 3501, 5.1.3) to text, for reading only: `&` starts a run of
 * printable base64 that ends at `-`, and `&-` is a literal `&`. Anything that does not decode is
 * left as it came.
 */
export function decodeModifiedUtf7(name: string): string {
  if (!name.includes('&')) return name;
  return name.replace(/&([A-Za-z0-9+,]*)-/g, (whole, body: string) => {
    if (body === '') return '&';
    try {
      const base64 = body.replace(/,/g, '/');
      const bytes = Buffer.from(base64, 'base64');
      if (!bytes.length) return whole;
      let out = '';
      for (let at = 0; at + 1 < bytes.length; at += 2) out += String.fromCharCode((bytes[at]! << 8) | bytes[at + 1]!);
      return out;
    } catch { return whole; }
  });
}

/**
 * Text to a modified UTF-7 mailbox or label name (RFC 3501, 5.1.3), what a server reads: printable
 * ASCII as it is, `&` as `&-`, and any other run as `&` plus its UTF-16BE bytes in base64 with `,`
 * for `/` and no padding. The round trip with `decodeModifiedUtf7` is the rule.
 */
export function encodeModifiedUtf7(name: string): string {
  let out = '';
  let run = '';
  const flush = (): void => {
    if (!run) return;
    const bytes: number[] = [];
    for (let at = 0; at < run.length; at++) {
      const unit = run.charCodeAt(at);
      bytes.push((unit >> 8) & 0xff, unit & 0xff);
    }
    out += `&${Buffer.from(bytes).toString('base64').replace(/=+$/, '').replace(/\//g, ',')}-`;
    run = '';
  };
  for (let at = 0; at < name.length; at++) {
    const ch = name[at]!;
    const code = name.charCodeAt(at);
    if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += ch === '&' ? '&-' : ch;
    } else {
      run += ch;
    }
  }
  flush();
  return out;
}

/**
 * The mailboxes with their parent and depth: a name that starts with another listed name followed
 * by the server's delimiter hangs under it. The order is the one `LIST` gave, which most servers
 * send sorted; the column groups the special ones apart.
 */
export function folderTree(list: readonly MailFolderInfo[]): MailFolderNode[] {
  const names = new Set(list.map((f) => f.name));
  return list.map((folder) => {
    const role = folderRole(folder);
    const delimiter = folder.delimiter;
    const chain: string[] = [];
    if (delimiter) {
      const parts = folder.name.split(delimiter);
      for (let count = parts.length - 1; count > 0; count--) {
        const candidate = parts.slice(0, count).join(delimiter);
        if (names.has(candidate)) chain.unshift(candidate);
      }
    }
    return {
      ...folder,
      role,
      display: displayName(folder),
      parent: chain.length ? chain[chain.length - 1]! : null,
      depth: chain.length,
      selectable: isSelectable(folder),
    };
  });
}

/** The folders the sync reads: the inbox first, then the rest in the server's order. */
export interface MailSyncFolders {
  folders: MailFolderNode[];
  /** Folders the person's cap left out: they show in the column, without content. */
  overCap: string[];
}

/**
 * What a pass reads. Sent and Drafts are other stores' (a sent copy is read for the «Enviados»
 * column and drafts for the composer); a `\Noselect` folder cannot be opened; the person's hidden
 * ones stay out; and `max` caps how many are read, the inbox first, so a server with hundreds of
 * folders is paid for with a number the person set.
 */
export function foldersToSync(list: readonly MailFolderNode[], o: { hidden?: readonly string[]; max: number }): MailSyncFolders {
  const hidden = new Set(o.hidden ?? []);
  const usable = list.filter((f) => f.selectable && f.role !== 'sent' && f.role !== 'drafts' && !hidden.has(f.name));
  const inbox = usable.filter((f) => f.role === 'inbox');
  const rest = usable.filter((f) => f.role !== 'inbox');
  const ordered = [...inbox, ...rest];
  const max = Math.max(0, Math.floor(o.max));
  return { folders: ordered.slice(0, max), overCap: ordered.slice(max).map((f) => f.name) };
}

/** Whether a message is recent enough for its body to be kept: the person's days, by arrival. */
export function insideBodyWindow(receivedAt: number, days: number, now: number): boolean {
  if (!Number.isFinite(days) || days <= 0) return false;
  return receivedAt >= now - days * 24 * 3600_000;
}

/** The inbox folder of a tree, for IDLE, the classification and «Recibidos». */
export function inboxFolder(list: ReadonlyArray<{ name: string; role: string | null; selectable: boolean }>): string | null {
  return list.find((f) => f.role === 'inbox' && f.selectable)?.name ?? list.find((f) => f.selectable)?.name ?? null;
}
