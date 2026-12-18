import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';

fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { installWay, installPrompt, listenForInstall, promptInstall, setThemeColor } = await import('../web/src/install.ts');
const { reloadOnSignIn, SESSION_KEY } = await import('../web/src/boot.ts');
const { InstallApp } = await import('../web/src/components/InstallApp.tsx');
const { APP_COLORS } = await import('../src/shared/app-colors.ts');

const UA = {
  chrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
};
const env = (ua: string, more: Partial<Parameters<typeof installWay>[0]> = {}) => ({ ua, standalone: false, canPrompt: false, touchPoints: 0, ...more });

test('each browser gets its own way to install Battuta, and an installed window says so', () => {
  assert.equal(installWay(env(UA.chrome)), 'chromium');
  assert.equal(installWay(env(UA.edge)), 'chromium');
  assert.equal(installWay(env(UA.safari)), 'safari');
  assert.equal(installWay(env(UA.firefox)), 'firefox');
  assert.equal(installWay(env(UA.iphone)), 'ios');
  // An iPad says it is a Mac; its touch screen gives it away.
  assert.equal(installWay(env(UA.safari, { touchPoints: 5 })), 'ios');
  assert.equal(installWay(env(UA.android)), 'android');
  assert.equal(installWay(env('SomethingElse/1.0')), 'other');
  // The browser's own button wins whenever it is offered; an open app window wins over everything.
  assert.equal(installWay(env(UA.chrome, { canPrompt: true })), 'prompt');
  assert.equal(installWay(env(UA.android, { canPrompt: true })), 'prompt');
  assert.equal(installWay(env(UA.chrome, { canPrompt: true, standalone: true })), 'installed');
  assert.equal(installWay(env(UA.iphone, { standalone: true })), 'installed');
});

test('Ajustes › Apariencia offers the browser\'s «Instalar» button when it has one, and it is used once', async () => {
  appState.value = stateOf({ lang: 'es' });
  listenForInstall(window);
  let prompted = 0;
  const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
  ev.prompt = async () => { prompted++; };
  ev.userChoice = Promise.resolve({ outcome: 'accepted' });
  window.dispatchEvent(ev);
  assert.ok(ev.defaultPrevented, 'the browser\'s mini bar is held back: the button is ours, in Ajustes');
  assert.equal(installPrompt.value, ev);

  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(InstallApp, {}), box); });
  const btn = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Instalar Battuta');
  assert.ok(btn, box.innerHTML);
  await act(async () => { btn.click(); await Promise.resolve(); });
  assert.equal(prompted, 1);
  assert.equal(installPrompt.value, null, 'a prompt can only be shown once');

  // Once installed, the line says so instead of offering it again.
  window.dispatchEvent(new Event('beforeinstallprompt'));
  window.dispatchEvent(new Event('appinstalled'));
  assert.equal(installPrompt.value, null);
  render(null, box);
  box.remove();
});

test('without the browser\'s button the line explains how, in the interface language', async () => {
  appState.value = stateOf({ lang: 'en' });
  installPrompt.value = null;
  Object.defineProperty(navigator, 'userAgent', { value: UA.safari, configurable: true });
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(InstallApp, {}), box); });
  assert.match(box.textContent ?? '', /Add to Dock/);
  // Safari's app keeps its own data: the first time it signs in with «Sign in on this computer».
  assert.match(box.textContent ?? '', /Sign in on this computer/);
  assert.doesNotMatch(box.textContent ?? '', /not been checked yet/);
  assert.equal(box.querySelector('button'), null);
  Object.defineProperty(navigator, 'userAgent', { value: UA.firefox, configurable: true });
  appState.value = stateOf({ lang: 'es' });
  await act(() => { render(h(InstallApp, {}), box); });
  assert.match(box.textContent ?? '', /Firefox/);
  render(null, box);
  box.remove();
});

test('changing the theme on the page changes the window bar colour too', () => {
  setThemeColor('dark');
  let metas = [...document.head.querySelectorAll('meta[name="theme-color"]')];
  assert.deepEqual(metas.map((m) => [m.getAttribute('content'), m.getAttribute('media')]), [[APP_COLORS.dark, null]]);
  setThemeColor('system');
  metas = [...document.head.querySelectorAll('meta[name="theme-color"]')];
  assert.deepEqual(metas.map((m) => [m.getAttribute('content'), m.getAttribute('media')]), [[APP_COLORS.light, '(prefers-color-scheme: light)'], [APP_COLORS.dark, '(prefers-color-scheme: dark)']]);
});

/** A stand-in for Chrome's offer: what prompt() does, and what the person answers. */
function offer(prompt: () => Promise<unknown>): Event & { prompt: () => Promise<unknown> } {
  const ev = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<unknown> };
  ev.prompt = prompt;
  return ev;
}

test('a failing prompt() leaves no error behind and spends the offer', async () => {
  listenForInstall(window);
  window.dispatchEvent(offer(() => Promise.reject(new DOMException('not allowed', 'NotAllowedError'))));
  assert.ok(installPrompt.value);
  await promptInstall();
  assert.equal(installPrompt.value, null);
});

test('when the person dismisses the dialog the button goes, and comes back if the browser offers again', async () => {
  appState.value = stateOf({ lang: 'es' });
  Object.defineProperty(navigator, 'userAgent', { value: UA.chrome, configurable: true });
  listenForInstall(window);
  let shown = 0;
  window.dispatchEvent(offer(async () => { shown++; return { outcome: 'dismissed' }; }));
  const box = document.createElement('div');
  document.body.append(box);
  const button = () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Instalar Battuta');
  await act(() => { render(h(InstallApp, {}), box); });
  await act(async () => { button()!.click(); await Promise.resolve(); });
  assert.equal(shown, 1);
  assert.equal(button(), undefined, 'a dismissed offer cannot be shown again');
  assert.match(box.textContent ?? '', /menú del navegador/, 'the menu way is still explained');
  await act(() => { window.dispatchEvent(offer(async () => ({ outcome: 'accepted' }))); });
  assert.ok(button(), 'a new offer from the browser brings the button back');
  render(null, box);
  box.remove();
});

test('a locked window reloads when another tab of the browser signs in; a window in use never does', () => {
  let locked = true;
  let reloads = 0;
  reloadOnSignIn(window, () => locked, () => { reloads++; });
  const store = (key: string, newValue: string | null) => window.dispatchEvent(new window.StorageEvent('storage', { key, newValue }));
  store(SESSION_KEY, 'sid.123.sig');
  assert.equal(reloads, 1, 'locked, and a session arrives: enter with it');
  store(SESSION_KEY, null);
  store('battuta.other', 'x');
  assert.equal(reloads, 1, 'a sign-out or another key changes nothing');
  locked = false;
  store(SESSION_KEY, 'sid.456.sig');
  assert.equal(reloads, 1, 'a window in use is never reloaded under the person');
});
