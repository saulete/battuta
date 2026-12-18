import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notificationCommand, notifyNative, type NativeCommand } from '../src/system/notify.ts';

/** A notification is a program, its arguments and (on Windows) its text — never a shell (spec 6). */
test('the system notification is a program and its arguments', () => {
  const mac = notificationCommand('Título', 'Cuerpo', 'darwin');
  assert.equal(mac.program, 'osascript');
  assert.deepEqual(mac.args.slice(-3), ['--', 'Título', 'Cuerpo']);

  const win = notificationCommand('Título', 'Cuerpo', 'win32');
  assert.equal(win.program, 'powershell.exe');
  assert.equal(win.env?.BATTUTA_NOTIFY_TITLE, 'Título');
  assert.equal(win.env?.BATTUTA_NOTIFY_BODY, 'Cuerpo');

  const linux = notificationCommand('Título', 'Cuerpo', 'linux');
  assert.equal(linux.program, 'notify-send');
  assert.deepEqual(linux.args, ['--app-name=Battuta', '--', 'Título', 'Cuerpo']);

  // Battuta's own keys never reach the program that shows the notice (spec 2).
  process.env.BATTUTA_SECRET_TEST = 's3cret';
  try {
    assert.equal(notificationCommand('Título', 'Cuerpo', 'win32').env?.BATTUTA_SECRET_TEST, undefined);
  } finally {
    delete process.env.BATTUTA_SECRET_TEST;
  }
});

/** The tenancy's launcher starts it, not a child process of its own. */
test('notifyNative hands the command to the given launcher, and a failing one is not thrown', async () => {
  const got: NativeCommand[] = [];
  notifyNative('Hola', 'Qué tal', { platform: 'darwin', launch: (c) => { got.push(c); } });
  assert.equal(got.length, 1);
  assert.equal(got[0]!.program, 'osascript');

  assert.doesNotThrow(() => notifyNative('Hola', 'Qué tal', { platform: 'linux', launch: () => Promise.reject(new Error('no tool')) }));
  // The rejection is handled, nothing comes out of it.
  await Promise.resolve();
});
