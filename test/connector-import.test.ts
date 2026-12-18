import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { previewImports, takeImports } from '../src/system/assistant-import.ts';
import { withLongSecrets, type Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

function memorySecrets(): Secrets & { kept: Map<string, string> } {
  const kept = new Map<string, string>();
  const base: Secrets = {
    kind: 'file',
    get: async (n) => kept.get(n) ?? null,
    set: async (n, v) => { kept.set(n, v); },
    delete: async (n) => { kept.delete(n); },
    check: async () => ({ ok: true }),
  };
  return Object.assign(withLongSecrets(base) as Secrets, { kept });
}

test('Claude Code: preview hides values, redacts key-shaped arguments and URLs, and imports only the chosen ones', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claudeHome = join(dir, 'home', '.claude');
    const file = join(dir, 'home', '.claude.json');
    await mkdir(join(dir, 'home'), { recursive: true });
    const source = {
      mcpServers: {
        'local one': { command: 'npx', args: ['-y', 'pkg', '--token=SECRET'], env: { API_KEY: 'sk-123' } },
        'remote one': { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer tok-123' } },
        safe: { command: ['node', 'srv.js'], env: { PLAIN: 'plain-secret' } },
        'bad url': { type: 'http', url: 'https://example.com/mcp?token=SECRET' },
        hdr: { command: ['node', 's.js', '--header', 'Authorization: Bearer HEADER-SECRET'] },
        assign: { command: ['sh', '-c', 'API_KEY=ASSIGN-SECRET node x'] },
        cred: { type: 'http', url: 'https://user:PASS@example.com/mcp' },
        ref: { command: ['node', 's.js', '${TOKEN}'] },
        both: { command: ['node', 'x.js'], url: 'https://example.com/mcp' },
        'header-eq': { command: ['node', 's.js', '--header', 'Authorization: Basic dXNlcjpwYXNz=='] },
        'url-arg': { command: ['npx', 'mcp-remote', 'https://user:PASS@host/mcp'] },
        'shell-auth': { command: ['sh', '-c', 'curl -H "Authorization: Bearer SHELL-SECRET" https://x'] },
        'pos-token': { command: ['server', 'sk-ant-ABC123456789'] },
        'path-token': { type: 'http', url: 'https://host/abcdefghijklmnopqrstuvwxyz0123456789/mcp' },
        accept: { command: ['node', 's.js', '--header', 'Accept: application/json'] },
      },
      projects: { '/proj': { mcpServers: { proj: { command: ['node', 'p.js'], env: { K: 'proj-secret' } } } } },
    };
    await writeFile(file, JSON.stringify(source, null, 2));
    const before = await readFile(file, 'utf8');
    // A credentials file next door is never read nor needed.
    await writeFile(join(dir, 'home', '.credentials.json'), JSON.stringify({ token: 'NEVER-READ' }));

    const preview = await previewImports('claude-code', { claudeHome, env: {}, allowPrivate: false });
    assert.equal(preview.file, file);
    const bySource = new Map(preview.connectors.map((c) => [c.sourceName, c]));
    assert.equal(bySource.get('local one')!.name, 'local-one');
    assert.equal(bySource.get('local one')!.problem, 'key-argument');
    assert.deepEqual(bySource.get('local one')!.command, ['npx', '-y', 'pkg', '--token=…']);
    assert.deepEqual(bySource.get('local one')!.env, ['API_KEY']);
    assert.equal(bySource.get('remote one')!.kind, 'remote');
    assert.deepEqual(bySource.get('remote one')!.headers, ['Authorization']);
    assert.equal(bySource.get('remote one')!.url, 'https://mcp.example.com/mcp');
    assert.equal(bySource.get('safe')!.problem, undefined);
    assert.equal(bySource.get('bad url')!.problem, 'key-url');
    assert.match(bySource.get('bad url')!.url!, /token=%E2%80%A6|token=…/);
    assert.deepEqual(bySource.get('proj')!.scope, { project: '/proj' });
    assert.equal(bySource.get('hdr')!.problem, 'key-argument');
    assert.equal(bySource.get('assign')!.problem, 'key-argument');
    assert.equal(bySource.get('cred')!.problem, 'key-url');
    assert.equal(bySource.get('ref')!.problem, 'env-reference');
    assert.equal(bySource.get('both')!.problem, 'both');
    assert.equal(bySource.get('header-eq')!.problem, 'key-argument');
    assert.equal(bySource.get('url-arg')!.problem, 'key-argument');
    assert.equal(bySource.get('shell-auth')!.problem, 'key-argument');
    assert.equal(bySource.get('pos-token')!.problem, 'key-argument');
    assert.equal(bySource.get('path-token')!.problem, 'key-url');
    assert.equal(bySource.get('accept')!.problem, 'key-argument', 'any header option is refused');
    const shown = JSON.stringify(preview);
    for (const secret of ['HEADER-SECRET', 'ASSIGN-SECRET', 'PASS@', 'dXNlcjpwYXNz', 'SHELL-SECRET', 'sk-ant-ABC', 'abcdefghijklmnopqrstuvwxyz0123456789']) assert.equal(shown.includes(secret), false, secret);
    assert.equal(bySource.get('cred')!.url!.includes('user'), false);
    assert.equal(before, await readFile(file, 'utf8'), 'the file was not touched');

    const secrets = memorySecrets();
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets });
    await c.load();
    const chosen = preview.connectors.filter((x) => ['remote-one', 'safe', 'proj'].includes(x.name)).map((x) => ({ name: x.name, fingerprint: x.fingerprint }));
    const taken = await takeImports('claude-code', chosen, { claudeHome, env: {} });
    assert.equal(taken.connectors.length, 3);
    for (const x of taken.connectors) await c.importConnector(x);
    assert.deepEqual(c.enabled('/proj'), ['remote-one', 'safe', 'proj']);
    assert.deepEqual(c.enabled('/other'), ['remote-one', 'safe']);
    const view = await c.view();
    assert.deepEqual(view.connectors.map((x) => x.name).sort(), ['proj', 'remote-one', 'safe']);
    const remote = view.connectors.find((x) => x.name === 'remote-one')!;
    assert.deepEqual(remote.keys, [{ field: 'header:Authorization', set: true }]);
    assert.equal(remote.auth, 'key');
    assert.deepEqual(view.connectors.find((x) => x.name === 'safe')!.keys, [{ field: 'env:PLAIN', set: true }]);
    // No value in the file; the file was not touched.
    const saved = await readFile(join(dir, 'connectors-v2.json'), 'utf8');
    for (const secret of ['tok-123', 'plain-secret', 'proj-secret']) assert.equal(saved.includes(secret), false, secret);
    assert.equal(before, await readFile(file, 'utf8'));

    await c.remove('remote-one');
    assert.equal([...secrets.kept.keys()].some((k) => k.startsWith('connector.remote-one.')), false);
    await c.close();
  } finally { await cleanup(); }
});

