import { MODULES } from '../../src/shared/modules.ts';
import { EMPTY_STATE_ROUTES, LEVELS_VIEW, stateOf, type Routes } from '../web-dom.ts';
import type { AppState, ProviderView } from '../../src/shared/api.ts';
import type { MailSettingsView } from '../../src/shared/mail.ts';
import { CATALOG } from '../../src/mcp/catalog.ts';

/**
 * Ajustes with something in every section (made-up accounts, providers, rules, copies…), so that every
 * control it can offer is drawn; and what a section offers, read from the page as a person finds it.
 */

export const MAIL: MailSettingsView = {
  state: 'on',
  secretsReadOnly: false,
  accounts: [{
    id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'gmail',
    imap: { host: 'imap.gmail.com', port: 993, tls: 'implicit' }, hiddenFolders: [], keepImported: 5_000,
    folderCatalog: [
      { account: 'a1', name: 'INBOX', display: 'INBOX', role: 'inbox', parent: null, depth: 0, selectable: true, synced: true, unread: 0 },
      { account: 'a1', name: 'Clientes', display: 'Clientes', role: null, parent: null, depth: 0, selectable: true, synced: true, unread: 0 },
    ],
    aliases: ['ventas@example.com'], signatures: {}, password: 'present', status: { state: 'idle', at: 1 },
  }],
  limits: { accounts: 20, folders: 200, perFolder: 1_000, bodyDays: 30 },
  rules: { auto: true, spam: true, auth: true, blocked: true, self: true, serviceToModel: true, written: true, blockedSenders: [{ value: '@spam.example', kind: 'domain' }] },
  corrections: [{ value: 'no-reply@example.com', important: true }],
  criteria: 'Facturas y clientes.',
  classify: { model: 'claude/opus', budget: { maxTokens: 120_000, maxUsd: null }, ask: 'normal', reviewDays: 14 },
  classifyError: null,
  signIn: { redirectUrl: 'http://localhost/api/connectors/callback', server: false },
  reply: { model: 'claude/opus', instructions: 'Breve.', burstSeconds: 15, perSenderPerHour: 10, maxTokens: 200_000, auto: true, saveSent: true },
};

const provider = (o: Partial<ProviderView> & { id: string; name: string }): ProviderView => ({
  preset: o.id, baseUrl: 'https://api.example', fastModel: null, models: [], needsKey: true, keyHint: null, flatRate: false, keyUrl: null, assistants: ['claude-code', 'opencode'], ...o,
});
export const PROVIDERS: ProviderView[] = [
  provider({ id: 'deepseek', name: 'DeepSeek', keyHint: 'ab12', keyUrl: 'https://platform.example/keys', models: ['deepseek-chat'] }),
  provider({ id: 'openai', name: 'OpenAI', assistants: ['opencode'] }),
  provider({ id: 'casa', name: 'Casa', preset: 'custom-openai', keyOptional: true, needsKey: false, assistants: ['opencode'] }),
];

export const DEFAULTS = {
  model: 'claude/opus', effort: 'high', ultracode: false, permissionMode: 'default', allowBypass: false,
  favorites: ['claude/opus'], levels: LEVELS_VIEW, contextLimit: null,
};

const DAY = 86_400_000;
export const settingsRoutes = (): Routes => ({
  ...EMPTY_STATE_ROUTES,
  'GET /api/defaults': DEFAULTS,
  'GET /api/catalog': { models: [{ value: 'opus', displayName: 'Opus 5.5', description: '', efforts: ['low', 'high', 'xhigh'], auto: true }], account: null },
  'GET /api/providers': { providers: PROVIDERS, presets: [{ id: 'openrouter', name: 'OpenRouter', assistants: ['claude-code', 'opencode'] }], byHand: ['custom', 'custom-openai'] },
  'GET /api/providers/*': [],
  'GET /api/assistants/opencode/models': { list: { at: 1, models: [{ value: 'big-pickle', name: 'Big Pickle' }] } },
  'GET /api/settings/opencode': { opencode: { on: true, allowed: true, why: 'allowed' }, program: { state: 'ready', version: '2.3.0' }, running: 0, sizes: null, freeModels: { on: true, allowed: true, why: 'allowed' } },
  'GET /api/settings/claude-code': { claudeCode: { on: true, chosen: true, forced: false }, impact: { working: 0, waiting: 0, tasks: 0, crons: 0, routines: 0 }, problem: null },
  'GET /api/settings/general': { language: 'es', theme: 'light', cloneDir: '/w/Projects', dataDir: '/w/data', autostart: false, administers: true, allowPrivateNetworks: false, flowsPrivateNetworks: false, coordinatorCap: 30 },
  'GET /api/settings/team': { defaultOn: false, childrenPerSession: 3, openChildren: 6, depth: 2 },
  'GET /api/permissions/trust': { on: false },
  'GET /api/settings/tracing': { administers: true, on: true, url: 'https://trazas.example/v1/traces', text: false, headers: [{ name: 'authorization', hint: 'ab12' }], last: null, secretsReadOnly: false },
  'GET /api/permissions': [
    { id: 'r1', rule: 'Bash(npm test:*)', projectPath: '/w/demo', createdAt: 1, assistant: 'claude-code' },
    { id: 'r2', rule: 'WebSearch', projectPath: '/w/otro', createdAt: 2, assistant: 'claude-code' },
  ],
  'GET /api/folder-trust/list': { folders: [{ folder: '/w/demo', trusted: true, at: 1, files: [] }, { folder: '/w/ajeno', trusted: false, at: 1, files: [] }], repos: [{ repo: 'k1', folder: '/w/repo', trusted: true, at: 1 }], review: [] },
  'GET /api/trash': [{ id: 't1', kind: 'session', name: 'Sesión borrada', expires: 7 * DAY, taken: false, outside: false }, { id: 't2', kind: 'file', name: 'informe.md', expires: 7 * DAY, taken: true, outside: false }],
  'GET /api/history': { days: 90, bytes: 1_000, complete: true, folders: [] },
  'GET /api/backup': { onServer: false, folder: '/w/copias', folderIsData: false, passwordSaved: true, passwordFromVariable: false, daily: true, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4, running: false, waiting: false, last: null, big: false, storeBackups: 'core', parts: [], copies: [{ name: 'c1.btb', size: 10, at: 1 }] },
  'GET /api/backup/restore': { phase: 'idle', done: null },
  'GET /api/cleanup': { mode: 'test', log: [] },
  'GET /api/connectors': { catalog: CATALOG, connectors: [], enclosure: { available: true, kind: 'sandbox-exec', coverage: { reads: true, writes: true, network: true } } },
  'GET /api/server': { packages: ['ripgrep'], status: null, container: true, busy: false, gitAuthor: { name: 'Ana', email: 'ana@example.com' } },
  'GET /api/passkeys': [{ id: 'p1', name: 'Mac', createdAt: 1, lastUsedAt: null }],
  'GET /api/passkeys/available': { enabled: true, signOutAll: true },
  'GET /api/mail/settings': MAIL,
  'GET /api/mail/tags': { tags: [{ id: 'g1', name: 'Factura', color: 'accent' }] },
  'GET /api/mail/filters': { filters: [{ id: 'f1', name: 'Boletines', enabled: true, account: null, condition: { from: 'news@example.com' }, actions: [{ kind: 'archive' }], createdAt: 1, lastRunAt: 0, lastRunCount: 0, warning: null }] },
  'GET /api/folders': { rclone: { ok: true }, connections: [{ id: 'd1', name: 'Clientes', remote: 'gdrive:Clientes' }] },
  'GET /api/demo-project': { offer: 'answered', state: 'none', path: '/w/demo', projectId: null, sessions: 0, working: 0, routines: 0 },
  'GET /api/release': { mode: null, enabled: false },
  'POST /api/ui': undefined,
});

