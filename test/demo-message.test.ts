import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoMessage } from '../web/src/demo-message.ts';
import { recipeBlock } from '../src/shared/recipes.ts';
import { makeT } from '../src/shared/i18n/t.ts';

/**
 * The demo's minutes, as «Empezar» starts them, shown in plain words in the chat; every other message
 * as it is.
 */
test('the minutes as «Empezar» sends them now, with the line on where the notes are, read the same', () => {
  const where = makeT('es')('recipes.text.where');
  assert.equal(demoMessage(`/battuta:kit-meeting-minutes Adjuntos:\n- notas-reunion.docx\n${where}`), 'Haz el acta de la reunión a partir de notas-reunion.docx.');
  assert.equal(demoMessage(`/battuta:kit-meeting-minutes Attachments:\n- meeting-notes.docx\n${makeT('en')('recipes.text.where')}`), 'Write up the minutes of the meeting from meeting-notes.docx.');
});

test('the minutes as «Empezar» sends them now, with the line on the language too, read the same in either language', () => {
  for (const [lang, file, words] of [['es', 'notas-reunion.docx', 'Haz el acta de la reunión a partir de notas-reunion.docx.'], ['en', 'meeting-notes.docx', 'Write up the minutes of the meeting from meeting-notes.docx.']] as const) {
    const tr = makeT(lang);
    const head = `/battuta:kit-meeting-minutes ${tr('recipes.text.attachments')}:\n- ${file}\n${tr('recipes.text.where')}`;
    assert.equal(demoMessage(`${head}\n\n${tr('recipes.text.language')}`), words, lang);
    const sent = `${head}\n\n${tr('recipes.text.language')}\n\n${recipeBlock({ name: 'kit-meeting-minutes', title: 'Acta', body: 'Escribe el acta.' })}`;
    assert.equal(demoMessage(sent), words, `${lang}, with the recipe pasted after it`);
  }
  // The language line of the other language is not the demo's message.
  assert.equal(demoMessage(`/battuta:kit-meeting-minutes Adjuntos:\n- notas-reunion.docx\n${makeT('es')('recipes.text.where')}\n\n${makeT('en')('recipes.text.language')}`), null);
});

test('the minutes «Empezar» asked for before that line, read as a person would write them, in either language', () => {
  assert.equal(demoMessage('/battuta:kit-meeting-minutes Adjuntos:\n- notas-reunion.docx'), 'Haz el acta de la reunión a partir de notas-reunion.docx.');
  assert.equal(demoMessage('/battuta:kit-meeting-minutes Attachments:\n- meeting-notes.docx'), 'Write up the minutes of the meeting from meeting-notes.docx.');
});

test('with the recipe pasted after it (an assistant with no commands of its own), the same words', () => {
  const sent = `/battuta:kit-meeting-minutes Adjuntos:\n- notas-reunion.docx\n\n${recipeBlock({ name: 'kit-meeting-minutes', title: 'Acta de una reunión', body: 'Escribe el acta.' })}`;
  assert.equal(demoMessage(sent), 'Haz el acta de la reunión a partir de notas-reunion.docx.');
});

test('anything else is shown as it is: another file, more fields, another recipe, a person\'s words', () => {
  assert.equal(demoMessage('/battuta:kit-meeting-minutes Adjuntos:\n- otra.docx'), null);
  assert.equal(demoMessage('/battuta:kit-meeting-minutes Reunión: lunes\n\nAdjuntos:\n- notas-reunion.docx'), null);
  assert.equal(demoMessage('/battuta:kit-quote Adjuntos:\n- notas-reunion.docx'), null);
  assert.equal(demoMessage('Haz el acta, por favor'), null);
});