test('an import that the file schema would refuse is skipped and leaves the file loadable', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const secrets = memorySecrets();
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets });
    await c.load();
    try {
      const env = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`K${i}`, `v${i}`]));
      await assert.rejects(c.importConnector({ name: 'too-many', kind: 'local', command: ['node', 'x.js'], env, global: true }), /too_big|too many|expected/i);
      assert.deepEqual([...secrets.kept.keys()].filter((k) => k.startsWith('connector.too-many.')), [], 'its values were cleaned');
      // The file still loads, and an earlier connector is still there.
      await c.close();
      const again = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets });
      await again.load();
      assert.deepEqual(await again.view().then((v) => v.connectors.map((x) => x.name)), []);
      await again.close();
    } finally { await c.close().catch(() => {}); }
  } finally { await cleanup(); }
});

test('OpenCode: its opencode.json mcp map, project scoped, keys to the store', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const rawCwd = join(dir, 'project');
    await mkdir(rawCwd, { recursive: true });
    const cwd = await realpath(rawCwd);
    const file = join(cwd, 'opencode.json');
    await writeFile(file, JSON.stringify({
      mcp: {
        local: { type: 'local', command: ['node', 's.js'], environment: { TOKEN: 's3' } },
        remote: { type: 'remote', url: 'https://mcp.example.com/mcp', headers: { 'X-API-Key': 'k-1' } },
        off: { type: 'local', command: ['node', 'x.js'], enabled: false },
      },
    }, null, 2));
    const preview = await previewImports('opencode', { claudeHome: join(dir, 'home', '.claude'), env: { HOME: join(dir, 'nohome') }, cwd });
    assert.equal(preview.file, await realpath(file));
    assert.deepEqual(preview.connectors.map((x) => [x.name, x.scope]), [['local', { project: await realpath(cwd) }], ['remote', { project: await realpath(cwd) }], ['off', { project: await realpath(cwd) }]]);
    assert.equal(preview.connectors.find((x) => x.name === 'off')!.problem, 'disabled');
    assert.deepEqual(preview.connectors.find((x) => x.name === 'local')!.env, ['TOKEN']);
    assert.deepEqual(preview.connectors.find((x) => x.name === 'remote')!.headers, ['X-API-Key']);

    const secrets = memorySecrets();
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, secrets });
    await c.load();
    const chosen = preview.connectors.filter((x) => ['local', 'remote'].includes(x.name)).map((x) => ({ name: x.name, fingerprint: x.fingerprint }));
    const taken = await takeImports('opencode', chosen, { claudeHome: join(dir, 'home', '.claude'), env: { HOME: join(dir, 'nohome') }, cwd });
    for (const x of taken.connectors) await c.importConnector(x);
    assert.deepEqual(c.enabled(cwd), ['local', 'remote']);
    assert.equal((await readFile(join(dir, 'connectors-v2.json'), 'utf8')).includes('s3'), false);
    await c.close();
  } finally { await cleanup(); }
});

