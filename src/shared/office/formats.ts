/**
 * Which files Battuta's own Office readers open (spec 6), by name. Kept apart from the
 * readers so the page can ask without loading them.
 */
export type OfficeFormat = 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'epub' | 'rtf';
export type OfficeShape = 'doc' | 'sheet' | 'deck' | 'book';

const BY_EXT: Record<string, OfficeFormat> = {
  docx: 'docx', docm: 'docx', dotx: 'docx', dotm: 'docx',
  xlsx: 'xlsx', xlsm: 'xlsx', xltx: 'xlsx', xltm: 'xlsx',
  pptx: 'pptx', pptm: 'pptx', potx: 'pptx', potm: 'pptx', ppsx: 'pptx', ppsm: 'pptx',
  odt: 'odt', ott: 'odt', ods: 'ods', ots: 'ods', odp: 'odp', otp: 'odp',
  epub: 'epub', rtf: 'rtf',
};
export const SHAPE: Record<OfficeFormat, OfficeShape> = { docx: 'doc', odt: 'doc', rtf: 'doc', xlsx: 'sheet', ods: 'sheet', pptx: 'deck', odp: 'deck', epub: 'book' };

/** The reader for a file name, or null (old binary formats like doc, xls and ppt have none). */
export function officeFormat(name: string): OfficeFormat | null {
  return BY_EXT[/\.([^./]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''] ?? null;
}
