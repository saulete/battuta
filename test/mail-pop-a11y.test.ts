import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';

/**
 * axe on what an account an earlier version read by POP shows: its card in Ajustes › Correo with
 * «Pasar a IMAP», the dialog that proposes the server, and the notice in the Bandeja.
 */
const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

test('axe: the POP account’s card, the «Pasar a IMAP» dialog and the Bandeja notice have no violations', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({}, { mailOn: true });
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const added = await s.post('/api/mail/accounts', { account: { name: 'Antigua', address: 'ana@example.org', user: 'ana', provider: 'custom', imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, smtp: { host: '127.0.0.1', port: 1, tls: 'plain' } }, password: 'secreto' });
    assert.equal(added.status, 200);
    // The same account as an earlier version saved it.
    await s.app.mail.stop();
    const file = join(s.home, 'mail.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    delete saved.accounts[0].imap;
    saved.accounts[0].pop = { host: '127.0.0.1', port: 1, tls: 'plain' };
    await writeFile(file, JSON.stringify(saved));
    await s.app.mail.start();

    await signIn(page, s);
    await goTo(page, '#/settings/mail');
    await page.waitFor(`[...document.querySelectorAll('[data-mail-account] button')].some((b) => b.textContent === 'Pasar a IMAP')`, 'the card with «Pasar a IMAP»');
    const axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    await page.eval(axe);
    // A colour still fading (a transition, or a notice coming in) is read halfway: axe measures once
    // nothing finite is running, as the axe harness does (a11y-axe-support's quiet).
    const settledColours = `document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming?.().iterations === Infinity)`;
    const runAxe = async (context = 'document') => (await page.waitFor(settledColours, 'the colours to finish changing'), page.eval<{ id: string; nodes: { target: string[]; why: string }[] }[]>(`axe.run(${context}, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
      resultTypes: ['violations'],
    }).then((r) => r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => ({ target: n.target, why: (n.any[0]?.message || n.all[0]?.message || n.none[0]?.message || '').slice(0, 200) })) })))`));
    const card = await runAxe(`document.querySelector('[data-mail-account]')`);
    assert.deepEqual(card, [], JSON.stringify(card, null, 2));

    await page.eval(`[...document.querySelectorAll('[data-mail-account] button')].find((b) => b.textContent === 'Pasar a IMAP').click()`);
    await page.waitFor(`!!document.querySelector('.ds-dialog input.mono') && document.querySelector('.ds-dialog input.mono').value === '127.0.0.1'`, 'the dialog with the proposed server');
    const dialog = await runAxe(`document.querySelector('.ds-dialog')`);
    assert.deepEqual(dialog, [], JSON.stringify(dialog, null, 2));
    await page.eval(`[...document.querySelectorAll('.ds-dialog button')].find((b) => b.textContent === 'Cancelar').click()`);
    await page.waitFor(`!document.querySelector('.ds-dialog')`, 'the dialog closed');

    await goTo(page, '#/mail');
    await page.waitFor(`!!document.querySelector('[data-mail-reason="pop"]')`, 'the Bandeja notice');
    await page.eval(axe);
    const notice = await runAxe(`document.querySelector('[data-mail-reason="pop"]')`);
    assert.deepEqual(notice, [], JSON.stringify(notice, null, 2));
  } finally {
    await b.close();
    await s.close();
  }
});
