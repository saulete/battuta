import type { ChatItem } from './chat.ts';

/**
 * «Enseñar un fichero»: Battuta's tool that puts a file of the session in the chat as a
 * card. The card is drawn from the tool call itself, so it is the same live and after the history
 * is read again from the transcript (spec 3 «un solo pintor de tarjetas»).
 */
export const SHOW_FILE_TOOL = 'mcp__battuta__show_file';
/** «Entregar ya convertido» (spec 6): writes a Word or Excel file and hands it over the same way, with the same card. */
export const EXPORT_FILE_TOOL = 'mcp__battuta__export_file';

/** Where the tool found the file and what it is, as the server checked it. */
export interface ShownTarget { scope: 'session' | 'project'; path: string; kind: 'image' | 'pdf' | 'file'; size: number }

/**
 * The first line of the tool's answer, `shown: v2 <scope> <kind> <size> <path>`. In the text because
 * only a tool result's text survives in the transcript. The path goes last and encoded
 * (encodeURIComponent): a file name may hold spaces, a newline or a percent sign. The
 * `v2` token tells it from the line of before, `shown: <scope> <kind> <size> <path>` with the path as
 * it was, still read in older transcripts: no scope is called `v2`, so neither passes for the other.
 */
export const shownLine = (t: ShownTarget) => `shown: v2 ${t.scope} ${t.kind} ${t.size} ${encodeURIComponent(t.path)}`;
const LINE = /^shown: (v2 )?(session|project) (image|pdf|file) (\d{1,15}) (.+)$/;

/** What a first line names, or null: not that line, or a new one whose path does not decode. */
function targetOf(first: string): ShownTarget | null {
  const m = LINE.exec(first);
  if (!m) return null;
  let path = m[5]!;
  if (m[1]) { try { path = decodeURIComponent(path); } catch { return null; } }
  return { scope: m[2] as ShownTarget['scope'], kind: m[3] as ShownTarget['kind'], size: Number(m[4]), path };
}

/**
 * The second line of the answer when Entregables kept a copy, `copy: <record id>`: the card
 * opens that copy, the version shown then. Only read right under the first line: the raw path
 * appears lower down in the answer and cannot put a line there.
 */
export const copyLine = (id: string) => `copy: ${id}`;
const COPY_LINE = /^copy: ([0-9A-Za-z-]{1,80})$/;

/**
 * The line after those (after the first, without a copy), `where: <absolute path>`, encoded as the
 * first line's path: the file as it was found, whole. The card looks for the original there, never
 * under the session's folder of now, which a session can change after showing it.
 */
export const whereLine = (abs: string) => `where: ${encodeURIComponent(abs)}`;
const WHERE_LINE = /^where: (.+)$/;
/** What a `where:` line names: an absolute path (POSIX or Windows) that decodes; null for anything else. */
function whereOf(line: string): string | null {
  const m = WHERE_LINE.exec(line);
  if (!m) return null;
  let p: string;
  try { p = decodeURIComponent(m[1]!); } catch { return null; }
  if (!(p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p))) return null;
  // Whole as Battuta writes it: never a `.` or `..` part, nor an empty one, that could point elsewhere.
  return p.split(/[\\/]/).slice(1).some((x) => !x || x === '.' || x === '..') ? null : p;
}

/**
 * Battuta's own answer, by its first line: where the file is and what it is. What an assistant's
 * translator (src/engine) checks before it calls a call of its own a card (`tool-update` with
 * `name`): the tool's name under that assistant, or a call that wraps it (OpenCode's `execute`).
 */
export function battutaAnswer(text: string): ShownTarget | null {
  const first = text.split('\n', 1)[0] ?? '';
  return first.startsWith('shown: v2 ') ? targetOf(first) : null;
}

/**
 * What Entregables did with a file shown: kept a copy (now or already), refused to copy it because
 * its name looks like a secret or it is over 50 MB, or nothing (the module is off).
 */
export type KeptAs = 'kept' | 'secret' | 'too-big' | 'off';
/** Why a card has no copy, as its answer says it (the sentences below). */
export type NotKept = 'secret' | 'too-big' | 'failed';
export const KEPT_NOTE: Record<KeptAs | 'failed', string> = {
  kept: ' Battuta kept a copy in Entregables.',
  secret: ' It was shown but not kept in Entregables: its name looks like it holds a key, a password or configuration, and Battuta never keeps a copy of those.',
  'too-big': ' It was shown but not kept in Entregables: it is larger than 50 MB, the most Battuta keeps of one file.',
  failed: ' It was shown but not kept in Entregables: Battuta could not copy it.',
  off: '',
};
const NOT_KEPT: readonly NotKept[] = ['secret', 'too-big', 'failed'];

