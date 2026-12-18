/**
 * Development helper for the demo: a small real PDF and a PNG chart, built by hand (no dependency),
 * so the Files viewer has something to show. Invented content only.
 */
import { deflateSync } from 'node:zlib';

const pdfText = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, (c) => {
  // WinAnsi for the few accented letters of the demo texts.
  const code = ({ á: 0xe1, é: 0xe9, í: 0xed, ó: 0xf3, ú: 0xfa, ñ: 0xf1, Á: 0xc1, É: 0xc9, Ó: 0xd3, ü: 0xfc, '·': 0xb7, '€': 0x80 } as Record<string, number>)[c];
  return code ? `\\${code.toString(8).padStart(3, '0')}` : '?';
});

/** One A4 page: a title, lines of text and a few bars. */
export function makePdf(title: string, lines: string[], bars: number[] = []): Buffer {
  const content = [
    'BT /F2 22 Tf 56 770 Td', `(${pdfText(title)}) Tj`, 'ET',
    'BT /F1 12 Tf 56 735 Td 16 TL',
    ...lines.map((l) => `(${pdfText(l)}) '`),
    'ET',
    ...bars.flatMap((v, i) => [`0.22 0.42 0.78 rg ${70 + i * 60} 420 36 ${Math.round(v * 2)} re f`]),
    bars.length ? '0.6 g 56 418 m 540 418 l S' : '',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};

/** A bar chart as a PNG (RGB), `values` from 0 to 100. */
export function makeChartPng(values: number[], w = 640, h = 360): Buffer {
  const px = Buffer.alloc((w * 3 + 1) * h);
  const colors: [number, number, number][] = [[56, 107, 199], [46, 160, 120], [222, 140, 50], [180, 80, 160]];
  const barW = Math.floor((w - 80) / values.length) - 16;
  for (let y = 0; y < h; y++) {
    px[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      let rgb: [number, number, number] = (y - 20) % 60 === 0 && y < h - 40 ? [232, 232, 236] : [252, 252, 253];
      if (y === h - 40 && x > 40 && x < w - 20) rgb = [120, 120, 130];
      values.forEach((v, i) => {
        const x0 = 56 + i * (barW + 16);
        const top = h - 40 - Math.round((v / 100) * (h - 80));
        if (x >= x0 && x < x0 + barW && y >= top && y < h - 40) rgb = colors[i % colors.length]!;
      });
      px.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(px)), chunk('IEND', Buffer.alloc(0))]);
}
