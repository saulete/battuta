import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import { dictionaries } from '../src/shared/i18n/t.ts';
import type { StartupView } from '../src/shared/api.ts';
import type { MailSettingsView } from '../src/shared/mail.ts';
import type { BackupView } from '../src/shared/api.ts';
import type { TracingView } from '../src/shared/tracing.ts';

/**
 * Errors that end in what to do (simplification plan, point 7): the sentence a person reads names no
 * file or variable; the technical detail stays, folded under it («Detalle técnico») or in Estado ›
 * Detalles técnicos, and what the old sentence allowed is still said.
 */

const { appState, t } = await import('../web/src/store.ts');
const { secretsLine } = await import('../web/src/screens/Status.tsx');
const { StartupNotice } = await import('../web/src/components/StartupNotice.tsx');
const { MailSettingsSection } = await import('../web/src/screens/SettingsMail.tsx');
const { render, h } = await import('preact');

/** The sentences a person reads; each named file, variable or inner name is in its fold instead. */
const PLAIN = [
  'settingsMail.secretsReadOnlyBody', 'settingsMail.unreadable', 'settingsMail.version',
  'connectors.why.envOnly', 'providers.error.secrets-env-only', 'providers.error.unsupported',
  'backup.passwordVariable', 'settingsTracing.secretsReadOnly', 'settingsTracing.error.secretsReadOnly',
  'status.secretsEnvOnly', 'status.secretsOldDone', 'status.secretsUnreadable', 'status.secretsBadMasterKey', 'status.secretsBadKeyFile',
  'startup.state.keyEnvOnly', 'startup.guide.envOnly', 'recipes.problem.schema-unreadable', 'engine.opencodeLauncherRef',
  ...Object.keys((dictionaries.es.shortQuestion as { error: Record<string, string> }).error).map((k) => `shortQuestion.error.${k}`),
];
const TECHNICAL = /BATTUTA_|\.json\b|\.key\b|base64|openssl|opaca|opaque|pregunta corta|short question|llamada corta|short call/i;

const lookup = (lang: 'es' | 'en', key: string): unknown =>
  key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dictionaries[lang]);

test('the plain sentences name no file, variable or inner name, in both languages', () => {
  for (const lang of ['es', 'en'] as const) {
    for (const key of PLAIN) {
      const s = lookup(lang, key);
      assert.equal(typeof s, 'string', `${lang}: ${key}`);
      assert.doesNotMatch(s as string, TECHNICAL, `${lang}: ${key}`);
    }
  }
});

test('what the old sentences allowed is still said, and the detail keeps the names', () => {
  for (const lang of ['es', 'en'] as const) {
    // With keys from variables only, the mail accounts already there can still be edited and removed.
    assert.match(String(lookup(lang, 'settingsMail.secretsReadOnlyBody')), lang === 'es' ? /editar y quitar/ : /edited and removed/);
    assert.match(String(lookup(lang, 'settingsMail.secretsReadOnlyDetail')), /BATTUTA_SECRETS=env/);
    // No key saved while the master key is wrong: a security fact, never folded away.
    assert.match(String(lookup(lang, 'status.secretsBadMasterKey')), lang === 'es' ? /no se guarda ninguna clave/ : /no key is saved/);
    assert.match(String(lookup(lang, 'status.secretsBadMasterKeyTech')), /32 bytes en base64|32 bytes in base64/);
    // Either way out of keys from variables only is still offered.
    assert.match(String(lookup(lang, 'startup.state.keyEnvOnly')), lang === 'es' ? /añada.*o que deje guardarlas/ : /add the missing one, or to allow saving/);
    assert.match(String(lookup(lang, 'startup.state.keyEnvOnlyDetail')), /BATTUTA_SECRET_\*/);
    assert.match(String(lookup(lang, 'backup.passwordVariableDetail')), /BATTUTA_SECRET_BACKUP_PASSWORD/);
    assert.match(String(lookup(lang, 'recipes.problemDetail.schema-unreadable')), /inputs\.schema\.json/);
    // A recipe that cannot be edited (included, or a project's) has another way out.
    assert.match(String(lookup(lang, 'recipes.problem.schema-unreadable')), lang === 'es' ? /haz tu copia o avisa a quien administra/ : /make your own copy or tell whoever administers/);
    // Backups are encrypted and restore everything: never the way out of one damaged file.
    assert.doesNotMatch(String(lookup(lang, 'settingsMail.unreadable')), /copia|backup/i);
    // The launcher's reference: why it was refused, what it was, and no «try again» that cannot help.
    const ref = String(lookup(lang, 'engine.opencodeLauncherRef'));
    assert.match(ref, lang === 'es' ? /para proteger las claves/ : /to keep keys safe/);
    assert.match(ref, lang === 'es' ? /una ruta o algo con forma de clave/ : /a path, or something shaped like a key/);
    assert.match(ref, lang === 'es' ? /Volver a probar no lo arregla/ : /Trying again does not fix it/);
    // Said in mail sorting and flow steps too, where there is no session to use it in.
    assert.match(String(lookup(lang, 'shortQuestion.error.unsupported')), lang === 'es' ? /elige otro modelo para esto/ : /choose another model for this/);
  }
});

