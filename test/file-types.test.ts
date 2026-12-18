import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILE_TYPE_ICON, fileTypeOf } from '../src/shared/file-types.ts';
import { fakeServer, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * A file's icon by its type (spec 6): one table of extensions for Entregables, its lists and the
 * Ficheros tree. A Markdown file is a document, never a tray; what says nothing is a plain page.
 */
fakeServer(EMPTY_STATE_ROUTES);
const { render, h } = await import('preact');
const { FileIcon } = await import('../web/src/components/FileIcon.tsx');
const { DesignIcon } = await import('../web/src/design/Icon.tsx');

test('the type of each file by its extension, whatever its case or folder', () => {
  const cases: Record<string, string> = {
    'informe.md': 'document', 'notas.TXT': 'document', 'carta.docx': 'document', 'acta.odt': 'document', 'nota.rtf': 'document', 'contrato.pdf': 'document',
    'ventas.csv': 'sheet', 'cuentas.xlsx': 'sheet', 'plan.ods': 'sheet',
    'charla.pptx': 'slides', 'charla.odp': 'slides',
    'foto.png': 'image', 'logo.SVG': 'image',
    'demo.mp4': 'video', 'clip.mov': 'video',
    'voz.mp3': 'audio', 'grabacion.wav': 'audio',
    'copia.zip': 'archive', 'datos.tar.gz': 'archive',
    'src/app.ts': 'code', 'main.py': 'code', 'datos.json': 'code', 'index.html': 'code', 'estilo.css': 'code',
    'Makefile': 'other', 'sin-extension': 'other', '.env': 'other', 'raro.xyz': 'other',
  };
  for (const [name, type] of Object.entries(cases)) assert.equal(fileTypeOf(name), type, name);
});

test('each type has an icon of the page’s set, and FileIcon draws it (a picture by its row, a folder, a plain page)', () => {
  const box = document.createElement('div');
  const drawn = (props: Parameters<typeof FileIcon>[0]) => { render(h(FileIcon, props), box); return box.innerHTML; };
  const icon = (name: Parameters<typeof DesignIcon>[0]['name']) => { render(h(DesignIcon, { name, size: 14 }), box); return box.innerHTML; };
  for (const name of Object.values(FILE_TYPE_ICON)) assert.ok(icon(name).includes('<path') || icon(name).includes('<rect'), `the set has «${name}»`);
  assert.equal(drawn({ name: 'informe.md' }), icon('file-text'), 'Markdown: a document, not a tray');
  assert.equal(drawn({ name: 'ventas.csv' }), icon('file-sheet'));
  assert.equal(drawn({ name: 'captura', image: true }), icon('image'), 'a row known to be a picture');
  assert.equal(drawn({ name: 'src', folder: true }), icon('folder'));
  assert.equal(drawn({ name: 'Makefile' }), icon('file'));
  assert.ok(box.querySelector('svg')?.getAttribute('aria-hidden') === 'true', 'decorative: the name beside it says what it is');
  render(null, box);
});