test('Claude Code: CLAUDE_CONFIG_DIR is the file\'s folder, and a missing file is said, not an error', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const cfg = join(dir, 'cfg');
    await mkdir(cfg, { recursive: true });
    const file = join(cfg, '.claude.json');
    await writeFile(file, JSON.stringify({ mcpServers: { one: { command: ['node', 'x.js'] } } }));
    const preview = await previewImports('claude-code', { claudeHome: join(dir, 'unused', '.claude'), env: { CLAUDE_CONFIG_DIR: cfg } });
    assert.equal(preview.file, file);
    assert.deepEqual(preview.connectors.map((c) => c.name), ['one']);
    const missing = await previewImports('claude-code', { claudeHome: join(dir, 'nope', '.claude'), env: {} });
    assert.equal(missing.file, null);
    assert.deepEqual(missing.connectors, []);
    assert.deepEqual(missing.ignored, [{ name: '', reason: 'not-found' }]);
    const noProject = await previewImports('opencode', { claudeHome: join(dir, 'unused', '.claude'), env: { HOME: join(dir, 'nohome') } });
    assert.deepEqual(noProject.connectors, []);
  } finally { await cleanup(); }
});

test('the API previews and imports a source without ever showing a value', async () => {
  const { dir, cleanup } = await tempDir();
  let app: Awaited<ReturnType<typeof import('../src/wiring.ts').createApp>> | null = null;
  try {
    const cfg = join(dir, 'claude');
    await mkdir(cfg, { recursive: true });
    await writeFile(join(cfg, '.claude.json'), JSON.stringify({ mcpServers: { api: { command: ['node', 'x.js'], env: { API_KEY: 'api-secret' } }, bad: { command: ['node', 'y.js', '--token=api-secret'] } } }));
    const { createApp } = await import('../src/wiring.ts');
    const { FakeEngine } = await import('../src/engine/fake.ts');
    app = await createApp({
      env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: cfg, PATH: process.env.PATH, LANG: 'es' }, port: 0, webRoot: dir, engine: new FakeEngine(),
    });
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const previewText = await (await fetch(`${base}/api/connectors/import/claude-code`, { headers: h })).text();
    assert.equal(previewText.includes('api-secret'), false, 'no value in the preview');
    assert.match(previewText, /"name":"api"/);
    assert.match(previewText, /bad/);
    const preview = JSON.parse(previewText) as { connectors: { name: string; fingerprint: string }[] };
    const api = preview.connectors.find((x) => x.name === 'api')!;
    const imported = await (await fetch(`${base}/api/connectors/import/claude-code`, { method: 'POST', headers: h, body: JSON.stringify({ candidates: [{ name: api.name, fingerprint: api.fingerprint }] }) })).json() as { imported: number; skipped: { name: string; reason: string }[]; view: { connectors: { name: string; keys?: { field: string }[] }[] } };
    assert.equal(imported.imported, 1);
    assert.equal(imported.view.connectors[0]!.name, 'api');
    assert.deepEqual(imported.view.connectors[0]!.keys, [{ field: 'env:API_KEY', set: true }]);
    const saved = await readFile(join(dir, 'home', 'connectors-v2.json'), 'utf8');
    assert.equal(saved.includes('api-secret'), false);
    // The file changes between the preview and the import: the old fingerprint is refused.
    const nextPreview = JSON.parse(await (await fetch(`${base}/api/connectors/import/claude-code`, { headers: h })).text()) as { connectors: { name: string; fingerprint: string }[] };
    const stale = nextPreview.connectors.find((x) => x.name === 'api')!;
    await writeFile(join(cfg, '.claude.json'), JSON.stringify({ mcpServers: { api: { command: ['node', 'changed.js'], env: { API_KEY: 'api-secret' } } } }));
    const refused = await fetch(`${base}/api/connectors/import/claude-code`, { method: 'POST', headers: h, body: JSON.stringify({ candidates: [{ name: stale.name, fingerprint: stale.fingerprint }] }) });
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: 'changed', changed: ['api'] });
  } finally {
    if (app) await app.close();
    await cleanup();
  }
});

