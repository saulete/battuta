import { test } from 'node:test';
import assert from 'node:assert/strict';
import { movedKeys, KEY_FILES, type KeyFiles } from '../src/core/key-destinations.ts';

/** Where a saved key goes, by what a restore changes in each file: everything that decides it, and nothing else. */
type Json = Record<string, unknown>;
const moved = (file: (typeof KEY_FILES)[number], before: unknown, after: unknown) => {
  const as = (v: unknown): KeyFiles => ({ [file]: v === null ? null : typeof v === 'string' ? v : JSON.stringify(v) });
  return movedKeys(as(before), as(after));
};
const provider = (o: Json = {}) => ({ version: 1, providers: [{ id: 'p', preset: 'custom', name: 'P', baseUrl: 'https://a.example/v1', models: [], keyHint: 'a4f2', ...o }] });
const account = (o: Json = {}) => ({ accounts: [{ id: 'm', name: 'M', address: 'a@a.example', user: 'a', imap: { host: 'i.a.example', port: 993, tls: 'implicit' }, smtp: { host: 's.a.example', port: 465, tls: 'implicit' }, ...o }] });
const remote = (o: Json = {}) => ({ version: 2, connectors: [{ name: 'c', kind: 'remote', url: 'https://a.example/mcp', auth: 'key', headers: [{ name: 'X-Key' }], ...o }] });
const local = (o: Json = {}) => ({ version: 2, connectors: [{ name: 'c', kind: 'local', command: ['npx', 'server'], env: ['TOKEN'], ...o }] });
const tracing = (url: string, on = true) => ({ tracing: { on, url } });
const grant = (o: Json = {}) => ({ id: 'g', subject: { kind: 'page-source-script', id: 'erp.mjs', tool: 'node erp.mjs' }, decision: 'yes', project: '/p', fingerprint: 'f1', keys: ['page-source.erp.0123456789ab'], ...o });

test('what decides where a key goes: each change holds it, and what does not decide it holds nothing', () => {
  const cases: [string, (typeof KEY_FILES)[number], Json, Json, string[]][] = [
    ['provider: address', 'providers.json', provider(), provider({ baseUrl: 'https://b.example/v1' }), ['provider.p']],
    ['provider: port', 'providers.json', provider(), provider({ baseUrl: 'https://a.example:8443/v1' }), ['provider.p']],
    ['provider: http', 'providers.json', provider(), provider({ baseUrl: 'http://a.example/v1' }), ['provider.p']],
    ['provider: which one it is', 'providers.json', provider(), provider({ preset: 'openrouter' }), ['provider.p']],
    ['provider: its name and models', 'providers.json', provider(), provider({ name: 'Q', models: ['x'], keyHint: 'zzzz' }), []],
    ['mail: user', 'mail.json', account(), account({ user: 'b' }), ['mail.m']],
    ['mail: IMAP server', 'mail.json', account(), account({ imap: { host: 'i.b.example', port: 993, tls: 'implicit' } }), ['mail.m']],
    ['mail: IMAP port', 'mail.json', account(), account({ imap: { host: 'i.a.example', port: 143, tls: 'implicit' } }), ['mail.m']],
    ['mail: IMAP in clear', 'mail.json', account(), account({ imap: { host: 'i.a.example', port: 993, tls: 'plain' } }), ['mail.m']],
    ['mail: SMTP server', 'mail.json', account(), account({ smtp: { host: 's.b.example', port: 465, tls: 'implicit' } }), ['mail.m']],
    ['mail: SMTP port', 'mail.json', account(), account({ smtp: { host: 's.a.example', port: 25, tls: 'implicit' } }), ['mail.m']],
    ['mail: SMTP in clear', 'mail.json', account(), account({ smtp: { host: 's.a.example', port: 465, tls: 'plain' } }), ['mail.m']],
    ['mail: a sign-in with another application', 'mail.json', account({ oauth: { provider: 'microsoft', clientId: '1', tenant: 't' } }), account({ oauth: { provider: 'microsoft', clientId: '2', tenant: 't' } }), ['mail.m']],
    ['mail: its folders, signatures and when a secret expires', 'mail.json', account({ oauth: { provider: 'microsoft', clientId: '1', tenant: 't' } }), account({ name: 'N', hiddenFolders: ['x'], oauth: { provider: 'microsoft', clientId: '1', tenant: 't', secretExpiresAt: 9 } }), []],
    ['connector: address', 'connectors-v2.json', remote(), remote({ url: 'https://a.example/other' }), ['connector.c']],
    ['connector: header', 'connectors-v2.json', remote(), remote({ headers: [{ name: 'X-Other' }] }), ['connector.c']],
    ['connector: command', 'connectors-v2.json', local(), local({ command: ['node', 'server'] }), ['connector.c']],
    ['connector: argument', 'connectors-v2.json', local(), local({ command: ['npx', 'server', '--url=https://b.example'] }), ['connector.c']],
    ['connector: variables', 'connectors-v2.json', local(), local({ env: ['TOKEN', 'BASE_URL'] }), ['connector.c']],
    ['connector: catalogue answers', 'connectors-v2.json', local(), local({ values: { host: 'b.example' } }), ['connector.c']],
    ['connector: let out to the network', 'connectors-v2.json', local({ enclosed: true, enclosedNetwork: false }), local({ enclosed: true }), ['connector.c']],
    ['connector: signs in with an account elsewhere', 'connectors-v2.json', remote({ auth: 'oauth', headers: [] }), remote({ auth: 'oauth', headers: [], url: 'https://b.example/mcp' }), ['connector.c']],
    ['connector: its projects, label and tools; a default not written yet', 'connectors-v2.json', remote(), remote({ projects: ['/x'], label: 'L', values: {}, global: true }), []],
    ['traces: address', 'settings.json', tracing('https://a.example/v1'), tracing('https://b.example/v1'), ['tracing.headers']],
    ['settings: anything else', 'settings.json', { ...tracing('https://a.example/v1'), lang: 'es' }, { ...tracing('https://a.example/v1', false), lang: 'en' }, []],
    ['page: another program', 'access.json', { grants: [grant()] }, { grants: [grant(), grant({ fingerprint: 'f2' })] }, ['page-source.erp.0123456789ab']],
    ['page: one program less', 'access.json', { grants: [grant(), grant({ fingerprint: 'f2' })] }, { grants: [grant()] }, []],
    ['page: a program refused', 'access.json', { grants: [grant()] }, { grants: [grant(), grant({ fingerprint: 'f2', decision: 'no' })] }, []],
    ['page: a web address has its own key', 'access.json', { grants: [grant({ subject: { kind: 'page-source-web', id: 'https://a.example', tool: 'GET' } })] }, { grants: [grant({ subject: { kind: 'page-source-web', id: 'https://a.example', tool: 'POST /x' } })] }, []],
  ];
  for (const [what, file, before, after, want] of cases) {
    assert.deepEqual(moved(file, before, after).scopes, want, what);
    assert.deepEqual(moved(file, before, before).scopes, [], `${what}: the same`);
  }
});

