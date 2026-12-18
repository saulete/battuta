import { extname } from 'node:path';

export type PreviewKind = 'image' | 'pdf' | 'audio' | 'video' | 'archive';

/**
 * What the Files panel shows in the page (spec 6): images, PDFs, audio, video and ZIP archives,
 * by extension, with the type they are served with. The extension decides; only when the bytes are
 * clearly another type of this list is that type used instead (`shownAs`). Always `nosniff`.
 *
 * Invariant: `view` never serves text, HTML, an archive or any type the browser
 * would open as a document; an SVG only with its own sandboxing policy. Tested.
 */
const PREVIEW: Record<string, { type: string; kind: PreviewKind }> = {
  '.pdf': { type: 'application/pdf', kind: 'pdf' },
  '.png': { type: 'image/png', kind: 'image' },
  '.jpg': { type: 'image/jpeg', kind: 'image' },
  '.jpeg': { type: 'image/jpeg', kind: 'image' },
  '.gif': { type: 'image/gif', kind: 'image' },
  '.webp': { type: 'image/webp', kind: 'image' },
  '.avif': { type: 'image/avif', kind: 'image' },
  '.bmp': { type: 'image/bmp', kind: 'image' },
  '.ico': { type: 'image/x-icon', kind: 'image' },
  '.svg': { type: 'image/svg+xml', kind: 'image' },
  '.mp3': { type: 'audio/mpeg', kind: 'audio' },
  '.wav': { type: 'audio/wav', kind: 'audio' },
  '.m4a': { type: 'audio/mp4', kind: 'audio' },
  '.ogg': { type: 'audio/ogg', kind: 'audio' },
  '.oga': { type: 'audio/ogg', kind: 'audio' },
  '.opus': { type: 'audio/ogg', kind: 'audio' },
  '.flac': { type: 'audio/flac', kind: 'audio' },
  '.mp4': { type: 'video/mp4', kind: 'video' },
  '.m4v': { type: 'video/mp4', kind: 'video' },
  '.webm': { type: 'video/webm', kind: 'video' },
  '.mov': { type: 'video/quicktime', kind: 'video' },
  '.zip': { type: 'application/zip', kind: 'archive' },
};

/**
 * What «Abrir» hands to the system's own app: a closed list of documents. Nothing the system would
 * run or follow (bundles, scripts, executables, installers, shortcuts, web pages, SVG, macro files).
 */
const OPENABLE = new Set([
  '.pdf',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.tif', '.tiff', '.heic',
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.log', '.json',
  '.rtf', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp',
  '.mp3', '.m4a', '.wav', '.ogg', '.oga', '.opus', '.flac', '.mp4', '.m4v', '.mov', '.webm',
]);

const starts = (b: Buffer, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (b: Buffer, s: string, at = 0) => starts(b, [...Buffer.from(s, 'latin1')], at);
const zip = (b: Buffer) => ascii(b, 'PK\x03\x04');
const isoMedia = (b: Buffer) => ascii(b, 'ftyp', 4);
const ogg = (b: Buffer) => ascii(b, 'OggS');
/**
 * The first bytes have to be what the extension says (a program renamed `.pdf` is refused before
 * any app sees it). Text formats only need to be text.
 */
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  '.pdf': (b) => ascii(b, '%PDF-'),
  '.png': (b) => starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  '.jpg': (b) => starts(b, [0xff, 0xd8, 0xff]),
  '.jpeg': (b) => starts(b, [0xff, 0xd8, 0xff]),
  '.gif': (b) => ascii(b, 'GIF87a') || ascii(b, 'GIF89a'),
  '.webp': (b) => ascii(b, 'RIFF') && ascii(b, 'WEBP', 8),
  '.avif': isoMedia,
  '.heic': isoMedia,
  '.bmp': (b) => ascii(b, 'BM'),
  '.ico': (b) => starts(b, [0, 0, 1, 0]),
  '.tif': (b) => ascii(b, 'II*\x00') || ascii(b, 'MM\x00*'),
  '.tiff': (b) => ascii(b, 'II*\x00') || ascii(b, 'MM\x00*'),
  '.svg': (b) => /<svg[\s>]/i.test(b.subarray(0, 4096).toString('utf8')) && !b.subarray(0, 4096).includes(0),
  '.rtf': (b) => ascii(b, '{\\rtf'),
  '.docx': zip, '.xlsx': zip, '.pptx': zip, '.odt': zip, '.ods': zip, '.odp': zip,
  '.mp3': (b) => ascii(b, 'ID3') || (b.length > 1 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0),
  '.m4a': isoMedia, '.mp4': isoMedia, '.m4v': isoMedia, '.mov': (b) => isoMedia(b) || ascii(b, 'moov', 4) || ascii(b, 'wide', 4) || ascii(b, 'mdat', 4),
  '.wav': (b) => ascii(b, 'RIFF') && ascii(b, 'WAVE', 8),
  '.ogg': ogg, '.oga': ogg, '.opus': ogg,
  '.flac': (b) => ascii(b, 'fLaC'),
  '.webm': (b) => starts(b, [0x1a, 0x45, 0xdf, 0xa3]),
  '.zip': zip,
};
/** How many bytes `contentMatches` needs. */
export const HEAD_BYTES = 4096;

