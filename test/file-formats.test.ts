import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectSeparator, isNumeric, parseCsv } from '../web/src/lib/formats/csv.ts';
import { decodeWords, parseMail, parseParams, pictureType } from '../web/src/lib/formats/mail.ts';
import { parseCalendar, parseContacts } from '../web/src/lib/formats/cards.ts';

test('CSV: quotes, doubled quotes, line breaks in a cell, BOM and the separator of the file', () => {
  const es = '﻿Fecha;Concepto;Importe (€);Notas\r\n28/09/2026;Señal;1.500,00;"Pedido nº 1; ""señal"" del 25 %"\r\n05/10/2026;Horno;706,00;"dos\nlíneas"\r\n';
  assert.deepEqual(detectSeparator(es, 'gastos.csv'), { sep: ';', skip: 0 });
  assert.deepEqual(parseCsv(es, ';').rows, [
    ['Fecha', 'Concepto', 'Importe (€)', 'Notas'],
    ['28/09/2026', 'Señal', '1.500,00', 'Pedido nº 1; "señal" del 25 %'],
    ['05/10/2026', 'Horno', '706,00', 'dos\nlíneas'],
  ]);
  assert.equal(detectSeparator('a,b,c\n1,2,3\n4,5,6\n', 'x.csv').sep, ',');
  assert.equal(detectSeparator('a\tb\n1\t2\n', 'x.tsv').sep, '\t');
  assert.equal(detectSeparator('a|b|c\n1|2|3\n', 'x.csv').sep, '|');
  assert.deepEqual(detectSeparator('sep=;\na;b\n', 'x.csv'), { sep: ';', skip: 6 });
  assert.equal(detectSeparator('just one column\nmore\n', 'x.csv').sep, ',');
  const many = parseCsv('a\nb\nc\nd\n', ',', 2);
  assert.deepEqual([many.rows.length, many.more], [2, true]);
  assert.deepEqual(parseCsv('a,b', ',').rows, [['a', 'b']], 'no newline at the end');
  for (const n of ['1.500,00', '-3', '25 %', '€ 12', '(40)', '1,234.5']) assert.ok(isNumeric(n), n);
  for (const t of ['28/09/2026', 'CN-88213', 'abc', '']) assert.ok(!isNumeric(t), t);
});

const enc = (s: string) => new TextEncoder().encode(s);

test('mail: encoded headers, multipart, quoted-printable, base64, charsets and attachments', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const eml = [
    'From: Cocinas =?utf-8?q?N=C3=B3rdicas?= <pedidos@cocinas.example>',
    'To: Ana <ana@correo.example>',
    'Subject: RE: =?utf-8?q?Confirmaci=C3=B3n_de_pedido_=E2=80=93?= fecha',
    ' de entrega =?utf-8?q?=F0=9F=9A=9A?=',
    'Date: Fri, 16 Oct 2026 11:24:03 +0200',
    'Content-Type: multipart/mixed; boundary="==outer=="',
    '',
    'preamble',
    '--==outer==',
    'Content-Type: multipart/alternative;',
    ' boundary="==inner=="',
    '',
    '--==inner==',
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    'se entregar=C3=A1 el lunes 26 de octubr=',
    'e',
    '--==inner==',
    'Content-Type: text/html; charset="iso-8859-1"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('<p>entregar\xe1 <img src="cid:logo@x"></p>', 'latin1').toString('base64'),
    '--==inner==--',
    '--==outer==',
    'Content-Type: image/png; name="logo.png"',
    'Content-ID: <logo@x>',
    'Content-Transfer-Encoding: base64',
    '',
    png.toString('base64'),
    '--==outer==',
    'Content-Type: application/pdf',
    "Content-Disposition: attachment; filename*=utf-8''presupuesto%20a%C3%B1o.pdf",
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('%PDF-1.4').toString('base64'),
    '--==outer==--',
    'epilogue',
  ].join('\r\n');
  const m = parseMail(enc(eml));
  assert.equal(m.from, 'Cocinas Nórdicas <pedidos@cocinas.example>');
  assert.equal(m.subject, 'RE: Confirmación de pedido – fecha de entrega 🚚');
  assert.equal(m.date, 'Fri, 16 Oct 2026 11:24:03 +0200');
  assert.equal(m.text, 'se entregará el lunes 26 de octubre');
  assert.equal(m.html, '<p>entregará <img src="cid:logo@x"></p>');
  assert.deepEqual(m.attachments.map((a) => [a.name, a.type, a.size, a.cid, a.inline]), [
    ['logo.png', 'image/png', png.length, 'logo@x', true],
    ['presupuesto año.pdf', 'application/pdf', 8, null, false],
  ]);
  assert.equal(pictureType(m.attachments[0]!.bytes), 'image/png');
  assert.equal(pictureType(m.attachments[1]!.bytes), null);
  // A plain message without MIME, with an 8-bit Windows header.
  const plain = parseMail(Uint8Array.from(Buffer.from('Subject: Caf\xe9\n\nHola\n', 'latin1')));
  assert.deepEqual([plain.subject, plain.text, plain.html], ['Café', 'Hola\n', null]);
});

