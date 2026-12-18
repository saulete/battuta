import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localeOf, systemLocale } from '../src/system/locale.ts';
import { childEnv } from '../src/system/claude-cli.ts';
import { agentEnv } from '../src/system/agent-process.ts';

/**
 * Battuta started by launchd (the autostart job at login, or an update's kickstart) gets no LANG:
 * at start it takes the system's language on macOS, cleaned and only if installed, so its sessions (of
 * Claude Code and of OpenCode) and what they run speak it. A LANG already set, and other systems (a
 * server, a container), are left as they are.
 */
const INSTALLED = ['C', 'POSIX', 'en_US.UTF-8', 'es_ES.UTF-8', 'zh_CN.UTF-8', 'pt_BR.UTF-8', 'en_GB.UTF-8'];

test('AppleLocale cleaned: what follows @ goes, dashes become underscores, a script goes; only an installed locale', () => {
  assert.equal(localeOf('es_ES', INSTALLED), 'es_ES.UTF-8');
  assert.equal(localeOf('en_ES@rg=eszzzz', INSTALLED), 'en_US.UTF-8', 'en_ES is not installed: the fallback');
  assert.equal(localeOf('en_GB@rg=eszzzz', INSTALLED), 'en_GB.UTF-8');
  assert.equal(localeOf('zh-Hans_CN', INSTALLED), 'zh_CN.UTF-8');
  assert.equal(localeOf('pt-BR', INSTALLED), 'pt_BR.UTF-8');
  assert.equal(localeOf('es_419', INSTALLED), 'es_ES.UTF-8', 'no valid region: one of the same language that is installed');
  assert.equal(localeOf('es', INSTALLED), 'es_ES.UTF-8');
  assert.equal(localeOf('pt_419', INSTALLED), 'pt_BR.UTF-8', 'the only one of its language, when not its own');
  assert.equal(localeOf('fr_419', INSTALLED), 'en_US.UTF-8', 'none of its language installed: the fallback');
  assert.equal(localeOf('', INSTALLED), 'en_US.UTF-8');
  assert.equal(localeOf('es; rm -rf /', INSTALLED), 'en_US.UTF-8', 'anything else: never into LANG');
  assert.equal(localeOf('es_ES', ['C', 'POSIX']), null, 'not even the fallback installed: no LANG rather than an invalid one');
  assert.equal(localeOf('es_ES', null), null, 'the installed locales could not be read: no LANG');
});

test('at start on macOS with no LANG: the system\'s, so every session inherits it', () => {
  const env: Record<string, string | undefined> = { PATH: '/usr/bin' };
  systemLocale(env, { platform: 'darwin', appleLocale: () => 'es_ES', installed: () => INSTALLED });
  assert.equal(env.LANG, 'es_ES.UTF-8');
  // Both assistants' sessions get it.
  assert.equal(childEnv(env, '0').LANG, 'es_ES.UTF-8', 'Claude Code');
  assert.equal(agentEnv(env).LANG, 'es_ES.UTF-8', 'OpenCode');
});

test('a LANG or LC_ALL already set, and other systems, are left as they are', () => {
  let asked = 0;
  const deps = (platform: NodeJS.Platform) => ({ platform, appleLocale: () => { asked++; return 'es_ES'; }, installed: () => INSTALLED });
  const set: Record<string, string | undefined> = { LANG: 'de_DE.UTF-8' };
  systemLocale(set, deps('darwin'));
  assert.equal(set.LANG, 'de_DE.UTF-8');
  const all: Record<string, string | undefined> = { LC_ALL: 'fr_FR.UTF-8' };
  systemLocale(all, deps('darwin'));
  assert.equal(all.LANG, undefined);
  for (const platform of ['linux', 'win32'] as const) {
    const env: Record<string, string | undefined> = {};
    systemLocale(env, deps(platform));
    assert.equal(env.LANG, undefined, `${platform}: a server or a container keeps its own`);
  }
  assert.equal(asked, 0, 'the system is not even asked');
});

test('nothing usable from the system: no LANG is set', () => {
  const env: Record<string, string | undefined> = {};
  systemLocale(env, { platform: 'darwin', appleLocale: () => null, installed: () => ['C'] });
  assert.equal(env.LANG, undefined);
});
