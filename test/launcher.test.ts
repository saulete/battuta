import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launch, loginPath, type LauncherDeps } from '../src/system/launcher.ts';
import { makeT } from '../src/shared/i18n/t.ts';

/**
 * The icon of the app. Off its place (the disk image, a temporary copy) it asks to move the
 * app first and starts nothing; otherwise it opens the running Battuta (waiting for one that is
 * starting, as `battuta open` does), or starts it and stays until it answers.
 */
function deps(o: Partial<LauncherDeps> & { lang?: 'es' | 'en' } = {}): { d: LauncherDeps; dialogs: string[]; started: () => number } {
  const dialogs: string[] = [];
  let started = 0;
  let clock = 0;
  const d: LauncherDeps = {
    t: makeT(o.lang ?? 'es'),
    place: async () => 'ok',
    openRunning: async () => false,
    start: () => { started++; return { pid: 900, exited: () => null }; },
    holderAnswers: async () => false,
    dialog: async (title, body) => { dialogs.push(`${title}\n${body}`); },
    logFile: '/data/app.log',
    logTail: async () => '',
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    ...o,
  };
  return { d, dialogs, started: () => started };
}

test('opened from the disk image or a temporary copy: a dialog asks to move it, in the person\'s language, and nothing starts', async () => {
  for (const place of ['read-only', 'translocated'] as const) {
    const es = deps({ place: async () => place });
    assert.equal(await launch(es.d), 'move');
    assert.equal(es.started(), 0);
    assert.match(es.dialogs[0]!, /Mueve Battuta a Aplicaciones/);
    // No disk to eject when macOS runs a downloaded app from its temporary copy.
    if (place === 'translocated') assert.doesNotMatch(es.dialogs[0]!, /expulsa/);
    else assert.match(es.dialogs[0]!, /expulsa el disco/);
    const en = deps({ place: async () => place, lang: 'en' });
    await launch(en.d);
    assert.match(en.dialogs[0]!, /Move Battuta to Applications/);
  }
});

test('already running (or starting, which `open` waits for): its page opens, nothing new starts', async () => {
  const x = deps({ openRunning: async () => true });
  assert.equal(await launch(x.d), 'opened');
  assert.equal(x.started(), 0);
  assert.deepEqual(x.dialogs, []);
});

test('not running: it starts Battuta and stays until it answers', async () => {
  let rounds = 0;
  const x = deps({ holderAnswers: async (pid) => pid === 900 && ++rounds === 3 });
  assert.equal(await launch(x.d), 'started');
  assert.equal(x.started(), 1);
  assert.deepEqual(x.dialogs, []);
});

test('another start won the lock meanwhile: this one opened it and ended well', async () => {
  const x = deps({ start: () => ({ pid: 900, exited: () => 0 }) });
  assert.equal(await launch(x.d), 'opened');
  assert.deepEqual(x.dialogs, []);
});

test('Battuta fails to start, or takes too long: a dialog with the reason and where the details are', async () => {
  const failed = deps({ start: () => ({ pid: 900, exited: () => 1 }), logTail: async () => 'Error: something broke' });
  assert.equal(await launch(failed.d), 'failed');
  assert.match(failed.dialogs[0]!, /Battuta no ha podido arrancar/);
  assert.match(failed.dialogs[0]!, /something broke/);
  assert.match(failed.dialogs[0]!, /\/data\/app\.log/);
  const slow = deps({ lang: 'en' });
  assert.equal(await launch(slow.d), 'failed');
  assert.match(slow.dialogs[0]!, /taking too long/);
});

test('the login shell\'s PATH, read from between markers; the usual folders when the shell fails', { skip: process.platform === 'win32' ? 'the login shell PATH is the Mac icon\'s: Windows starts Battuta from its folder' : false }, () => {
  assert.equal(loginPath('motd noise\n__BATTUTA_PATH__/opt/homebrew/bin:/usr/bin__BATTUTA_PATH__', '/usr/bin:/bin', '/Users/u'), '/opt/homebrew/bin:/usr/bin');
  assert.equal(loginPath('', '/usr/bin:/bin', '/Users/u'), '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/Users/u/.local/bin');
});