test('mail: parameters and encoded words', () => {
  assert.deepEqual(parseParams('Text/Plain; charset="utf-8"; format=flowed'), { value: 'text/plain', params: { charset: 'utf-8', format: 'flowed' } });
  assert.equal(parseParams("attachment; filename*0*=utf-8''a%C3%B1o; filename*1=.txt").params.filename, 'año.txt');
  assert.equal(parseParams('attachment; filename="a;b.txt"').params.filename, 'a;b.txt');
  assert.equal(decodeWords('=?ISO-8859-1?B?Q2Fm6Q==?= =?utf-8?Q?_bar?='), 'Café bar');
  assert.equal(decodeWords('=?x-unknown?Q?caf=C3=A9?='), 'café', 'unknown charset falls back to UTF-8');
});

test('calendar: events with zones, all-day dates, people and repetition', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VTIMEZONE', 'TZID:Europe/Madrid', 'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'END:STANDARD', 'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'DTSTART;TZID=Europe/Madrid:20261110T090000',
    'DTEND;TZID=Europe/Madrid:20261110T110000',
    'SUMMARY:Fontanero: conectar lavavajillas',
    'DESCRIPTION:Revisar la fuga\\, del sifón.\\nTraer: llave de paso',
    'LOCATION:C/ de los Olmos 14\\, 3º B',
    'ORGANIZER;CN=Ana García:mailto:ana@correo.example',
    'ATTENDEE;CN=Luis Martín;PARTSTAT=ACCEPTED:mailto:luis',
    ' @fontaneria.example',
    'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4',
    'BEGIN:VALARM', 'DESCRIPTION:Fontanero en 1 hora', 'END:VALARM',
    'END:VEVENT',
    'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261126', 'SUMMARY:Entrega', 'DTEND:20261126T100000Z', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const [a, b] = parseCalendar(ics);
  assert.equal(a!.summary, 'Fontanero: conectar lavavajillas');
  assert.equal(a!.description, 'Revisar la fuga, del sifón.\nTraer: llave de paso', 'the alarm text does not replace it');
  assert.equal(a!.location, 'C/ de los Olmos 14, 3º B');
  assert.equal(a!.organizer, 'Ana García <ana@correo.example>');
  assert.deepEqual(a!.attendees, ['Luis Martín <luis@fontaneria.example>']);
  assert.deepEqual([a!.start!.zone, a!.start!.allDay, a!.start!.date.toISOString()], ['Europe/Madrid', false, '2026-11-10T09:00:00.000Z']);
  assert.deepEqual(a!.repeat, { freq: 'WEEKLY', interval: 2, count: 4, until: null });
  assert.deepEqual([b!.summary, b!.start!.allDay, b!.end!.utc], ['Entrega', true, true]);
});

