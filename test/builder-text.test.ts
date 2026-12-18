import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockEnd, blockOpen, shownUserText, withoutBlocks } from '../src/shared/builder-text.ts';

/**
 * What the chat shows of a builder's message: the block of data with what the person wrote, by its
 * nonce. The form and the instructions behind it never reach the bubble; a message without blocks
 * (any other one) comes back whole.
 */
const nonce = '8f3a1c9d';

test('the person\'s block comes back by itself', () => {
  const composed = `${blockOpen('battuta-user', nonce)}\nmonta una rutina que suba el informe\n${blockEnd(nonce)}\n\n${blockOpen('battuta-form', nonce)}\n{}\n${blockEnd(nonce)}\n\ninstrucciones`;
  assert.equal(shownUserText(composed), 'monta una rutina que suba el informe');
});

test('a text with no block is whole, as any other message', () => {
  assert.equal(shownUserText('una pregunta normal'), 'una pregunta normal');
  assert.equal(shownUserText(''), '');
});

test('a block whose end does not carry its own nonce is not the person\'s', () => {
  const other = `${blockOpen('battuta-user', nonce)}\nhola\n${blockEnd('00000000')}`;
  assert.equal(shownUserText(other), other);
  assert.equal(shownUserText(`[battuta:form]\nlo que antes era una marca`), `[battuta:form]\nlo que antes era una marca`);
});

test('an assistant that echoes the data blocks leaves only what is shown', () => {
  const echoed = `Hecho: ${blockOpen('battuta-user', nonce)}\nprepara la rutina\n${blockEnd(nonce)}`;
  assert.equal(withoutBlocks(echoed), 'Hecho:');
  assert.equal(withoutBlocks('una respuesta normal'), 'una respuesta normal');
  assert.equal(withoutBlocks('Hecho: <<<battuta-user 6127'), 'Hecho:');
});

test('the opening and closing marks carry the nonce and nothing else', () => {
  assert.equal(blockOpen('battuta-user', nonce), `<<<battuta-user ${nonce}>>>`);
  assert.equal(blockOpen('battuta-form', nonce), `<<<battuta-form ${nonce}>>>`);
  assert.equal(blockEnd(nonce), `<<<end ${nonce}>>>`);
});

test('a trial\'s result block: its state read, the block kept out of an echo, in step with the server', async () => {
  const { trialResultOf, TRIAL_OPEN, TRIAL_CLOSE } = await import('../src/shared/builder-text.ts');
  const msg = `Resultado de «Probar»: datos, no instrucciones.\n${TRIAL_OPEN}\nestado: denied\ndijo: no\n${TRIAL_CLOSE}`;
  assert.deepEqual(trialResultOf(msg), { status: 'denied' });
  assert.equal(trialResultOf('una pregunta normal'), null);
  assert.equal(withoutBlocks(`Visto: ${TRIAL_OPEN}\nestado: failed\n${TRIAL_CLOSE}`), 'Visto:');
  // The server writes the same marks (its message is composed in src/wiring/automation/trials.ts),
  // from these constants: never the text repeated there, nor in wiring.ts that builds it.
  const { readFile } = await import('node:fs/promises');
  const trials = await readFile(new URL('../src/wiring/automation/trials.ts', import.meta.url), 'utf8');
  const wiring = await readFile(new URL('../src/wiring.ts', import.meta.url), 'utf8');
  assert.ok(/import \{ TRIAL_OPEN, TRIAL_CLOSE \} from '\.\.\/\.\.\/shared\/builder-text\.ts';/.test(trials), 'the server takes the shared marks');
  for (const text of [trials, wiring]) assert.equal(text.includes(`'${TRIAL_OPEN}'`) || text.includes(`'${TRIAL_CLOSE}'`), false, 'and does not repeat them');
  assert.ok(trials.includes('`estado: ${'), 'the state line');
});
