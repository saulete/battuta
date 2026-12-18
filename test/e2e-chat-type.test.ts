import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';

/**
 * The chat's type, as the design decided it: the answer, the person's bubble and a message between
 * sessions at 14,5; the code and each turn's data (model, cost, «Copiar») at 12. And the box's text
 * at 16 with a finger, so iOS does not zoom the page in to write.
 */
const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const ANSWER = '# Título uno\n\n## Título dos\n\n### Título tres\n\nAquí va el código:\n\n```ts\nconst x = 1;\n```\n\nListo.';
const turns = { tipo: [{ text: ANSWER }] } as never;

test('the chat reads at 14.5, and its code and each turn’s data at 12', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp(turns);
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    const sid = await s.session(proj, 'tipo');
    await signIn(page, s);
    await goTo(page, `#/session/${sid}`);
    await page.waitFor(`!!document.querySelector('.msg.assistant .text.ds-prose') && !!document.querySelector('.doc h1') && !!document.querySelector('.doc h2') && !!document.querySelector('.doc h3') && !!document.querySelector('.doc pre code') && !!document.querySelector('.msg-foot .tiny') && !!document.querySelector('.msg-foot .ds-btn')`, 'the answer with its headings, code and foot');
    const sizes = await page.eval<{ text: string; h1: string; h2: string; h3: string; weight: string; code: string; foot: string; copy: string }>(`(() => {
      const px = (el) => el ? getComputedStyle(el).fontSize : 'missing';
      const h = (sel) => document.querySelector(sel);
      return {
        text: px(h('.msg.assistant .text')),
        h1: px(h('.doc h1')),
        h2: px(h('.doc h2')),
        h3: px(h('.doc h3')),
        weight: h('.doc h1') ? getComputedStyle(h('.doc h1')).fontWeight : 'missing',
        code: px(h('.doc pre code')),
        foot: px(h('.msg-foot .tiny')),
        copy: px(h('.msg-foot .ds-btn')),
      };
    })()`);
    assert.deepEqual(sizes, { text: '14.5px', h1: '16px', h2: '15px', h3: '14.5px', weight: '600', code: '12px', foot: '12px', copy: '12px' });
  } finally {
    await b.close();
    await s.close();
  }
});

test('with a finger, the box writes at 16 so iOS does not zoom', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 390, 844);
  const page = b.page;
  try {
    const proj = await s.project();
    const sid = await s.session(proj, 'hola');
    await signIn(page, s);
    await goTo(page, `#/session/${sid}`);
    await page.touch();
    await page.waitFor(`!!document.querySelector('.bt-composer-textarea')`, 'the chat box');
    assert.equal(await page.eval<string>(`getComputedStyle(document.querySelector('.bt-composer-textarea')).fontSize`), '16px', 'the chat box');
    await goTo(page, '#/new');
    await page.touch();
    await page.waitFor(`!!document.querySelector('.bt-launch-card .bt-composer-textarea')`, 'the launch box');
    assert.equal(await page.eval<string>(`getComputedStyle(document.querySelector('.bt-launch-card .bt-composer-textarea')).fontSize`), '16px', 'the launch box');
  } finally {
    await b.close();
    await s.close();
  }
});
