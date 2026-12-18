import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dialogCommand, dialogTexts, readDialog, showConfirmDialog, type DialogTexts } from '../src/system/confirm-dialog.ts';
import { makeT } from '../src/shared/i18n/t.ts';

/**
 * «Entrar en este equipo» (spec 4): the system's own question, on this machine's screen. Only
 * fixed text and four digits reach it, never anything from the request; the programs are named by
 * their full path; the text goes as an argument or in the environment, never inside the script; the
 * default button is «No»; and only an explicit «Permitir» counts: anything else is no.
 */
const TEXTS: DialogTexts = { title: 'Battuta', message: '¿Dejar entrar en Battuta al navegador que muestra 4821?', allow: 'Permitir', deny: 'No permitir' };
const all = () => true;
const none = () => false;

test('the texts: fixed words and the four digits, in the language asked; anything but four digits is refused', () => {
  for (const lang of ['es', 'en'] as const) {
    const tx = dialogTexts(makeT(lang), '4821', 'darwin')!;
    assert.match(tx.message, /4821/);
    assert.equal(tx.allow, makeT(lang)('localSignIn.dialog.allow'));
    assert.ok(!/[<>&]/.test(Object.values(tx).join('')), 'no markup in any language');
  }
  assert.match(dialogTexts(makeT('es'), '4821', 'win32')!.message, /«Sí»/, 'Windows names its own Yes button');
  for (const bad of ['482', '48211', 'abcd', '48 1', '4821\n', '<b>1', '', '٤٨٢١']) assert.equal(dialogTexts(makeT('es'), bad, 'darwin'), null, bad);
});

test('macOS: osascript by its full path, the text as arguments of `on run argv`, «No permitir» the default', () => {
  const c = dialogCommand(TEXTS, { platform: 'darwin', env: {}, exists: all })!;
  assert.equal(c.program, '/usr/bin/osascript');
  const script = c.args[c.args.indexOf('-e') + 1]!;
  assert.match(script, /^on run argv/);
  assert.ok(!script.includes('4821') && !script.includes('Permitir'), 'nothing of the text inside the script');
  assert.match(script, /default button 1/);
  assert.match(script, /cancel button 1/);
  assert.match(script, /giving up after 45/);
  assert.deepEqual(c.args.slice(c.args.indexOf('--') + 1), [TEXTS.message, TEXTS.allow, TEXTS.deny, TEXTS.title]);
  assert.equal(dialogCommand(TEXTS, { platform: 'darwin', env: {}, exists: none }), null);
});