test('contacts: vCard 3 and 2.1 (quoted-printable, bare types, photo)', () => {
  const v3 = [
    'BEGIN:VCARD', 'VERSION:3.0', 'N:Martín Pérez;Luis;;;', 'FN:Luis Martín Pérez', 'ORG:Fontanería Martín',
    'TEL;TYPE=CELL,VOICE:+34 600 333 444', 'EMAIL;TYPE=INTERNET,WORK:luis@fontaneria.example',
    'ADR;TYPE=WORK:;;C/ del Agua 3\\, local 2;Madrid;Madrid;28012;España',
    'NOTE:Cobra 45 €/hora + de', ' splazamiento.', 'END:VCARD',
  ].join('\r\n');
  const [c] = parseContacts(v3);
  assert.equal(c!.name, 'Luis Martín Pérez');
  assert.equal(c!.org, 'Fontanería Martín');
  assert.deepEqual(c!.phones, [{ type: 'cell', value: '+34 600 333 444' }]);
  assert.deepEqual(c!.emails, [{ type: 'work', value: 'luis@fontaneria.example' }]);
  assert.deepEqual(c!.addresses, [{ type: 'work', value: 'C/ del Agua 3, local 2, Madrid, Madrid, 28012, España' }]);
  assert.equal(c!.note, 'Cobra 45 €/hora + desplazamiento.');
  const v21 = [
    'BEGIN:VCARD', 'VERSION:2.1', 'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Garc=C3=ADa;Ana;;;',
    'TEL;CELL;VOICE:600111222',
    'NOTE;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Primera l=C3=ADnea =',
    'y m=C3=A1s',
    `PHOTO;ENCODING=BASE64;TYPE=PNG:${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')}`,
    'END:VCARD',
  ].join('\r\n');
  const [d] = parseContacts(v21);
  assert.equal(d!.name, 'Ana García', 'from N when there is no FN');
  assert.deepEqual(d!.phones, [{ type: 'cell', value: '600111222' }]);
  assert.equal(d!.note, 'Primera línea y más');
  assert.equal(pictureType(d!.photo!), 'image/png');
});

test('page: its own policy goes before anything the document says', async () => {
  const { pageDoc, looksLikeHtml, PAGE_POLICY, PAGE_SANDBOX } = await import('../web/src/lib/formats/page.ts');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">`;
  assert.ok(pageDoc('<!DOCTYPE html><html><head><base href="https://x.example/"><script>1</script>').startsWith(`<!DOCTYPE html>${meta}`));
  assert.ok(pageDoc('<p>hola</p>').startsWith(meta));
  assert.ok(pageDoc('﻿<!-- saved --> <!doctype html><p>').startsWith(`﻿<!-- saved --> <!doctype html>${meta}`));
  assert.ok(pageDoc('<meta http-equiv="refresh" content="0;url=https://x.example">').startsWith(meta), 'the file\'s own meta comes after');
  for (const rule of ["default-src 'none'", "script-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-src 'none'", "object-src 'none'"]) assert.ok(PAGE_POLICY.includes(rule), rule);
  assert.ok(!/allow-scripts|allow-same-origin|allow-forms|allow-top-navigation|allow-downloads/.test(PAGE_SANDBOX));
  assert.ok(looksLikeHtml('  <!doctype html><p>Sesión caducada'));
  assert.ok(looksLikeHtml('<HTML lang="es">'));
  assert.ok(!looksLikeHtml('%PDF-1.4'));
  assert.ok(!looksLikeHtml('<htmlish>'));
  assert.ok(looksLikeHtml('<!-- a --><!-- b -->\n<!DOCTYPE html>'));
  assert.ok(!looksLikeHtml('<!-- not closed <!doctype html>'));
  assert.ok(pageDoc('<!-- a --> <!-- b --><p>').startsWith(`<!-- a --> <!-- b -->${meta}`));
});

