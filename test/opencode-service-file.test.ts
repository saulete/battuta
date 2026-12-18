import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { opencodeFolderText, opencodeLaunch, type OpencodeLaunchDeps } from '../src/core/opencode-launch.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';

/**
 * OpenCode 2.3 writes its background service's configuration in its configuration folder:
 * `config/opencode/service.json`, with a generated password and nothing else. That file, and only in
 * that shape, does not stop a start; its password goes nowhere; anything else there still stops it,
 * and the page names the file.
 */
const posix = process.platform !== 'win32';
const SECRET = 'pw-7f3c9e1d-never-shown';

async function setup() {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const deps: OpencodeLaunchDeps = {
    personHome: join(dir, 'person'),
    providerConfig: async () => ({ provider: 'openai', config: { provider: { openai: { options: { apiKey: 'sk-openai' } } }, enabled_providers: ['openai'] } }),
    freeModels: () => ({ on: false, allowed: true, why: 'allowed' }),
    librarySkills: async () => null,
  };
  await mkdir(deps.personHome, { recursive: true, mode: 0o700 });
  const launch = () => opencodeLaunch(deps, { id: 's1', cwd: work, model: 'openai/gpt-6' });
  // The folders made, as after a first start.
  await launch();
  const at = (folder: string, name = 'service.json') => join(deps.personHome, 'assistants', 'opencode', folder, 'opencode', name);
  // As OpenCode makes it when it writes its service file.
  await mkdir(join(at('config'), '..'), { recursive: true, mode: 0o700 });
  return { launch, at, cleanup };
}

test('the service file OpenCode writes in config/opencode does not stop the start, and its password goes nowhere', async () => {
  for (const name of ['service.json', 'service-2.3.0.json']) {
    const s = await setup();
    const said: string[] = [];
    const keep = { log: console.log, error: console.error, warn: console.warn, info: console.info };
    try {
      await writeFile(s.at('config', name), JSON.stringify({ password: SECRET }), { mode: 0o600 });
      for (const k of ['log', 'error', 'warn', 'info'] as const) console[k] = (...a: unknown[]) => { said.push(a.map(String).join(' ')); };
      const r = await s.launch();
      assert.ok(!JSON.stringify(r).includes(SECRET), `${name}: not in what the start gives`);
      assert.ok(!said.join('\n').includes(SECRET), `${name}: not logged`);
      assert.ok((await readdir(join(s.at('config', name), '..'))).includes(name), `${name}: left where it is`);
    } finally { Object.assign(console, keep); await s.cleanup(); }
  }
});

test('a service file of another shape still stops the start, names the file and never says the password', async () => {
  const cases: [string, (path: string) => Promise<unknown>][] = [
    ['another key', (p) => writeFile(p, JSON.stringify({ password: SECRET, url: 'http://elsewhere' }))],
    ['a password that is no text', (p) => writeFile(p, JSON.stringify({ password: 42 }))],
    ['not JSON', (p) => writeFile(p, `password=${SECRET}`)],
    ['a list', (p) => writeFile(p, JSON.stringify([SECRET]))],
    ['too big', (p) => writeFile(p, JSON.stringify({ password: SECRET.repeat(400) }))],
    ['a folder', (p) => mkdir(p)],
  ];
  if (posix) cases.push(['a link', async (p) => { const real = join(p, '..', '..', 'real.json'); await writeFile(real, JSON.stringify({ password: SECRET })); await symlink(real, p); }]);
  for (const [what, plant] of cases) {
    const s = await setup();
    try {
      await plant(s.at('config'));
      await assert.rejects(s.launch(), (e: Error) => {
        assert.equal(e.message, 'agent-folder: config/opencode not-empty (service.json)', what);
        assert.ok(!String(e.stack).includes(SECRET), `${what}: the password is not said`);
        return true;
      }, what);
    } finally { await s.cleanup(); }
  }
});

test('beside a valid service file, any other file stops the start and is the one named', async () => {
  const s = await setup();
  try {
    await writeFile(s.at('config'), JSON.stringify({ password: SECRET }));
    await writeFile(s.at('config', 'opencode.json'), '{}');
    await assert.rejects(s.launch(), (e: Error) => e.message === 'agent-folder: config/opencode not-empty (opencode.json)');
  } finally { await s.cleanup(); }
});

test('the service file is only welcome in config/opencode: in system/opencode it still stops the start', async () => {
  const s = await setup();
  try {
    await mkdir(join(s.at('system'), '..'), { recursive: true });
    await writeFile(s.at('system'), JSON.stringify({ password: SECRET }));
    await assert.rejects(s.launch(), (e: Error) => e.message === 'agent-folder: system/opencode not-empty (service.json)');
  } finally { await s.cleanup(); }
});

test('the page names the file, in the person\'s language', () => {
  const es = opencodeFolderText('agent-folder: config/opencode not-empty (service.json)', makeT('es'))!;
  assert.match(es, /config\/opencode/);
  assert.match(es, /service\.json/);
  assert.doesNotMatch(es, /\{file\}/);
  const en = opencodeFolderText('agent-folder: config/opencode not-empty (opencode.json)', makeT('en'))!;
  assert.match(en, /opencode\.json/);
  assert.match(opencodeFolderText('agent-folder: config not-own', makeT('en'))!, /config/);
  assert.equal(opencodeFolderText('something else', makeT('en')), null);
});