test('Windows: the system folder\'s PowerShell, the text in the environment, «No» the default', () => {
  const c = dialogCommand(TEXTS, { platform: 'win32', env: { SystemRoot: 'C:\\Windows', BATTUTA_SECRET_GITHUB: 'sk-x' }, exists: all })!;
  assert.equal(c.program, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  const script = c.args.at(-1)!;
  assert.ok(!script.includes('4821') && !script.includes('Permitir'), 'nothing of the text inside the command');
  assert.match(script, /Button2/, 'the second button, «No», is the default');
  assert.equal(c.env?.BATTUTA_DIALOG_MESSAGE, TEXTS.message);
  assert.equal(c.env?.BATTUTA_DIALOG_TITLE, TEXTS.title);
  assert.equal(c.env?.BATTUTA_SECRET_GITHUB, undefined, 'without Battuta\'s keys');
  for (const platform of ['darwin', 'linux'] as const) {
    const o = dialogCommand(TEXTS, { platform, env: { DISPLAY: ':0', BATTUTA_SECRET_GITHUB: 'sk-x' }, exists: all })!;
    assert.equal(o.env?.BATTUTA_SECRET_GITHUB, undefined, `${platform}: without Battuta's keys`);
    assert.equal(o.env?.DISPLAY, ':0');
  }
  assert.equal(dialogCommand(TEXTS, { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: none }), null);
  assert.equal(dialogCommand(TEXTS, { platform: 'win32', env: {}, exists: all }), null, 'no system folder: no guessed drive');
});

test('Linux: zenity without markup, else kdialog, by their full path; none, or no display: no dialog', () => {
  const zen = dialogCommand(TEXTS, { platform: 'linux', env: { DISPLAY: ':0' }, exists: (p) => p === '/usr/bin/zenity' })!;
  assert.equal(zen.program, '/usr/bin/zenity');
  assert.ok(zen.args.includes('--no-markup'));
  assert.ok(zen.args.includes('--default-cancel'), '«No permitir» the default');
  assert.deepEqual(zen.args.slice(zen.args.indexOf('--text') , zen.args.indexOf('--text') + 2), ['--text', TEXTS.message]);
  const kde = dialogCommand(TEXTS, { platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' }, exists: (p) => p === '/usr/bin/kdialog' })!;
  assert.equal(kde.program, '/usr/bin/kdialog');
  assert.ok(kde.args.includes('--warningyesno'), 'its «No» is the default');
  assert.equal(dialogCommand(TEXTS, { platform: 'linux', env: {}, exists: all }), null, 'no graphical desktop');
  assert.equal(dialogCommand(TEXTS, { platform: 'linux', env: { DISPLAY: ':0' }, exists: none }), null);
  assert.equal(dialogCommand(TEXTS, { platform: 'freebsd', env: { DISPLAY: ':0' }, exists: all }), null);
});

test('only an explicit «Permitir» is yes: an error, a close, the time out or anything not understood is no', () => {
  const r = (over: Partial<Parameters<typeof readDialog>[1]>) => ({ code: 0, stdout: '', stderr: '', timedOut: false, aborted: false, ...over });
  for (const kind of ['osascript', 'powershell'] as const) {
    assert.equal(readDialog(kind, r({ stdout: 'allow\n' })), 'allow');
    assert.equal(readDialog(kind, r({ stdout: 'deny\n' })), 'deny');
    assert.equal(readDialog(kind, r({ stdout: 'allow, maybe' })), 'deny');
    assert.equal(readDialog(kind, r({ stdout: '' })), 'deny');
    assert.equal(readDialog(kind, r({ code: 0, stdout: 'allow', timedOut: true })), 'timeout');
    assert.equal(readDialog(kind, r({ code: 0, stdout: 'allow', aborted: true })), 'deny');
  }
  assert.equal(readDialog('osascript', r({ stdout: 'timeout\n' })), 'timeout');
  assert.equal(readDialog('osascript', r({ code: 1, stderr: 'execution error: User canceled. (-128)' })), 'deny');
  assert.equal(readDialog('osascript', r({ code: 1, stderr: 'execution error: No user interaction allowed. (-1713)' })), 'unavailable');
  assert.equal(readDialog('powershell', r({ code: 1, stderr: 'Showing a modal dialog box when the application is not running in UserInteractive mode' })), 'unavailable');
  assert.equal(readDialog('zenity', r({ code: 0 })), 'allow');
  assert.equal(readDialog('zenity', r({ code: 1 })), 'deny');
  assert.equal(readDialog('zenity', r({ code: 1, stderr: 'Gtk-WARNING **: cannot open display: :0' })), 'unavailable', 'no display is not a no');
  assert.equal(readDialog('kdialog', r({ code: 1, stderr: 'qt.qpa.xcb: could not connect to display :0' })), 'unavailable');
  assert.equal(readDialog('zenity', r({ code: 1, stderr: 'Gtk-Message: GtkDialog mapped without a transient parent' })), 'deny', 'a warning on a real no stays a no');
  assert.equal(readDialog('zenity', r({ code: 5 })), 'timeout');
  assert.equal(readDialog('zenity', r({ code: 255 })), 'unavailable');
  assert.equal(readDialog('zenity', r({ code: null })), 'unavailable');
  assert.equal(readDialog('kdialog', r({ code: 0 })), 'allow');
  assert.equal(readDialog('kdialog', r({ code: 1 })), 'deny');
  assert.equal(readDialog('kdialog', r({ code: 2 })), 'unavailable');
});

test('showing it: what the program answers, killed at the time limit or when the page goes away', async () => {
  const runs: string[] = [];
  const allow = await showConfirmDialog(TEXTS, { platform: 'linux', env: { DISPLAY: ':0' }, exists: (p) => p === '/usr/bin/zenity', run: async (c) => { runs.push(c.program); return { code: 0, stdout: '', stderr: '', timedOut: false, aborted: false }; } });
  assert.equal(allow, 'allow');
  assert.deepEqual(runs, ['/usr/bin/zenity']);
  assert.equal(await showConfirmDialog(TEXTS, { platform: 'linux', env: {}, exists: all, run: async () => { throw new Error('never run'); } }), 'unavailable', 'no dialog here');
  assert.equal(await showConfirmDialog(TEXTS, { platform: 'darwin', env: {}, exists: all, run: async () => { throw new Error('spawn failed'); } }), 'unavailable');
  const ac = new AbortController();
  const p = showConfirmDialog(TEXTS, { platform: 'darwin', env: {}, exists: all, signal: ac.signal, run: (_c, o) => new Promise((done) => o.signal.addEventListener('abort', () => done({ code: null, stdout: '', stderr: '', timedOut: false, aborted: true }))) });
  ac.abort();
  assert.equal(await p, 'deny');
});
