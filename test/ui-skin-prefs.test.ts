import './web-dom.ts';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { BrandConfigSchema, UiPrefsPatchSchema, UiFileSchema, defaultUi, parseBrandConfig } from '../src/core/prefs.ts';
import type { AppState } from '../src/shared/api.ts';
import { tempDir } from './helpers.ts';

const { resolveActiveSkin } = await import('../web/src/ui-prefs.ts');

describe('ui skin prefs & brand lock', () => {
  it('acepta patch aditivo de skin y rechaza valores desconocidos', () => {
    assert.deepEqual(UiPrefsPatchSchema.parse({ skin: { id: 'corp' } }), { skin: { id: 'corp' } });
    assert.deepEqual(UiPrefsPatchSchema.parse({ skin: { id: 'warm' } }), { skin: { id: 'warm' } });
    assert.deepEqual(UiPrefsPatchSchema.parse({ skin: { id: 'terra' } }), { skin: { id: 'terra' } });
    assert.throws(() => UiPrefsPatchSchema.parse({ skin: { id: 'neon' } }));
  });

  it('UiFileSchema conserva compatibilidad con ui.json antiguo sin skin y aisla valores corruptos', () => {
    const parsed = UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 240 } });
    assert.equal(parsed.skin.id, 'warm');

    const withTerra = UiFileSchema.parse({ version: 1, sidebar: { collapsed: false, width: 240 }, skin: { id: 'terra' } });
    assert.equal(withTerra.skin.id, 'terra');

    const broken = UiFileSchema.parse({ version: 1, sidebar: { collapsed: true, width: 320 }, skin: { id: 'invalid' } });
    assert.equal(broken.skin.id, 'warm');
    assert.deepEqual(broken.sidebar, { collapsed: true, width: 320 });

    assert.deepEqual(defaultUi().skin, { id: 'warm' });
  });

  it('resolveActiveSkin respeta precedencia de brand.lockedSkin sobre ui.skin', () => {
    assert.deepEqual(resolveActiveSkin(null), { skin: 'warm', locked: false });
    assert.deepEqual(resolveActiveSkin({ ui: { skin: { id: 'terra' } } } as AppState), { skin: 'terra', locked: false });
    assert.deepEqual(resolveActiveSkin({ ui: { skin: { id: 'terra' } }, brand: { name: 'Acme' } } as AppState), { skin: 'terra', locked: false });
    assert.deepEqual(resolveActiveSkin({ ui: { skin: { id: 'terra' } }, brand: { lockedSkin: 'corp' } } as AppState), { skin: 'corp', locked: true });
  });

  it('BrandConfigSchema valida campos seguros y rechaza scripts o CSS peligroso', () => {
    const safeSvg = '<svg viewBox="0 0 24 24" fill="none"><title>Acme &amp; Co</title><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="24" height="24" rx="6" fill="url(#g)"/><path d="M4 12h16" stroke="#111"/></svg>';
    const valid = {
      name: 'Acme Studio',
      logoSvg: safeSvg,
      lockedSkin: 'corp' as const,
      accent: '#1e40af',
      canvas: 'rgb(245, 245, 244)',
      chrome: 'rgba(255, 255, 255, 0.9)',
      surface: 'hsl(210, 20%, 98%)',
      ink: '#0f172a',
      radius: '8px',
    };
    assert.deepEqual(BrandConfigSchema.parse(valid), valid);

    for (const bad of [
      { name: '' },
      { name: 'a'.repeat(120) },
      { lockedSkin: 'neon' },
      { accent: 'red; position:fixed' },
      { accent: 'var(--evil)' },
      { canvas: 'url(https://evil.example)' },
      { radius: '8px; background:red' },
      { logoSvg: '<svg><script>alert(1)</script></svg>' },
      { logoSvg: '<svg onload="alert(1)"><circle cx="5" cy="5" r="4"/></svg>' },
      { logoSvg: '<svg><foreignObject><body>hi</body></foreignObject></svg>' },
      { logoSvg: '<svg><image href="https://evil.example/a.png"/></svg>' },
      { logoSvg: '<svg><style>@import url(https://evil.example)</style></svg>' },
      { logoSvg: '<svg><rect style="fill:#111"/></svg>' },
      { logoSvg: '<svg><rect style="fill:\\75rl(https://evil.example/track)"/></svg>' },
      { logoSvg: '<svg><rect fill="&#117;rl(https://evil.example/track)"/></svg>' },
      { logoSvg: '<svg><rect fill="&#x75;rl(https://evil.example/track)"/></svg>' },
      { logoSvg: '<svg><rect fill="&colon;url(https://evil.example/track)"/></svg>' },
      { logoSvg: '<svg><path fill="url(https://evil.example/#x)"/></svg>' },
      { logoSvg: '<svg></svg><script>alert(1)</script>' },
      { logoSvg: '<!DOCTYPE svg><svg><rect/></svg>' },
    ]) {
      assert.equal(BrandConfigSchema.safeParse(bad).success, false, `should reject ${JSON.stringify(bad)}`);
    }

    assert.equal(parseBrandConfig(undefined), undefined);
    assert.equal(parseBrandConfig('{not-json'), undefined);
    assert.equal(parseBrandConfig(JSON.stringify({ logoSvg: '<svg><script>x</script></svg>' })), undefined);
    assert.deepEqual(parseBrandConfig(JSON.stringify({ name: 'Acme', lockedSkin: 'corp' })), { name: 'Acme', lockedSkin: 'corp' });
  });

  it('POST /api/ui persiste skin y GET /api/state expone brand; lockedSkin rechaza cambios con 403', async () => {
    const { dir, cleanup } = await tempDir();
    const webRoot = join(dir, 'dist');
    await mkdir(webRoot);
    await writeFile(join(webRoot, 'app.js'), '');

    const login = async (base: string, token: string) => {
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      return { 'x-battuta-session': session, 'content-type': 'application/json' };
    };

    const app1 = await createApp({ env: { BATTUTA_HOME: join(dir, 'home1'), CLAUDE_CONFIG_DIR: join(dir, 'claude1'), PATH: process.env.PATH }, port: 0, webRoot, engine: new FakeEngine() });
    try {
      const base = `http://127.0.0.1:${app1.port}`;
      const h = await login(base, app1.token);

      const s0 = (await (await fetch(`${base}/api/state`, { headers: h })).json()) as { ui: { skin?: { id: string } }; brand?: unknown };
      assert.deepEqual(s0.ui.skin, { id: 'warm' });
      assert.equal('brand' in s0, false);

      const postRes = await fetch(`${base}/api/ui`, { method: 'POST', headers: h, body: JSON.stringify({ skin: { id: 'terra' } }) });
      assert.equal(postRes.status, 204);

      const onDisk = JSON.parse(await readFile(join(dir, 'home1', 'ui.json'), 'utf8')) as { skin: { id: string } };
      assert.deepEqual(onDisk.skin, { id: 'terra' });

      const s1 = (await (await fetch(`${base}/api/state`, { headers: h })).json()) as { ui: { skin?: { id: string } } };
      assert.deepEqual(s1.ui.skin, { id: 'terra' });
    } finally {
      await app1.close();
    }

    const brandJson = JSON.stringify({ name: 'Corp Brand', lockedSkin: 'corp', accent: '#0f766e' });
    const app2 = await createApp({ env: { BATTUTA_HOME: join(dir, 'home2'), CLAUDE_CONFIG_DIR: join(dir, 'claude2'), PATH: process.env.PATH, BATTUTA_BRAND_JSON: brandJson }, port: 0, webRoot, engine: new FakeEngine() });
    try {
      const base = `http://127.0.0.1:${app2.port}`;
      const h = await login(base, app2.token);

      const s0 = (await (await fetch(`${base}/api/state`, { headers: h })).json()) as { brand?: { name?: string; lockedSkin?: string; accent?: string } };
      assert.deepEqual(s0.brand, { name: 'Corp Brand', lockedSkin: 'corp', accent: '#0f766e' });

      const lockedRes = await fetch(`${base}/api/ui`, { method: 'POST', headers: h, body: JSON.stringify({ skin: { id: 'terra' } }) });
      assert.equal(lockedRes.status, 403);
    } finally {
      await app2.close();
    }

    const app3 = await createApp({ env: { BATTUTA_HOME: join(dir, 'home3'), CLAUDE_CONFIG_DIR: join(dir, 'claude3'), PATH: process.env.PATH, BATTUTA_BRAND_JSON: '{"logoSvg":"<svg><script>alert(1)</script></svg>"}' }, port: 0, webRoot, engine: new FakeEngine() });
    try {
      const base = `http://127.0.0.1:${app3.port}`;
      const h = await login(base, app3.token);
      const s0 = (await (await fetch(`${base}/api/state`, { headers: h })).json()) as { brand?: unknown };
      assert.equal('brand' in s0, false);
    } finally {
      await app3.close();
      await cleanup();
    }
  });
});