/** The line of the answer that says `replaces` was done, as the card reads it. */
export const REPLACED_LINE = 'Replaced in Entregables: ';
export const REPLACED_TAIL = ' is now under «Superados» (the user can bring it back).';

/**
 * What a card shows: the path as the session gave it (as Battuta found it when the call does not say
 * it), its one-line caption and, from the tool's answer, where the file is and what it is (null in
 * transcripts from before that line). `replaces`: the earlier document it replaces, as the session gave
 * it, only when the answer says it was done. `copyId`: the record of the copy Entregables kept of this
 * version, when the answer names it. `where`: the file as it was found, whole (`whereLine`).
 * `notKept`: why the answer says no copy was kept. Null: not a card.
 *
 * A card is a finished call by exact name: another MCP server's «show_file» is just a tool call. Claude
 * Code names Battuta's tools so; another assistant's translator (src/engine) gives its call that name
 * only when its traits say the call is Battuta's tool, or wraps it, and the answer is Battuta's
 * (`battutaAnswer`), marking it with `via` (the call's own name). Such a card is `wrapped`: nothing
 * guarantees that name to Battuta, so its `where:` is never used.
 */
export function shownFileOf(item: ChatItem): { path: string; caption: string; target: ShownTarget | null; replaces?: string; copyId?: string; where?: string; notKept?: NotKept; wrapped?: true } | null {
  if (item.kind !== 'tool' || (item.name !== SHOW_FILE_TOOL && item.name !== EXPORT_FILE_TOOL) || item.running || !item.result || item.result.isError) return null;
  const i = (item.input ?? {}) as Record<string, unknown>;
  if (typeof i.path !== 'string' || !i.path) return null;
  const path = i.path;
  const wrapped = typeof i.via === 'string';
  const lines = item.result.text.split('\n');
  const target = targetOf(lines[0] ?? '');
  // At its fixed place only, and only under the tool's own first line.
  const copyId = target ? COPY_LINE.exec(lines[1] ?? '')?.[1] : undefined;
  // The whole line, with the very path asked for: never a line a path could have smuggled in.
  const replaces = typeof i.replaces === 'string' && i.replaces && lines.includes(`${REPLACED_LINE}${i.replaces.trim()}${REPLACED_TAIL}`) ? i.replaces : undefined;
  const where = target && !wrapped ? whereOf(lines[copyId ? 2 : 1] ?? '') : null;
  const notKept = copyId ? undefined : NOT_KEPT.find((k) => item.result!.text.includes(KEPT_NOTE[k]));
  return {
    path, caption: typeof i.caption === 'string' ? i.caption : '', target,
    ...(replaces ? { replaces } : {}), ...(copyId ? { copyId } : {}), ...(where ? { where } : {}), ...(notKept ? { notKept } : {}), ...(wrapped ? { wrapped: true as const } : {}),
  };
}

/** Bigger pictures are not drawn in the chat: each visit would download them, also on the phone. */
export const INLINE_MAX = 5 * 1024 * 1024;
/** Whether the card draws the file: a picture (as the server checked it), not too big. */
export const inlinePicture = (kind: ShownTarget['kind'], size: number) => kind === 'image' && size <= INLINE_MAX;

/** A path made plain: forward slashes, no `.` or empty parts, `..` applied. Null if it climbs above `/`. */
function plain(p: string): string[] | null {
  const out: string[] = [];
  for (const part of p.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out;
}

/**
 * For a card without the tool's line (older transcripts): which Files panel the page reads the file
 * from, the session's folder, else its project's, and the path inside it, by how the path is spelt.
 * Only to pick the panel: the server checks everything again (`fs/view`, `fs/meta`).
 */
export function shownTarget(path: string, cwd: string, projectPath: string): { scope: 'session' | 'project'; path: string } | null {
  const isAbs = path.startsWith('/') || /^[a-z]:[\\/]/i.test(path);
  const full = plain(isAbs ? path : `${cwd}/${path}`);
  if (!full) return null;
  for (const [scope, root] of [['session', cwd], ['project', projectPath]] as const) {
    const r = plain(root);
    if (!r || full.length <= r.length || r.some((x, i) => full[i] !== x)) continue;
    return { scope, path: full.slice(r.length).join('/') };
  }
  return null;
}