test('page: a run of comments is read in linear time', async () => {
  // Each `-->` could end a comment or sit inside a longer one: thirty of them took seconds.
  const { pageDoc, looksLikeHtml } = await import('../web/src/lib/formats/page.ts');
  for (const text of [`<!--${'--><!--'.repeat(20_000)}x`, `${'<!---->'.repeat(20_000)}<!--`, `<!--${'-'.repeat(50_000)}`]) {
    const started = performance.now();
    assert.equal(looksLikeHtml(text), false);
    assert.ok(pageDoc(text).includes('Content-Security-Policy'));
    assert.ok(performance.now() - started < 500, `took ${Math.round(performance.now() - started)} ms`);
  }
});

test('JSON tree: kinds, children, numbers with all their digits, errors', async () => {
  const { parseJson, kindOf, entriesOf, shown, RawNumber } = await import('../web/src/lib/formats/tree.ts');
  const r = parseJson('﻿{"id": 12345678901234567890, "n": 1.5, "a": [true, null, "x"], "o": {}}');
  assert.ok(!('error' in r));
  const v = (r as { value: Record<string, unknown>; nodes: number }).value;
  assert.equal((r as { nodes: number }).nodes, 8);
  assert.ok(v.id instanceof RawNumber, 'a big integer keeps its digits');
  assert.equal(shown(v.id), '12345678901234567890');
  assert.equal(shown(v.n), '1.5');
  assert.deepEqual(['object', 'number', 'array', 'string', 'null', 'boolean'], [kindOf(v), kindOf(v.id), kindOf(v.a), kindOf('x'), kindOf(null), kindOf(true)]);
  assert.deepEqual(entriesOf(v.a).map(([k]) => k), ['0', '1', '2']);
  assert.deepEqual(entriesOf(v.id), []);
  assert.equal(shown('dijo "hola"'), '"dijo \\"hola\\""');
  assert.ok('error' in parseJson('{"a": 1,}'));
});

test('first view: own views and media open in them; plain text on its changes only when changed', async () => {
  const { firstMode, renderedAs } = await import('../web/src/file-views.ts');
  const f = (path: string, extra: Record<string, unknown> = {}) => ({ path, text: 'x', binary: false, tooBig: false, size: 1, etag: 'e', preview: null, openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false, ...extra }) as never;
  // A file with its own view opens in it, new or changed.
  for (const p of ['gastos.csv', 'plan.md', 'pagina.html', 'datos.json', 'catalogo.xml', 'cita.ics', 'luis.vcf', 'correo.eml']) {
    assert.equal(firstMode(f(p), undefined, 'A'), 'doc', p);
    assert.equal(firstMode(f(p), undefined, 'M'), 'doc', p);
  }
  assert.equal(firstMode(f('foto.png', { preview: 'image', text: null }), undefined, 'M'), 'view');
  // Plain text: changes when changed, its text when new (all of it would be an addition).
  assert.equal(firstMode(f('notas.txt'), undefined, 'M'), 'changes');
  assert.equal(firstMode(f('notas.txt'), undefined, 'A'), 'file');
  assert.equal(firstMode(f('notas.txt'), undefined, undefined), 'file');
  assert.equal(firstMode(f('notas.txt'), { before: 'old' }, 'M'), 'changes', 'a change picked in the chat');
  assert.equal(firstMode(f('notas.txt'), { before: '' }, 'A'), 'file', 'a file the chat created');
  assert.equal(firstMode(f('acta.docx', { text: null, binary: true }), undefined, 'A'), 'file');
  // A big email is read from its bytes; a «PDF» that is a web page can be seen as one.
  assert.equal(renderedAs(f('big.eml', { text: null, tooBig: true })), 'mail');
  assert.equal(renderedAs(f('factura.pdf', { wrongType: true, text: '<!doctype html><p>caducada' })), 'page');
  assert.equal(renderedAs(f('datos.json', { text: null, binary: true })), null);
});