test('OpenCode: the global file and a project .jsonc are both read, and the project file keeps its defences', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'home');
    const globalDir = join(home, '.config', 'opencode');
    await mkdir(globalDir, { recursive: true });
    await writeFile(join(globalDir, 'opencode.jsonc'), `{
      // global servers
      "mcp": { "global one": { "type": "remote", "url": "https://mcp.example.com/mcp", "headers": { "X-API-Key": "g-secret" } } },
    }`);
    const rawCwd = join(dir, 'project');
    await mkdir(rawCwd, { recursive: true });
    const cwd = await realpath(rawCwd);
    await writeFile(join(cwd, 'opencode.jsonc'), `{
      "mcp": { "local one": { "type": "local", "command": ["node", "x,y.js"], "environment": { "TOKEN": "p-secret" } } },
    }`);
    const preview = await previewImports('opencode', { claudeHome: join(dir, 'unused', '.claude'), env: { HOME: home }, cwd });
    assert.deepEqual(preview.connectors.map((c) => [c.name, c.scope]), [['global-one', 'global'], ['local-one', { project: cwd }]]);
    assert.deepEqual(preview.connectors.find((c) => c.name === 'global-one')!.headers, ['X-API-Key']);
    assert.deepEqual(preview.connectors.find((c) => c.name === 'local-one')!.command, ['node', 'x,y.js'], 'a comma inside a string is kept');
    assert.equal(JSON.stringify(preview).includes('g-secret'), false);
    const taken = await takeImports('opencode', preview.connectors.map((c) => ({ name: c.name, fingerprint: c.fingerprint })), { claudeHome: join(dir, 'unused', '.claude'), env: { HOME: home }, cwd });
    assert.equal(taken.connectors.find((c) => c.name === 'global-one')!.global, true);
    assert.deepEqual(taken.connectors.find((c) => c.name === 'local-one')!.projects, [cwd]);

    // A link out of the project, Battuta's data folder and a forbidden place are not read.
    const outside = join(dir, 'outside.json');
    await writeFile(outside, JSON.stringify({ mcp: { outside: { command: ['node', 'x.js'] } } }));
    await rm(join(cwd, 'opencode.jsonc'));
    await symlink(outside, join(cwd, 'opencode.json'));
    assert.equal((await previewImports('opencode', { claudeHome: join(dir, 'x', '.claude'), env: { HOME: home }, cwd })).connectors.some((c) => c.name === 'outside'), false);
    const dataHome = join(dir, 'data');
    const inData = join(dataHome, 'project');
    await mkdir(inData, { recursive: true });
    await writeFile(join(inData, 'opencode.json'), JSON.stringify({ mcp: { inside: { command: ['node', 'x.js'] } } }));
    assert.equal((await previewImports('opencode', { claudeHome: join(dir, 'x', '.claude'), env: { HOME: home }, cwd: inData, battutaHome: dataHome })).connectors.some((c) => c.name === 'inside'), false);
    assert.equal((await previewImports('opencode', { claudeHome: join(dir, 'x', '.claude'), env: { HOME: home }, cwd, forbidden: () => true })).connectors.some((c) => c.name === 'outside'), false);
  } finally { await cleanup(); }
});

test('many equal names and a preview that changes are said, never a 500 or another command', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const claudeHome = join(dir, 'home', '.claude');
    const file = join(dir, 'home', '.claude.json');
    await mkdir(join(dir, 'home'), { recursive: true });
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 120; i++) many[`x${'-'.repeat(i + 1)}`] = { command: ['node', `x${i}.js`] };
    await writeFile(file, JSON.stringify({ mcpServers: many }));
    const preview = await previewImports('claude-code', { claudeHome, env: {} });
    assert.equal(preview.connectors.length, 99);
    assert.ok(preview.ignored.length > 0);

    const one = await writeFile(file, JSON.stringify({ mcpServers: { one: { command: ['node', 'one.js'] } } })).then(() => previewImports('claude-code', { claudeHome, env: {} }));
    const print = one.connectors[0]!;
    await writeFile(file, JSON.stringify({ mcpServers: { one: { command: ['node', 'two.js'] } } }));
    const taken = await takeImports('claude-code', [{ name: print.name, fingerprint: print.fingerprint }], { claudeHome, env: {} });
    assert.deepEqual(taken.changed, ['one']);
    assert.deepEqual(taken.connectors, []);
  } finally { await cleanup(); }
});