test('Estado: a key store warning says what to do, and its variable or file goes to «Detalles técnicos»', () => {
  appState.value = stateOf({ lang: 'es' });
  const tr = t.value;
  for (const [detail, tech] of [['bad-master-key', /BATTUTA_SECRETS_KEY/], ['file-unreadable', /BATTUTA_SECRETS_KEY_OLD/], ['file-old-done', /BATTUTA_SECRETS_KEY_OLD/], ['bad-key-file', /secrets\.key/]] as const) {
    const line = secretsLine({ id: 'secrets', ok: false, required: false, version: '2', detail })!;
    assert.equal(line.tone, 'warn', detail);
    assert.doesNotMatch(line.detail, TECHNICAL, detail);
    assert.match(line.tech ?? '', tech, detail);
  }
  assert.equal(secretsLine({ id: 'secrets', ok: true, required: false, version: null, detail: 'file' })!.tech, undefined, 'a line already folded has nothing more');
  assert.ok(tr('status.secretsBadMasterKey'));
});

test('the start-up line with keys from variables only: plain, with the variables folded under it', async () => {
  appState.value = stateOf({ lang: 'es' });
  const view: StartupView = {
    code: 'key-env-only', ready: false, block: true, warnings: [],
    engine: { source: 'path', path: '/bin/claude', version: '1', reference: '1', forced: false, needsShell: false },
    auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'key', claudeKey: false,
    provider: null, server: true, secretsEnvOnly: true, terminal: true, limit: null,
  } as StartupView;
  const box = document.createElement('div');
  document.body.append(box);
  render(h(StartupNotice, { view, code: 'key-env-only', where: 'status' }), box);
  await settle();
  assert.doesNotMatch(text(box.querySelector('.startup-text')!), TECHNICAL);
  const fold = box.querySelector('details.startup-detail')!;
  assert.ok(fold, 'the detail is there');
  assert.equal(fold.hasAttribute('open'), false, 'folded');
  assert.match(text(fold.querySelector('pre')!), /BATTUTA_SECRETS=env/);
  render(null, box);
  box.remove();
});

const mailView = (o: Partial<MailSettingsView>): MailSettingsView => ({
  state: 'on', secretsReadOnly: false, accounts: [], limits: { accounts: 20, folders: 200, perFolder: 1_000, bodyDays: 30 },
  rules: { auto: true, spam: true, auth: true, blocked: true, self: true, serviceToModel: true, written: true, blockedSenders: [] },
  corrections: [], criteria: '', classify: { model: null, budget: { maxTokens: 200_000, maxUsd: null }, ask: 'normal', reviewDays: 14 },
  classifyError: null, signIn: { redirectUrl: 'http://localhost/api/connectors/callback', server: false },
  reply: { model: null, instructions: '', burstSeconds: 15, perSenderPerHour: 10, maxTokens: 200_000, auto: true, saveSent: true }, ...o,
} as MailSettingsView);

for (const state of ['unreadable', 'version'] as const) {
  test(`Ajustes › Correo with its settings ${state}: what to do, and the file under «Detalle técnico»`, async () => {
    appState.value = stateOf({ lang: 'es' });
    fakeServer({ 'GET /api/mail/settings': mailView({ state }) });
    const root = document.createElement('div');
    document.body.append(root);
    render(h(MailSettingsSection, {}), root);
    await until(() => !!root.querySelector('.error'), 'the error');
    const error = text(root.querySelector('.error')!);
    assert.doesNotMatch(error, TECHNICAL);
    assert.match(error, state === 'version' ? /de otra versión de Battuta, más nueva.*Actualiza Battuta/ : /Corrige su fichero o avisa a quien administra Battuta/);
    const fold = root.querySelector('details.tech-detail')!;
    assert.equal(text(fold.querySelector('summary')!), 'Detalle técnico');
    assert.equal(fold.hasAttribute('open'), false, 'folded');
    assert.match(text(fold), /mail\.json/);
    render(null, root);
    root.remove();
  });
}

test('Ajustes › Correo with keys from variables only: who sets the passwords, what can still be done, and why, folded', async () => {
  appState.value = stateOf({ lang: 'en' });
  fakeServer({ 'GET /api/mail/settings': mailView({ secretsReadOnly: true }) });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSettingsSection, {}), root);
  await until(() => !!root.querySelector('.mst-note'), 'the read-only notice');
  const note = root.querySelector('.mst-note')!;
  assert.match(text(note), /edited and removed/);
  assert.match(text(note.querySelector('details.tech-detail')!), /BATTUTA_SECRETS=env/);
  render(null, root);
  root.remove();
});