/** The file's first bytes agree with its extension (text formats: no NUL byte). Empty files never do. */
export function contentMatches(name: string, head: Buffer): boolean {
  if (!head.length) return false;
  const check = MAGIC[ext(name)];
  return check ? check(head) : !head.includes(0);
}

const ext = (name: string) => extname(name).toLowerCase();

export function previewOf(name: string): { type: string; kind: PreviewKind } | null {
  return PREVIEW[ext(name)] ?? null;
}

/**
 * Signatures clear enough to say what a file is whatever its name (spec 6): binary types of the
 * preview list only. Never SVG, HTML or any text (they would be read as something they are not),
 * nor weak ones (ico, a bare MP3 frame, ISO media brands shared by pictures and videos).
 */
const SNIFF = ['.pdf', '.png', '.jpg', '.gif', '.webp', '.wav', '.ogg', '.flac', '.webm', '.zip'];
const sniffMp3 = (b: Buffer) => ascii(b, 'ID3');

/** What the bytes clearly are, as an extension of the preview list, or null. */
export function sniff(head: Buffer): string | null {
  if (!head.length) return null;
  if (sniffMp3(head)) return '.mp3';
  return SNIFF.find((e) => MAGIC[e]!(head)) ?? null;
}

/**
 * How the page shows a file: by its extension when the bytes agree, or as what the bytes clearly
 * are when they do not (`sniffed`: «Se llama .jpg pero es un PNG»). Null: not shown as media.
 */
export function shownAs(name: string, head: Buffer): { type: string; kind: PreviewKind; sniffed: string | null } | null {
  if (contentMatches(name, head)) { const own = previewOf(name); return own ? { ...own, sniffed: null } : null; }
  const real = sniff(head);
  if (!real) return null;
  // Formats that are a ZIP inside (a book, a Java package…): listed as an archive, nothing lies.
  return { ...PREVIEW[real]!, sniffed: real === '.zip' && ZIP_BASED.has(ext(name)) ? null : real };
}

const ZIP_BASED = new Set(['.epub', '.jar', '.war', '.apk', '.aab', '.ipa', '.xpi', '.crx', '.whl', '.nupkg', '.vsix', '.odg', '.otp', '.ott', '.ots', '.kmz', '.3mf', '.cbz', '.pages', '.numbers', '.key', '.sketch', '.xmind']);

/** The name promises a type with a signature (a .pdf, a .docx) and the bytes are not that type. */
export function wrongType(name: string, head: Buffer): boolean {
  return head.length > 0 && !!MAGIC[ext(name)] && !MAGIC[ext(name)]!(head);
}

/** By name only; the caller also checks it is a plain file and `contentMatches`. */
export function openableName(name: string): boolean {
  return OPENABLE.has(ext(name));
}
