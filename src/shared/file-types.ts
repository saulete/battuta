/**
 * A file's type by its extension, for its icon (spec 6): the one table Entregables, its lists and the
 * Ficheros tree share. Only what the icon says; how a file opens is the viewer's business.
 */
export type FileType = 'document' | 'sheet' | 'slides' | 'image' | 'video' | 'audio' | 'archive' | 'code' | 'other';

const BY_EXTENSION: Record<string, FileType> = {
  // Text and documents: what a person reads.
  md: 'document', markdown: 'document', txt: 'document', text: 'document', docx: 'document', doc: 'document', odt: 'document', rtf: 'document', pdf: 'document', epub: 'document', pages: 'document',
  // Spreadsheets.
  csv: 'sheet', tsv: 'sheet', xlsx: 'sheet', xls: 'sheet', xlsm: 'sheet', ods: 'sheet', numbers: 'sheet',
  // Presentations.
  pptx: 'slides', ppt: 'slides', odp: 'slides', key: 'slides',
  // Pictures.
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', avif: 'image', bmp: 'image', ico: 'image', svg: 'image', heic: 'image', tif: 'image', tiff: 'image',
  // Video and audio.
  mp4: 'video', m4v: 'video', webm: 'video', mov: 'video', mkv: 'video', avi: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio', flac: 'audio', aac: 'audio',
  // Compressed.
  zip: 'archive', gz: 'archive', tgz: 'archive', tar: 'archive', bz2: 'archive', xz: 'archive', '7z': 'archive', rar: 'archive',
  // Code and data a program reads.
  ts: 'code', tsx: 'code', js: 'code', jsx: 'code', mjs: 'code', cjs: 'code', py: 'code', rb: 'code', go: 'code', rs: 'code', java: 'code', kt: 'code', swift: 'code',
  c: 'code', h: 'code', cpp: 'code', cs: 'code', php: 'code', sh: 'code', bash: 'code', zsh: 'code', sql: 'code',
  json: 'code', jsonl: 'code', yaml: 'code', yml: 'code', toml: 'code', xml: 'code', html: 'code', htm: 'code', css: 'code', scss: 'code', vue: 'code', svelte: 'code',
};

/** The type of a file by its name or path (`informe.md` → document); `other` when its extension says nothing. */
export function fileTypeOf(name: string): FileType {
  const base = name.split(/[/\\]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? BY_EXTENSION[base.slice(dot + 1).toLowerCase()] ?? 'other' : 'other';
}

/** The icon of each type, by its name in the page's icon set. */
export const FILE_TYPE_ICON: Record<FileType, 'file-text' | 'file-sheet' | 'presentation' | 'image' | 'video' | 'audio' | 'archive' | 'file-code' | 'file'> = {
  document: 'file-text', sheet: 'file-sheet', slides: 'presentation', image: 'image', video: 'video', audio: 'audio', archive: 'archive', code: 'file-code', other: 'file',
};