/** A profile's modules, as Módulos would leave them; `everything` adds the hidden one (Carpetas conectadas). */
export const modulesOf = (who: 'development' | 'office' | 'everything'): string[] =>
  MODULES.filter((m) => who === 'everything' || (!m.hidden && (m.category === 'core' || m.profiles[who]))).map((m) => m.id);

export const settingsState = (who: 'development' | 'office' | 'everything', over: Partial<AppState> = {}): AppState => stateOf({
  lang: 'es',
  capabilities: { openLocal: true, server: who === 'everything' },
  modules: { profile: who === 'office' ? 'office' : 'development', start: who === 'office' ? 'office' : 'development', on: modulesOf(who), ask: false },
  ready: ['claude-code', 'opencode'], blocked: false,
  claudeCode: { on: true, chosen: true, forced: false },
  opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true },
  startup: {
    code: 'ready', ready: true, block: false, warnings: [], engine: { source: 'path', path: '/bin/claude', version: '1', reference: '1', forced: false, needsShell: false },
    auth: { known: true, kind: 'account', method: 'account', provider: null }, claudeAuth: 'account', claudeKey: false, provider: null, server: false, secretsEnvOnly: false, terminal: true, limit: null,
  } as never,
  source: 'https://example.com/source',
  apps: {
    installed: [{ id: 'muestra', names: { es: 'Muestra', en: 'Sample' }, descriptions: { es: 'Una prueba', en: 'A test' }, state: 'ready', problem: null }], refused: [], missing: [], record: null,
    installs: { installable: true, copies: [{ id: 'muestra', source: '/w/muestra', copiedAt: '2026-12-01T00:00:00Z' }], pending: [], restart: null },
  },
  ...over,
});

/** Spaces collapsed, and a date (which follows the machine's zone and language) as «…». */
const squeeze = (s: string | null | undefined): string => (s ?? '').replace(/\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}.*$/, '…').replace(/\s+/g, ' ').trim();

/** A control's name, as a screen reader finds it. */
export function nameOf(el: Element): string {
  const by = el.getAttribute('aria-labelledby');
  if (by) return squeeze(by.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '').join(' '));
  const label = el.getAttribute('aria-label');
  if (label) return squeeze(label);
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
    const own = el.id ? el.ownerDocument.querySelector(`label[for="${el.id}"]`) : null;
    const around = own ?? el.closest('label');
    if (around) { const copy = around.cloneNode(true) as Element; for (const x of copy.querySelectorAll('select, textarea, .meta')) x.remove(); return squeeze(copy.textContent); }
    return squeeze(el.getAttribute('placeholder'));
  }
  return squeeze(el.textContent);
}

const kindOf = (el: Element): string => {
  const role = el.getAttribute('role');
  if (role && role !== 'button') return role;
  if (el.tagName === 'INPUT') return el.getAttribute('type') ?? 'text';
  return el.tagName.toLowerCase();
};

/** What a person can press, write or choose under `root`: «kind: name», once each. */
export const controlsIn = (root: ParentNode): string[] => [...new Set(
  [...root.querySelectorAll('input, select, textarea, button, a[href], summary, [contenteditable="true"]')].map((el) => {
    const group = el.getAttribute('role') === 'radio' ? el.closest('[role="radiogroup"]') : null;
    return `${kindOf(el)}: ${group ? `${nameOf(group)} › ` : ''}${nameOf(el)}`;
  }),
)].sort();