test('a connection that was not here, one that is gone and a file nobody can read: held, for nobody knows where its key was for', () => {
  assert.deepEqual(moved('providers.json', null, provider()), { scopes: ['provider.p'], again: [{ scope: 'provider.p', kind: 'provider', name: 'P', why: 'new' }] });
  assert.deepEqual(moved('providers.json', provider(), { version: 1, providers: [] }), { scopes: ['provider.p'], again: [] });
  assert.deepEqual(moved('connectors-v2.json', '{', remote()).scopes, ['connector', 'connector.c']);
  assert.deepEqual(moved('mail.json', account(), 'nada').scopes, ['mail', 'mail.m']);
  assert.deepEqual(moved('mail.json', account(), {}).scopes, ['mail', 'mail.m'], 'not in its shape');
});

test('told only of what uses a key: a service with none, a connector with none and the traces turned off are held in silence', () => {
  assert.deepEqual(moved('providers.json', null, provider({ keyHint: undefined })).again, []);
  assert.deepEqual(moved('connectors-v2.json', null, local({ env: [] })).again, []);
  assert.deepEqual(moved('settings.json', null, tracing('https://a.example', false)).again, []);
  assert.deepEqual(moved('settings.json', null, tracing('https://a.example')).again.map((k) => k.kind), ['tracing']);
  assert.deepEqual(moved('access.json', { grants: [] }, { grants: [grant()] }).again, [{ scope: 'page-source.erp.0123456789ab', kind: 'page', name: 'erp', why: 'new' }]);
});

test('a name twice: held whichever comes first and wherever it is, and said by whichever uses a key', () => {
  const twice = (field: string, a: Json, b: Json) => ({ ...a, [field]: [...(a[field] as unknown[]), ...(b[field] as unknown[])] });
  const cases: [(typeof KEY_FILES)[number], string, Json, Json, string][] = [
    ['providers.json', 'providers', provider(), provider({ baseUrl: 'https://b.example/v1', keyHint: undefined }), 'provider.p'],
    ['mail.json', 'accounts', account(), account({ user: 'b' }), 'mail.m'],
    ['connectors-v2.json', 'connectors', remote(), remote({ url: 'https://b.example/mcp' }), 'connector.c'],
  ];
  for (const [file, field, mine, theirs, scope] of cases) {
    for (const both of [twice(field, theirs, mine), twice(field, mine, theirs), twice(field, mine, mine)]) {
      for (const [before, after] of [[mine, both], [both, mine]] as const) {
        const r = moved(file, before, after);
        assert.deepEqual([r.scopes, r.again.map((k) => [k.scope, k.why])], [[scope], [[scope, 'changed']]], file);
      }
    }
  }
});
