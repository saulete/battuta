/**
 * The invoices of the demo project, as small PDFs of text. Battuta does not convert to
 * PDF, so these few files are kept in the repository, under `src/kit/demo/<language>/<folder>/` (`facturas` in Spanish, `invoices` in English), and
 * this script is how they are made: a minimal PDF with nothing that changes between runs (no date,
 * no identifier), so the same text always gives the same bytes. test/demo-project.test.ts runs it
 * and compares its output, byte by byte, with the files in the repository.
 *
 *   node scripts/make-demo-pdfs.ts     writes them again
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEMO_ROOT = fileURLToPath(new URL('../src/kit/demo/', import.meta.url));

interface Invoice { file: string; title: string; lines: string[] }

/** The invoices' folder in each language's demo (names in the demo's language). */
export const INVOICE_DIR: Record<'es' | 'en', string> = { es: 'facturas', en: 'invoices' };

/** Made-up invoices of a made-up shop, in each language, with that language's file names. */
export const INVOICES: Record<'es' | 'en', Invoice[]> = {
  es: [
    { file: 'factura-001.pdf', title: 'Factura 001', lines: ['Imprenta Sol', 'Para: Papelería Alba', 'Fecha: 5 de octubre de 2026', '', 'Concepto: 2.000 folletos de la campaña de otoño', 'Base: 240,00 €', 'IVA (21 %): 50,40 €', 'Total: 290,40 €', '', 'Pago: a 30 días de la fecha de la factura.'] },
    { file: 'factura-002.pdf', title: 'Factura 002', lines: ['Imprenta Sol', 'Para: Papelería Alba', 'Fecha: 2 de noviembre de 2026', '', 'Concepto: 500 tarjetas de visita y 300 carteles', 'Base: 180,00 €', 'IVA (21 %): 37,80 €', 'Total: 217,80 €', '', 'Pago: a 30 días de la fecha de la factura.'] },
    { file: 'factura-003.pdf', title: 'Factura 003', lines: ['Cartonajes del Norte', 'Para: Papelería Alba', 'Fecha: 9 de noviembre de 2026', '', 'Concepto: 100 cajas de cartón para envíos', 'Base: 95,00 €', 'IVA (21 %): 19,95 €', 'Total: 114,95 €', '', 'Pago: por transferencia, a 15 días.'] },
  ],
  en: [
    { file: 'invoice-001.pdf', title: 'Invoice 001', lines: ['Sun Printers', 'To: Alba Stationery', 'Date: 5 October 2026', '', 'Item: 2,000 leaflets for the autumn campaign', 'Net: €240.00', 'VAT (21 %): €50.40', 'Total: €290.40', '', 'Payment: within 30 days of the invoice date.'] },
    { file: 'invoice-002.pdf', title: 'Invoice 002', lines: ['Sun Printers', 'To: Alba Stationery', 'Date: 2 November 2026', '', 'Item: 500 business cards and 300 posters', 'Net: €180.00', 'VAT (21 %): €37.80', 'Total: €217.80', '', 'Payment: within 30 days of the invoice date.'] },
    { file: 'invoice-003.pdf', title: 'Invoice 003', lines: ['Northern Cardboard', 'To: Alba Stationery', 'Date: 9 November 2026', '', 'Item: 100 cardboard boxes for shipping', 'Net: €95.00', 'VAT (21 %): €19.95', 'Total: €114.95', '', 'Payment: by bank transfer, within 15 days.'] },
  ],
};

/** A text as a PDF string in WinAnsi: the euro sign is 0x80, other characters past Latin-1 become «?». */
function pdfString(s: string): string {
  let out = '(';
  for (const ch of s) {
    const c = ch === '€' ? 0x80 : (ch.codePointAt(0) ?? 63) < 256 ? ch.codePointAt(0)! : 63;
    if (c === 0x28 || c === 0x29 || c === 0x5c) out += `\\${String.fromCharCode(c)}`;
    else if (c < 0x20 || c > 0x7e) out += `\\${c.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(c);
  }
  return `${out})`;
}

/** One A4 page with a title and lines of text, in the PDF's own Helvetica: nothing to embed, nothing that changes. */
export function textPdf(title: string, lines: string[]): Buffer {
  const content = [
    'BT', '/F2 18 Tf', '56 770 Td', `${pdfString(title)} Tj`, 'ET',
    'BT', '/F1 11 Tf', '16 TL', '56 730 Td', ...lines.flatMap((l, i) => [...(i ? ['T*'] : []), `${pdfString(l)} Tj`]), 'ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    `<< /Title ${pdfString(title)} >>`,
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** The invoices of a language, as they are kept in the repository. */
export function demoPdfs(lang: 'es' | 'en'): { file: string; data: Buffer }[] {
  return INVOICES[lang].map((x) => ({ file: x.file, data: textPdf(x.title, x.lines) }));
}

/** Writes them under `root/<language>/<folder>/`. */
export async function writeDemoPdfs(root = DEMO_ROOT): Promise<void> {
  for (const lang of ['es', 'en'] as const) {
    const dir = join(root, lang, INVOICE_DIR[lang]);
    await mkdir(dir, { recursive: true });
    for (const p of demoPdfs(lang)) await writeFile(join(dir, p.file), p.data);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await writeDemoPdfs();
