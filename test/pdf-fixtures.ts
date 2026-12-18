import { createHash } from 'node:crypto';

/**
 * Small PDFs written by hand for the tests: pages of text in Helvetica, pages with no
 * text (as a scan would be), and the standard security handler (revision 2, 40-bit RC4) with a user
 * password or with only an owner password (it opens without one). Made-up text only.
 */
/** `cjk`: lines drawn in a CJK font with a predefined character map and no font file (UniGB-UCS2-H). */
export interface PdfPage { lines: string[]; cjk?: string[] }

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const padded = (pw: string) => Buffer.concat([Buffer.from(pw, 'latin1'), PAD]).subarray(0, 32);
const md5 = (...b: Buffer[]) => createHash('md5').update(Buffer.concat(b)).digest();

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i]! + key[i % key.length]!) & 255; [s[i], s[j]] = [s[j]!, s[i]!]; }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255; j = (j + s[i]!) & 255; [s[i], s[j]] = [s[j]!, s[i]!];
    out[n] = data[n]! ^ s[(s[i]! + s[j]!) & 255]!;
  }
  return out;
}

const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);

export function makePdf(pages: PdfPage[], o: { encrypt?: { user: string; owner: string } } = {}): Buffer {
  const id = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  const P = -4;
  let key: Buffer | null = null;
  let O: Buffer | null = null;
  let U: Buffer | null = null;
  if (o.encrypt) {
    O = rc4(md5(padded(o.encrypt.owner)).subarray(0, 5), padded(o.encrypt.user));
    const p = Buffer.alloc(4); p.writeInt32LE(P);
    key = md5(padded(o.encrypt.user), O, p, id).subarray(0, 5);
    U = rc4(key, PAD);
  }
  const objKey = (n: number) => { const b = Buffer.alloc(5); b.writeUIntLE(n, 0, 3); b.writeUInt16LE(0, 3); return md5(key!, b).subarray(0, 10); };
  const objs: (Buffer | string)[] = [];
  const add = (s: Buffer | string = '') => { objs.push(s); return objs.length; };
  const catalog = add();
  const pagesObj = add();
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const cjkFont = add('<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>] >>');
  const kids: number[] = [];
  for (const page of pages) {
    const latin = page.lines.length ? `BT /F1 12 Tf 72 740 Td ${page.lines.map((l, i) => `${i ? '0 -18 Td ' : ''}(${esc(l)}) Tj`).join(' ')} ET` : '';
    const cjk = page.cjk?.length ? `BT /F2 12 Tf 72 500 Td ${page.cjk.map((l, i) => `${i ? '0 -18 Td ' : ''}<${Buffer.from(l, 'utf16le').swap16().toString('hex')}> Tj`).join(' ')} ET` : '';
    const plain = Buffer.from(latin || cjk ? `${latin} ${cjk}` : '0.9 g 72 72 468 648 re f', 'latin1');
    const n = objs.length + 1;
    const data = key ? rc4(objKey(n), plain) : plain;
    add(Buffer.concat([Buffer.from(`<< /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]));
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R /F2 ${cjkFont} 0 R >> >> /Contents ${n} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const enc = key ? add(`<< /Filter /Standard /V 1 /R 2 /O <${O!.toString('hex')}> /U <${U!.toString('hex')}> /P ${P} >>`) : 0;
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let len = parts[0]!.length;
  const offsets: number[] = [];
  objs.forEach((x, i) => {
    offsets.push(len);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), typeof x === 'string' ? Buffer.from(x, 'latin1') : x, Buffer.from('\nendobj\n', 'latin1')]);
    parts.push(b); len += b.length;
  });
  const tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((x) => `${String(x).padStart(10, '0')} 00000 n \n`).join('')}`
    + `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R${enc ? ` /Encrypt ${enc} 0 R` : ''} /ID [<${id.toString('hex')}> <${id.toString('hex')}>] >>\nstartxref\n${len}\n%%EOF\n`;
  parts.push(Buffer.from(tail, 'latin1'));
  return Buffer.concat(parts);
}