test('Office, epub and RTF open in their own readers when the bytes are what the name says', async () => {
  const { firstMode, officeOf, renderedAs } = await import('../web/src/file-views.ts');
  const f = (path: string, extra: Record<string, unknown> = {}) => ({ path, text: null, binary: true, tooBig: false, size: 1, etag: 'e', preview: null, openable: false, sniffed: null, wrongType: false, encoding: 'utf-8', damaged: false, ...extra }) as never;
  for (const [p, r] of [['acta.docx', 'docx'], ['ACTA.DOTX', 'docx'], ['cuentas.xlsm', 'xlsx'], ['charla.ppsx', 'pptx'], ['aviso.odt', 'odt'], ['hoja.ots', 'ods'], ['diapos.odp', 'odp']] as const) assert.equal(officeOf(f(p)), r, p);
  // Past what is read as text (2 MB) it is read from its bytes too.
  assert.equal(officeOf(f('grande.xlsx', { binary: false, tooBig: true })), 'xlsx');
  // An epub is listed as an archive and read as a book.
  assert.equal(officeOf(f('libro.epub', { preview: 'archive', binary: true })), 'epub');
  assert.equal(firstMode(f('libro.epub', { preview: 'archive' }), undefined, undefined), 'view');
  // A name that lies is not read as what it says; old binary formats have no reader (the notice stays).
  assert.equal(officeOf(f('acta.docx', { wrongType: true })), null);
  assert.equal(officeOf(f('acta.docx', { preview: 'pdf', sniffed: '.pdf' })), null);
  for (const p of ['viejo.doc', 'viejo.xls', 'viejo.ppt', 'dibujo.odg', 'nota.rtf', 'foto.png']) assert.equal(officeOf(f(p)), null, p);
  // Only those with no reader get the «formato antiguo» notice; a .docx that is not a ZIP is just binary.
  const { isOldOffice } = await import('../web/src/file-views.ts');
  for (const p of ['viejo.doc', 'viejo.XLS', 'viejo.ppt', 'dibujo.odg']) assert.equal(isOldOffice(p), true, p);
  for (const p of ['acta.docx', 'hoja.xlsx', 'plan.pptx', 'aviso.odt', 'libro.epub', 'foto.png']) assert.equal(isOldOffice(p), false, p);
  // RTF is text with its own view, also when too big to edit.
  assert.equal(renderedAs(f('nota.rtf', { text: '{\\rtf1 hola}', binary: false })), 'rtf');
  assert.equal(firstMode(f('nota.rtf', { text: '{\\rtf1 hola}', binary: false }), undefined, 'M'), 'doc');
  assert.equal(renderedAs(f('nota.rtf', { binary: false, tooBig: true })), 'rtf');
  assert.equal(renderedAs(f('nota.rtf', { text: 'not rtf', binary: false, wrongType: true })), null);
});

// The Office readers loaded only when one opens, and the bar beside them: test/files-panel.test.ts.

test('Office documents are told apart from other binaries (the session can change them)', async () => {
  const { isOffice } = await import('../web/src/file-views.ts');
  for (const p of ['acta.docx', 'ACTA.DOCX', 'presupuesto.xlsx', 'macros.xlsm', 'charla.pptx', 'aviso.odt', 'hoja.ods', 'diapos.odp', 'viejo.doc', 'viejo.xls', 'viejo.ppt', 'informes/2026/plantilla.dotx']) assert.equal(isOffice(p), true, p);
  for (const p of ['foto.png', 'datos.bin', 'libro.epub', 'notas.txt', 'docx', 'acta.docx.zip', 'informe.pdf']) assert.equal(isOffice(p), false, p);
});
