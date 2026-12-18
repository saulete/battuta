import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readPackaged, appPlace, appRun, appEntry, entryScript, iconScript, PACKAGE_FILE } from '../src/system/packaged.ts';
import { autostartPlan, currentPlan, installCommand } from '../src/system/autostart.ts';
import { tempDir } from './helpers.ts';

const err = (code: string) => Object.assign(new Error(code), { code });

test('packaged.json next to the running code says it is the packaged version; without it, a checkout', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.equal(await readPackaged(dir), null);
    await writeFile(join(dir, PACKAGE_FILE), JSON.stringify({ version: '1.2.0', commit: 'abc123', platform: 'darwin', arch: 'arm64' }));
    assert.deepEqual(await readPackaged(dir), { version: '1.2.0', commit: 'abc123', platform: 'darwin', arch: 'arm64' });
    // Damaged or partial: still packaged (the file is the mark), with what can be read.
    await writeFile(join(dir, PACKAGE_FILE), '{"version": 3}');
    assert.deepEqual(await readPackaged(dir), { version: null, commit: null, platform: null, arch: null });
    await writeFile(join(dir, PACKAGE_FILE), 'not json');
    assert.deepEqual(await readPackaged(dir), { version: null, commit: null, platform: null, arch: null });
  } finally { await cleanup(); }
});

test('where the app runs from: a read-only volume (a disk image) or macOS translocation is refused; any writable folder is fine', async () => {
  const writable = { access: async () => {} };
  assert.equal(await appPlace('/Applications/Battuta.app', writable), 'ok');
  // An external disk is mounted under /Volumes too: writable, so it is fine.
  assert.equal(await appPlace('/Volumes/External/Apps/Battuta.app', writable), 'ok');
  // Another person's copy in /Applications: not writable for this one, but not read-only either.
  assert.equal(await appPlace('/Applications/Battuta.app', { access: async () => { throw err('EACCES'); } }), 'ok');
  // The disk image itself, read-only.
  assert.equal(await appPlace('/Volumes/Battuta/Battuta.app', { access: async () => { throw err('EROFS'); } }), 'read-only');
  // A freshly downloaded app opened in place: macOS runs it from a random read-only copy.
  assert.equal(await appPlace('/private/var/folders/xy/T/AppTranslocation/1F2E/d/Battuta.app', writable), 'translocated');
  assert.equal(await appPlace(undefined, writable), 'unknown');
  assert.equal(await appPlace('relative/Battuta.app', writable), 'unknown');
});

test('appRun: null for a checkout; for the app, its stable entry and where it runs from', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.equal(await appRun({ BATTUTA_APP: '/Applications/Battuta.app' }, dir), null);
    await writeFile(join(dir, PACKAGE_FILE), '{}');
    assert.deepEqual(await appRun({ BATTUTA_APP: '/Applications/Battuta.app' }, dir, { access: async () => {} }), {
      app: '/Applications/Battuta.app', entry: '/Applications/Battuta.app/Contents/Resources/bin/battuta', place: 'ok',
    });
    assert.deepEqual(await appRun({}, dir), { app: null, entry: null, place: 'unknown' });
  } finally { await cleanup(); }
});

test('the scripts the app is built with: the entry keeps its pid (exec) and names the app it belongs to', () => {
  const entry = entryScript();
  assert.match(entry, /^#!\/bin\/sh\n/);
  assert.match(entry, /export BATTUTA_APP=/);
  assert.match(entry, /exec "\$RUN\/node\/bin\/node" "\$RUN\/app\/src\/main\.ts" "\$@"\n$/);
  const icon = iconScript();
  assert.match(icon, /export BATTUTA_APP=/);
  assert.match(icon, /exec "\$RUN\/node\/bin\/node" "\$RUN\/app\/src\/launcher\.ts" "\$@"\n$/);
  assert.equal(appEntry('/Applications/Battuta.app'), '/Applications/Battuta.app/Contents/Resources/bin/battuta');
});

test('autostart from the app: its stable entry, never the node on PATH nor a version folder', async () => {
  const mac = autostartPlan({ platform: 'darwin', home: '/Users/u', command: ['/Applications/Battuta.app/Contents/Resources/bin/battuta'], path: '/usr/bin', uid: 501 });
  assert.match(mac.content, /<array>\n    <string>\/Applications\/Battuta\.app\/Contents\/Resources\/bin\/battuta<\/string>\n    <string>start<\/string>\n    <string>--background<\/string>\n  <\/array>/);
  assert.doesNotMatch(mac.content, /main\.ts|bin\/node/);
  assert.equal(installCommand({ platform: 'darwin', command: ['/Applications/Battuta.app/Contents/Resources/bin/battuta'] }), '/Applications/Battuta.app/Contents/Resources/bin/battuta autostart install');

  const app = { app: '/Applications/Battuta.app', entry: '/Applications/Battuta.app/Contents/Resources/bin/battuta', place: 'ok' as const };
  const plan = await currentPlan({ PATH: '/usr/bin' }, '/ignored/src/main.ts', undefined, app);
  assert.match(plan.content, /Resources\/bin\/battuta/);
  assert.doesNotMatch(plan.content, /ignored/);
});

test('autostart from the app is refused while it runs from the disk image or a temporary copy', async () => {
  for (const place of ['read-only', 'translocated'] as const) {
    await assert.rejects(currentPlan({ PATH: '/usr/bin' }, '/x/src/main.ts', undefined, { app: '/Volumes/Battuta/Battuta.app', entry: '/Volumes/Battuta/Battuta.app/Contents/Resources/bin/battuta', place }), /^Error: autostart: move-app$/);
  }
  // The app run without its scripts (no BATTUTA_APP): not «move it», but «open it from its icon».
  await assert.rejects(currentPlan({ PATH: '/usr/bin' }, '/x/src/main.ts', undefined, { app: null, entry: null, place: 'unknown' }), /^Error: autostart: open-from-icon$/);
});
