import assert from 'node:assert/strict';
import test from 'node:test';
import { outgoingBody, sanitizeOutgoingHtml, sanitizeSignatureHtml } from '../src/core/mail/outgoing-html/index.ts';
import { htmlToPlainText } from '../src/core/mail/outgoing-html/text.ts';

/**
 * What Battuta sends as HTML: the closed list of tags, a link only with an http(s) or mailto scheme,
 * a paste from Word or a web page reduced to it, and the plain text made from it.
 */

test('outgoing html: only the closed list survives, and the text of what goes is kept', () => {
  const html = '<div class="MsoNormal"><b>Hola</b> <span style="color:red">mundo</span></div>'
    + '<h1>Un título</h1><table><tr><td>una celda</td></tr></table>';
  assert.equal(sanitizeOutgoingHtml(html), '<p><strong>Hola</strong> mundo</p><p>Un título</p><p>una celda</p>');
});

test('outgoing html: a javascript or data link loses its href and keeps its text', () => {
  assert.equal(sanitizeOutgoingHtml('<a href=" JaVa&#x09;script:alert(1)">uno</a>'), 'uno');
  assert.equal(sanitizeOutgoingHtml('<a href=javascript:alert(1)>dos</a>'), 'dos');
  assert.equal(sanitizeOutgoingHtml('<a href="data:text/html,<b>x</b>">tres</a>'), 'tres');
  assert.equal(sanitizeOutgoingHtml('<a href="mailto:ana@example.com">cuatro</a>'), '<a href="mailto:ana@example.com">cuatro</a>');
  assert.equal(sanitizeOutgoingHtml('<a href="HTTPS://example.com/a">cinco</a>'), '<a href="HTTPS://example.com/a">cinco</a>');
});

test('outgoing html: images with handlers and svg are removed whole', () => {
  assert.equal(sanitizeOutgoingHtml('<p>antes<img src="x" onerror="alert(1)">después</p>'), '<p>antesdespués</p>');
  assert.equal(sanitizeOutgoingHtml('<p>antes</p><svg onload="alert(1)"><circle r="1"/></svg><p>después</p>'), '<p>antes</p><p>después</p>');
  assert.equal(sanitizeOutgoingHtml('<script>alert(1)</script><p>ok</p>'), '<p>ok</p>');
});

test('outgoing html: a link with spaces or controls never becomes a scheme', () => {
  assert.equal(sanitizeOutgoingHtml('<a href="java\tscript:alert(1)">x</a>'), 'x');
  // The ones at its ends go; one left inside is not a link: its text stays and its href does not.
  assert.equal(sanitizeOutgoingHtml('<a href="  http://example.com/a&#x9;">x</a>'), '<a href="http://example.com/a">x</a>');
  assert.equal(sanitizeOutgoingHtml('<a href="http://example.com/a b">x</a>'), 'x');
});

test('outgoing html: a signature is cleaned the same way and keeps its cap', () => {
  assert.equal(sanitizeSignatureHtml('<p>Ana <b>Rueda</b></p><script>x</script>'), '<p>Ana <strong>Rueda</strong></p>');
});

test('plain text: lists with a dash, a quote with > and a link once when its text is the url', () => {
  assert.equal(htmlToPlainText('<ul><li>uno</li><li>dos</li></ul>'), '- uno\n- dos');
  assert.equal(htmlToPlainText('<blockquote><p>lo dijo</p><p>ayer</p></blockquote>'), '> lo dijo\n>\n> ayer');
  assert.equal(htmlToPlainText('<p>Mira <a href="https://example.com/a">la página</a>.</p>'), 'Mira la página (https://example.com/a).');
  assert.equal(htmlToPlainText('<p><a href="https://example.com/a">https://example.com/a</a></p>'), 'https://example.com/a');
});

test('outgoing body: html decides the text, and a text-only body stays as it was', () => {
  const rich = outgoingBody({ html: '<p>Hola</p><p>Adiós</p>', text: 'lo que diga el campo' });
  assert.deepEqual(rich, { html: '<p>Hola</p><p>Adiós</p>', text: 'Hola\n\nAdiós' });
  assert.deepEqual(outgoingBody({ html: '', text: 'solo texto' }), { html: '', text: 'solo texto' });
  assert.deepEqual(outgoingBody({ html: '<script>x</script>', text: 'solo texto' }), { html: '', text: 'solo texto' });
});