/** A folded «Detalle técnico» in `root`: closed, with its words, and the line above it plain. */
function folded(root: Element, detail: RegExp): void {
  const fold = root.querySelector('details.tech-detail')!;
  assert.ok(fold, 'the detail is there');
  assert.equal(fold.hasAttribute('open'), false, 'folded');
  assert.equal(text(fold.querySelector('summary')!), t.value('common.techDetail'));
  assert.match(text(fold.querySelector('pre')!), detail);
}

test('Copia de seguridad with its password from a variable: plain, with the variable folded', async () => {
  appState.value = stateOf({ lang: 'es' });
  const view: BackupView = {
    onServer: true, folder: '/copias', folderIsData: false, passwordSaved: false, passwordFromVariable: true,
    daily: false, hour: 3, minute: 0, keepDaily: 7, keepWeekly: 4, running: false, waiting: false, last: null,
    big: false, storeBackups: 'core', parts: ['data'],
  };
  fakeServer({ 'GET /api/backup': view });
  const { backupView } = await import('../web/src/backup.ts');
  const { BackupSection } = await import('../web/src/screens/BackupSettings.tsx');
  backupView.value = view;
  const root = document.createElement('div');
  document.body.append(root);
  render(h(BackupSection, {}), root);
  await settle();
  assert.ok(text(root).includes(t.value('backup.passwordVariable')));
  folded(root, /BATTUTA_SECRET_BACKUP_PASSWORD/);
  render(null, root);
  root.remove();
});

test('Trazas with keys from variables only: plain, with the variable folded', async () => {
  appState.value = stateOf({ lang: 'es' });
  const view: TracingView = { administers: true, on: true, url: 'http://127.0.0.1:5077/v1/traces', text: false, headers: [], last: null, secretsReadOnly: true };
  fakeServer({ 'GET /api/settings/tracing': view });
  const { TracingSection } = await import('../web/src/screens/SettingsTracing.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(TracingSection, {}), root);
  await until(() => !!root.querySelector('details.tech-detail'), 'the section');
  folded(root, /BATTUTA_SECRETS=env/);
  render(null, root);
  root.remove();
});

test('mail sorting that failed: what happened and what to do, with the server\'s code folded', async () => {
  const { ClassifyError } = await import('../web/src/screens/settings-mail-notes.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  for (const lang of ['es', 'en'] as const) {
    appState.value = stateOf({ lang });
    const tr = t.value;
    const cases: [string, string, RegExp][] = [
      // A sentence that already says what to do stays alone.
      ['no-model', tr('shortQuestion.error.no-model'), lang === 'es' ? /Elige uno/ : /Choose one/],
      ['provider: 529 overloaded', tr('shortQuestion.error.provider'), lang === 'es' ? /Prueba otra vez/ : /Try again/],
      // One that does not gets what to do.
      ['budget', `${tr('shortQuestion.error.budget')} ${tr('settingsMail.classifyErrorBudget')}`, lang === 'es' ? /Presupuesto diario/ : /Daily budget/],
      ['bad-answer', `${tr('shortQuestion.error.bad-answer')} ${tr('settingsMail.classifyErrorOther')}`, lang === 'es' ? /otro «Modelo»/ : /another “Model”/],
      // A code this page does not know is never shown as the sentence.
      ['weird-code', `${tr('settingsMail.classifyErrorUnknown')} ${tr('settingsMail.classifyErrorOther')}`, lang === 'es' ? /otro «Modelo»/ : /another “Model”/],
    ];
    for (const [error, said, next] of cases) {
      render(h(ClassifyError, { error }), root);
      await settle();
      const line = text(root.querySelector('.error')!);
      assert.equal(line, tr('settingsMail.classifyError', { why: said }), `${lang}: ${error}`);
      assert.match(line, next, `${lang}: ${error} ends in what to do`);
      // The server's words stay in the fold («budget» is also an English word of the sentence).
      if (error !== 'budget') assert.equal(line.includes(error.split(': ').pop()!), false, `${lang}: ${error}: no raw code in the sentence`);
      assert.equal(root.firstElementChild?.getAttribute('role'), 'alert');
      folded(root, new RegExp(error.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      render(null, root);
    }
  }
  root.remove();
});

test('the OpenCode launcher\'s failure says the same way out in both languages', () => {
  assert.match(String(lookup('es', 'engine.opencodeLauncherFailed')), /Prueba otra vez; si sigue, avisa a quien administra Battuta/);
  assert.match(String(lookup('en', 'engine.opencodeLauncherFailed')), /Try again; if it persists, tell whoever administers Battuta/);
});
