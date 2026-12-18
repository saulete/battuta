import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * A session's box on a phone: the text, «Enviar» and a «+»; the rest behind it, each with its name.
 * With the keyboard open (a shorter window) the box and the chat's last message stay above it; on a
 * computer the bar is the one it always had.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const ANSWER = Array.from(
  { length: 24 },
  (_, i) => `Mensaje ${i}: ${'revisa el detalle de la etiqueta y dime qué falta antes de seguir con la pieza siguiente; '.repeat(3)}`,
).join('\n\n');
const turns = { hola: [{ text: ANSWER }] } as never;

test('the phone box keeps the text, Enviar and +, its sheet names the rest, and the keyboard leaves the last message above it', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp(turns);
  let phone: Awaited<ReturnType<typeof openBrowser>> | null = null;
  let desktop: Awaited<ReturnType<typeof openBrowser>> | null = null;
  try {
    phone = await openBrowser(chrome!, s.dir, 390, 844);
    const page: Page = phone.page;
    await signIn(page, s);
    const proj = await s.project();
    const sid = await s.session(proj, 'hola');
    await goTo(page, `#/session/${sid}`);
    await page.touch();
    await page.waitFor(
      `innerWidth === 390 && matchMedia('(pointer: coarse)').matches && !!document.querySelector('.bt-session-composer-area button[aria-label="Más acciones"]') && !document.querySelector('.bt-session-composer-area .bt-composer-bar .bt-model-btn')`,
      'the phone box',
    );
    await page.waitFor(
      `document.querySelector('.bt-session-chat-body .chat')?.innerText.includes('Mensaje 23')`,
      "the turn's answer in the chat",
    );
    await page.waitFor(`(() => {
      const chat = document.querySelector('.bt-session-chat-body .chat');
      return chat.scrollHeight - chat.clientHeight - chat.scrollTop < 40;
    })()`, 'the chat at its bottom, before the keyboard');

    // Going up while the content grows (a streaming answer) leaves the person where they scrolled.
    const scrolledUp = await page.eval<number>(`(async () => {
      const chat = document.querySelector('.bt-session-chat-body .chat');
      const col = chat.querySelector('.chat-col');
      chat.scrollTop = 400;
      const extra = document.createElement('div');
      extra.style.height = '300px';
      col.append(extra);
      chat.dispatchEvent(new Event('scroll'));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const top = chat.scrollTop;
      extra.remove();
      chat.scrollTop = chat.scrollHeight;
      chat.dispatchEvent(new Event('scroll'));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return top;
    })()`);
    assert.ok(scrolledUp >= 390 && scrolledUp <= 410, `the manual scroll is kept while the chat grows: ${scrolledUp}`);

    // A scroll event that arrives after a layout change moved the chat's height away from the
    // bottom (a banner, the keyboard) is not the person scrolling up: the chat still follows.
    await page.eval(`(() => {
      const shell = document.querySelector('.bt-app-shell');
      const chat = document.querySelector('.bt-session-chat-body .chat');
      shell.style.height = '700px';
      chat.dispatchEvent(new Event('scroll'));
      return true;
    })()`);
    await page.waitFor(`(() => {
      const chat = document.querySelector('.bt-session-chat-body .chat');
      return document.querySelector('.bt-app-shell').style.height === '700px' && chat.scrollHeight - chat.clientHeight - chat.scrollTop < 40;
    })()`, 'the chat at its bottom after a stale scroll event');
    await page.eval(`document.querySelector('.bt-app-shell').style.height = ''; true`);
    await page.waitFor(`(() => {
      const chat = document.querySelector('.bt-session-chat-body .chat');
      return chat.scrollHeight - chat.clientHeight - chat.scrollTop < 40;
    })()`, 'the chat at its bottom after the layout comes back');

    const bar = await page.eval<{ left: string[]; right: string[]; foot: string | null; model: boolean }>(`(() => {
      const left = [...document.querySelectorAll('.bt-session-composer-area .bt-composer-left button')].map((b) => b.getAttribute('aria-label') || b.innerText.trim());
      const right = [...document.querySelectorAll('.bt-session-composer-area .bt-composer-right button')].map((b) => b.getAttribute('aria-label') || b.innerText.trim());
      return { left, right, foot: document.querySelector('.bt-session-composer-area .bt-composer-foot')?.innerText ?? null,
        model: !!document.querySelector('.bt-session-composer-area .bt-composer-bar .bt-model-btn') };
    })()`);
    assert.deepEqual(bar.left, ['Más acciones'], 'the «+» is the whole left side');
    assert.deepEqual(bar.right, ['Enviar'], '«Enviar» is the whole right side');
    assert.equal(bar.foot, null, 'no line of keys under the box');
    assert.equal(bar.model, false, 'the model is not in the bar');
    const plusSize = await page.eval<{ width: number; height: number }>(`(() => {
      const r = document.querySelector('.bt-session-composer-area button[aria-label="Más acciones"]').getBoundingClientRect();
      return { width: r.width, height: r.height };
    })()`);
    assert.ok(plusSize.width >= 43.5 && plusSize.height >= 43.5, `the «+» is a finger's target: ${JSON.stringify(plusSize)}`);

    // «Programar un mensaje…» from the session's ··· opens the «+» sheet with «Cuándo» already out.
    await page.eval(`document.querySelector('.bt-session-head .bt-session-more-btn').click()`);
    await page.waitFor(`!!document.querySelector('.bt-session-head .bt-session-menu')`, 'the session menu');
    await page.click('Programar un mensaje…');
    await page.waitFor(`!!document.querySelector('.bt-more-menu') && !!document.querySelector('.bt-later-menu')`, 'the sheet with its clock');
    await page.eval(`document.querySelector('.bt-more-menu button[aria-label="Cerrar"]').click()`);
    await page.waitFor(`!document.querySelector('.bt-more-menu')`, 'the sheet closed again');

    await page.eval(`document.querySelector('.bt-session-composer-area button[aria-label="Más acciones"]').click()`);
    await page.waitFor(`!!document.querySelector('.bt-more-menu')`, 'the «+» sheet');
    const sheet = await page.eval<string>(`document.querySelector('.bt-more-menu').innerText`);
    const plain = sheet.toLocaleLowerCase('es');
    for (const name of ['Adjuntar', 'Mencionar un fichero', 'Comandos', 'Modelo', 'Permisos', 'Contexto', 'Más tarde']) {
      assert.ok(plain.includes(name.toLocaleLowerCase('es')), `«${name}» in the sheet: ${JSON.stringify(sheet)}`);
    }
    await page.eval(`document.querySelector('.bt-more-menu button[aria-label="Cerrar"]').click()`);
    await page.waitFor(`!document.querySelector('.bt-more-menu')`, 'the sheet closed');

    // The on-screen keyboard changes the visual viewport, not the window: only its height shrinks.
    const inner = await page.eval<number>(`(() => {
      const vv = window.visualViewport;
      if (!vv) throw new Error('no visualViewport');
      Object.defineProperty(vv, 'height', { configurable: true, value: 520 });
      vv.dispatchEvent(new Event('resize'));
      return innerHeight;
    })()`);
    assert.equal(inner, 844, 'the window keeps its height');
    await page.waitFor(`document.querySelector('.bt-app-shell').style.height === '520px'`, 'the shell follows the keyboard');
    await page.waitFor(`(() => {
      const chat = document.querySelector('.bt-session-chat-body .chat');
      return chat.scrollHeight - chat.clientHeight - chat.scrollTop < 40;
    })()`, 'the chat at its bottom');
    const fit = await page.eval<{ composer: number; chat: number; last: number; inner: number }>(`(() => {
      const composer = document.querySelector('.bt-session-composer-area .bt-composer-wrap').getBoundingClientRect();
      const chat = document.querySelector('.bt-session-chat-body .chat');
      const msgs = [...chat.querySelectorAll('.msg')];
      const last = msgs[msgs.length - 1]?.getBoundingClientRect();
      return { composer: composer.bottom, chat: chat.getBoundingClientRect().bottom, last: last?.bottom ?? 0, inner: innerHeight };
    })()`);
    assert.equal(fit.inner, 844, 'only the visual viewport shrank');
    assert.ok(fit.composer <= 520 + 0.5, `the box is above the keyboard: ${JSON.stringify(fit)}`);
    assert.ok(fit.last <= fit.chat + 1, `the last message is not under the box: ${JSON.stringify(fit)}`);

    // The keyboard closes: the shell takes its own height back.
    await page.eval(`(() => {
      const vv = window.visualViewport;
      delete vv.height;
      vv.dispatchEvent(new Event('resize'));
    })()`);
    await page.waitFor(`document.querySelector('.bt-app-shell').style.height === ''`, 'the shell back to its own height');

    await phone.close();
    phone = null;
    desktop = await openBrowser(chrome!, s.dir, 1280, 860);
    await signIn(desktop.page, s);
    await goTo(desktop.page, `#/session/${sid}`);
    await desktop.page.waitFor(
      `!!document.querySelector('.bt-session-composer-area .bt-model-btn') && !!document.querySelector('.bt-session-composer-area .bt-ctx-meter')`,
      'the desktop box with its context',
    );
    const desk = await desktop.page.eval<{ plus: boolean; model: boolean; perm: boolean; clock: boolean; ctx: boolean; foot: string | null }>(`(() => {
      const area = document.querySelector('.bt-session-composer-area');
      return { plus: !!area.querySelector('button[aria-label="Más acciones"]'), model: !!area.querySelector('.bt-model-btn'),
        perm: !!area.querySelector('.bt-perm-btn'), clock: !!area.querySelector('.bt-when-btn'), ctx: !!area.querySelector('.bt-ctx-meter'),
        foot: area.querySelector('.bt-composer-foot')?.innerText ?? null };
    })()`);
    assert.deepEqual(desk, {
      plus: false,
      model: true,
      perm: true,
      clock: true,
      ctx: true,
      foot: 'Enter envía · Mayús+Enter, línea nueva',
    }, 'the computer keeps its bar and its line of keys');
  } finally {
    await phone?.close();
    await desktop?.close();
    await s.close();
  }
});
