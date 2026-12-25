import { MODULES, listed } from '../../../src/shared/modules.ts';
import { ASSISTANT_NAMES } from '../../../src/shared/assistants.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { appState, t } from '../store.ts';
import { isOn, technicalOn } from '../modules.ts';
import { canClose } from '../close.ts';
import { release } from '../release.ts';
import { selfUpdate } from '../self-update.ts';
import { tryOffered } from '../components/TryOpencode.tsx';
import { resolveActiveSkin } from '../ui-prefs.ts';
import { rankOf, type Said } from './settings-match.ts';
import { PAGES, SECTIONS, isShown, sectionEntry, type Section } from './settings-sections.ts';

/**
 * Every option of Ajustes by the name it has on its page, for its search. A new option goes here with
 * its page: test/web-settings-options.test.ts refuses one that the search does not find.
 */
interface Option {
  /** The text of its label on the page; what is searched and shown. */
  label: Key;
  /** Its text on the page when it is not the label (a name with something else in it). */
  find?: Key;
  /** What to go to when it is not drawn yet (a form still closed), the first that is there. */
  near?: Key | readonly Key[];
  /** Only when it is offered. */
  when?: () => boolean;
  /** Its description on the page, what it can be set to, and other words people use for it. */
  about?: Key;
  values?: readonly Key[];
  words?: Key;
}

const o = (label: Key, more: Omit<Option, 'label'> = {}): Option => ({ label, ...more });
/** The options of an account's form: with one account it opens on it (SettingsMail), and else its button. */
const inAccount = (label: Key, more: Omit<Option, 'label'> = {}): Option => ({ label, near: ['settingsMail.editAccount', 'settingsMail.setPassword', 'settingsMail.addAccount'], ...more });
const accountOptions: readonly Option[] = [
  inAccount('settingsMail.address'), inAccount('settingsMail.user'), inAccount('settingsMail.password'), inAccount('settingsMail.provider', { words: 'settings.words.mailAccount' }),
  ...(['settingsMail.imapHost', 'settingsMail.port', 'settingsMail.security', 'settingsMail.smtpHost', 'settingsMail.smtpPort', 'settingsMail.smtpSecurity', 'settingsMail.authserv'] as const).map((k) => inAccount(k)),
  inAccount('settingsMail.aliases', { about: 'settingsMail.aliasesHint' }), inAccount('settingsMail.keepImported'), inAccount('settingsMail.ms.clientId'), inAccount('settingsMail.ms.tenant'),
];
/** Whether an option is one of an account's own, so its form has to be open to see it. */
export const isAccountOption = (id: string | null): boolean => accountOptions.some((x) => x.label === id);

const OPTIONS: Partial<Record<Section, readonly Option[]>> = {
  providers: [
    o('settings.assistantHow', { near: 'settings.assistantTurnOn', words: 'settings.words.signIn' }), o('settings.assistantModels', { near: 'settings.assistantTurnOn' }), o('settings.entryKey'), o('settings.entryAccount', { words: 'settings.words.signIn' }),
    o('settings.freeModels', { near: 'settings.assistantTurnOn', about: 'settings.freeModelsHint' }),
    o('tryOpencode.title', { when: tryOffered }),
  ],
  models: [o('settings.defaultModel'), o('settings.defaultEffort'), o('effortPicker.ultracode', { near: 'settings.defaultEffort' })],
  providerKeys: [o('settings.providerKey', { near: 'settings.addProvider' }), o('settings.addProvider'), o('settings.providerGetKey', { near: 'settings.addProvider' })],
  mail: [
    o('settingsMail.accounts', { about: 'settingsMail.accountsHint' }), o('settingsMail.addAccount', { words: 'settings.words.mailAccount' }),
    o('settingsMail.noticesOption', { find: 'settingsMail.noticesOf', near: 'settingsMail.accounts', about: 'settingsMail.noticesHint', words: 'settings.words.notifications' }),
    o('settingsMail.signature.title', { near: 'settingsMail.accounts', about: 'settingsMail.signature.intro' }),
    o('settingsMail.classification'), o('settingsMail.model', { about: 'settingsMail.modelHint' }), o('settingsMail.criteria'),
    o('settingsMail.reply.title'), o('settingsMail.reply.model', { about: 'settingsMail.reply.modelHint' }), o('settingsMail.reply.instructions'), o('settingsMail.reply.auto', { about: 'settingsMail.reply.autoHint' }),
    ...accountOptions,
  ],
  connectors: [o('connectors.searchLabel', { about: 'connectors.catalogIntro' }), o('connectors.addOther', { when: technicalOn }), o('connectors.bring', { when: technicalOn })],
  appearance: [
    o('status.theme', { values: ['status.themes.light', 'status.themes.dark', 'status.themes.system'], words: 'settings.words.theme' }),
    o('design.skinLabel', { when: () => !resolveActiveSkin(appState.value).locked, values: ['design.skins.warm', 'design.skins.corp', 'design.skins.terra'], words: 'settings.words.skin' }),
    o('settings.languageOption', { find: 'status.language' }), o('install.label', { words: 'settings.words.app' }),
  ],
  devTools: [o('settings.devToolsSwitch', { about: 'settings.devToolsHint' })],
  permissions: [o('settings.permissionsDefault'), o('settings.alwaysTitle')],
  trust: [o('folderTrust.settingsFoldersTitle', { when: () => isOn('vcs') }), o('folderTrust.settingsReposTitle', { when: () => isOn('vcs') })],
  backup: [o('backup.where', { about: 'backup.chooseIntro' }), o('backup.password'), o('backup.daily'), o('backup.runNow'), o('restore.title', { about: 'restore.intro' })],
  server: [
    o('server.passkeys', { about: 'server.passkeysIntro' }), o('server.addPasskey', { near: 'server.passkeys' }), o('server.sessions', { about: 'server.sessionsIntro' }), o('server.signOutEverywhere'),
    o('server.programs', { about: 'server.programsIntro' }), o('server.gitAuthor', { about: 'server.gitAuthorIntro' }),
  ],
  modules: [
    o('modules.profileLabel'), o('modules.restartFrom'), o('modules.appsTitle', { words: 'settings.words.app' }), o('modules.install', { near: 'modules.appsTitle', words: 'settings.words.app' }),
    o('modules.appUpdate', { near: 'modules.appsTitle', words: 'settings.words.appUpdate' }), o('modules.appUninstall', { near: 'modules.appsTitle', words: 'settings.words.appUninstall' }),
  ],
  appearanceMore: [o('settings.recentsLabel', { about: 'settings.recentsHint' }), o('design.menu')],
  shortcuts: [o('shortcuts.letters')],
  levels: [
    o('levels.nameLabel'), o('levels.phraseLabel'), o('levels.model'), o('levels.effort', { near: 'levels.model' }), o('levels.assistants'), o('levels.reservesAndPermissions'), o('levels.permissions'), o('levels.reserves'),
    o('levels.suggestions', { near: 'levels.reserves' }), o('levels.familiesTitle'), o('levels.types'),
    o('levels.type.session'), o('levels.type.proposal'), o('levels.type.routine'), o('levels.type.recipe'), o('levels.type.mailClassify'), o('levels.type.mailReply'),
  ],
  modelsMore: [o('settings.favorites', { about: 'settings.favoritesHint' }), o('settings.contextLimit', { words: 'settings.words.limit' })],
  providersMore: [
    o('settings.providerUrl', { near: 'settings.addByHand' }), o('settings.providerModels', { near: 'settings.addByHand', about: 'settings.providerModelsHint' }), o('settings.providerFast', { near: 'settings.addByHand', about: 'settings.providerFastHint' }),
    o('settings.otherProvider'), o('settings.otherProviderOpenAi', { near: 'settings.addByHand' }),
  ],
  coordination: [
    o('settings.capLabel', { about: 'settings.capHint', words: 'settings.words.limit' }), o('team.settings.defaultOn', { about: 'team.settings.defaultOnHint' }), o('team.settings.children', { about: 'team.settings.childrenHint' }),
    o('team.settings.open', { about: 'team.settings.openHint' }), o('team.settings.depth', { about: 'team.settings.depthHint' }),
  ],
  mailRules: [
    o('settingsMail.serviceToModel', { about: 'settingsMail.serviceToModelHint' }), o('settingsMail.ask', { values: ['settingsMail.askLittle', 'settingsMail.askNormal', 'settingsMail.askMuch'] }), o('settingsMail.reviewDays', { about: 'settingsMail.reviewDaysHint' }),
    o('settingsMail.ruleAuto'), o('settingsMail.ruleSpam'), o('settingsMail.ruleAuth'), o('settingsMail.ruleSelf'), o('settingsMail.ruleBlocked'), o('settingsMail.ruleWritten', { about: 'settingsMail.ruleWrittenHint' }),
    o('settingsMail.blocked', { about: 'settingsMail.blockedHint', words: 'settings.words.block' }), o('settingsMail.corrections'), o('settingsMail.rulesHelpTitle'),
  ],
  mailTags: [o('settingsMail.tagNew'), o('settingsMail.tagColor')],
  mailFilters: [o('settingsMail.filters.add', { about: 'settingsMail.filters.hint' })],
  mailLimits: [
    o('settingsMail.budget', { about: 'settingsMail.budgetHint', words: 'settings.words.limit' }), o('settingsMail.reply.tokens', { about: 'settingsMail.reply.tokensHint', words: 'settings.words.limit' }),
    o('settingsMail.reply.perSender'), o('settingsMail.reply.burst', { about: 'settingsMail.reply.burstHint' }), o('settingsMail.reply.saveSent', { about: 'settingsMail.reply.saveSentHint' }),
    o('settingsMail.limitAccounts', { about: 'settingsMail.limitAccountsHint' }), o('settingsMail.limitFolders', { about: 'settingsMail.limitFoldersHint' }), o('settingsMail.limitPerFolder', { about: 'settingsMail.limitPerFolderHint' }),
    o('settingsMail.limitBodyDays', { about: 'settingsMail.limitBodyDaysHint' }), o('settingsMail.foldersTitle'),
  ],
  network: [o('settingsNetwork.connectors', { about: 'settingsNetwork.connectorsHint' }), o('settingsNetwork.flows', { about: 'settingsNetwork.flowsHint' })],
  permissionsMore: [o('settings.allowBypass', { about: 'settings.allowBypassHint' }), o('settings.trustComputer', { about: 'settings.trustComputerHint' })],
  history: [o('history.settingsDays')],
  backupMore: [o('backup.time'), o('backup.keepDaily'), o('backup.keepWeekly'), o('backup.review', { about: 'backup.reviewHint' })],
  cleanup: [o('settings.showLog')],
  folders: [o('status.cloneDir', { when: () => isOn('vcs'), about: 'settings.cloneDirHint' }), o('status.dataDir', { about: 'settings.dataDirHint' })],
  connectedFolders: [o('settings.connectedFoldersRemote', { near: 'settings.connectedFoldersInstall' })],
  tracing: [o('settingsTracing.on', { about: 'settingsTracing.onHint' }), o('settingsTracing.url'), o('settingsTracing.headers'), o('settingsTracing.addHeader'), o('settingsTracing.text', { about: 'settingsTracing.textHint' })],
  about: [
    o('selfUpdate.title', { when: () => !!selfUpdate.value?.enabled || appState.value?.capabilities?.install === 'app', words: 'settings.words.version' }),
    o('release.title', { when: () => !!release.value?.mode, words: 'settings.words.version' }),
    o('settings.sourceCode'), o('close.button', { when: canClose, words: 'settings.words.close' }),
  ],
};

/** What each section says of itself besides its name and its line in «Avanzado». */
const OF_SECTION: Partial<Record<Section, Pick<Option, 'about' | 'values' | 'words'>>> = {
  providers: { words: 'settings.words.assistants' },
  models: { about: 'settings.modelsIntro' },
  providerKeys: { words: 'settings.words.connect' },
  mail: { words: 'settings.words.mail', about: 'settingsMail.intro' },
  connectors: { words: 'settings.words.connect', about: 'connectors.intro' },
  appearance: { words: 'settings.words.look' },
  notifications: { words: 'settings.words.notifications', about: 'settings.notifyWhat', values: ['settings.notifyOn', 'settings.notifyOff'] },
  devTools: { words: 'settings.words.onOff' },
  permissions: { about: 'settings.permissionsIntro' },
  backup: { words: 'settings.words.backup', about: 'backup.intro' },
  trash: { words: 'settings.words.trash' },
  server: { words: 'settings.words.signIn' },
  modules: { words: 'settings.words.onOff' },
  shortcuts: { words: 'settings.words.keyboard' },
  levels: { about: 'levels.intro' },
  mailLimits: { words: 'settings.words.limit' },
  mailRules: { words: 'settings.words.block' },
  backupMore: { words: 'settings.words.backup' },
  history: { about: 'history.intro' },
  cleanup: { words: 'settings.words.trash' },
  connectedFolders: { words: 'settings.words.connect', about: 'settings.connectedFoldersIntro' },
  about: { words: 'settings.words.version' },
  demo: { about: 'projects.demo.lead' },
};

/** An option as the search shows it. */
export interface FoundOption { id: string; section: Section; name: string }

/** What the address asks to go to on a page: the texts to look for, in order. */
export interface OptionTarget { texts: string[] }

/** A label's text up to its first gap («Avisos de {name}» → «Avisos de»). */
const fixedPart = (key: Key): string => t.value(key).split('{')[0]!.trim();
const list = <X,>(x: X | readonly X[] | undefined): readonly X[] => (x === undefined ? [] : Array.isArray(x) ? x as readonly X[] : [x as X]);

/** Every option on offer now: the sections by their title, the options of each, and each module and application by its name. */
function index(): (FoundOption & { said: Said })[] {
  const tr = t.value;
  const out: (FoundOption & { said: Said })[] = [];
  const pageOf = (s: (typeof SECTIONS)[number]) => tr(PAGES.find((p) => p.id === s.page)!.label);
  for (const s of SECTIONS) {
    if (!isShown(s) || s.id === 'advanced') continue;
    const add = (id: string, name: string, more: Pick<Option, 'about' | 'values' | 'words'> & { text?: string } = {}) => {
      const own = id === s.id;
      out.push({ id, section: s.id, name, said: {
        name, words: [...(more.values ?? []), ...list(more.words)].map((k) => tr(k)).join(' '),
        about: [...list(more.about).map((k) => tr(k)), ...(own && s.hint ? [tr(s.hint)] : []), more.text ?? ''].join(' '),
        // A page's name brings its sections; the options of each, only with something of their own.
        page: `${pageOf(s)} ${s.theme ? tr(PAGES.find((p) => p.id === s.theme)!.label) : ''} ${own ? '' : tr(s.label)}`, own,
      } });
    };
    add(s.id, tr(s.label), OF_SECTION[s.id]);
    if (s.id === 'providers') for (const name of Object.values(ASSISTANT_NAMES)) add(name, name, { words: 'settings.words.assistants' });
    for (const x of OPTIONS[s.id] ?? []) if (!x.when || x.when()) add(x.label, tr(x.label), x);
    if (s.id !== 'modules') continue;
    // The ones always on have no switch to go to.
    for (const m of MODULES.filter((x) => listed(x) && x.category !== 'core')) add(`modules.name.${m.id}`, tr(`modules.name.${m.id}` as Key), { about: `modules.desc.${m.id}` as Key });
    const lang = appState.value?.lang === 'en' ? 'en' : 'es';
    for (const a of appState.value?.apps?.installed ?? []) add(`app:${a.id}`, a.names[lang], { text: a.descriptions?.[lang] ?? '' });
  }
  return out;
}

export const settingsOptions = (): FoundOption[] => index().map(({ id, section, name }) => ({ id, section, name }));

/** The options that have to do with every word typed, the closest first. */
export const searchOptions = (query: string): FoundOption[] => index()
  .flatMap(({ said, ...x }) => { const rank = rankOf(said, query); return rank === null ? [] : [{ x, rank }]; })
  .sort((a, b) => a.rank - b.rank).map(({ x }) => x);

/** The address that opens an option's page on it; a section's own is its page. */
export const optionHref = (x: FoundOption): string => `#/settings/${x.section}${x.id === x.section ? '' : `?option=${encodeURIComponent(x.id)}`}`;

/** What to look for on a section's page for `?option=`; null for one it does not have. */
export function optionTarget(section: Section, id: string): OptionTarget | null {
  const found = settingsOptions().find((x) => x.section === section && x.id === id);
  if (!found) return null;
  const option = OPTIONS[section]?.find((x) => x.label === id);
  return { texts: [option?.find ? fixedPart(option.find) : found.name, ...list(option?.near).map((k) => t.value(k))] };
}

/** Where what was found is: its page of the menu (or «Avanzado») and, for an option, its section there. */
export function placeOf(x: FoundOption): string {
  const entry = sectionEntry(x.section);
  const page = t.value(PAGES.find((p) => p.id === entry.page)!.label);
  const own = t.value(entry.label);
  return x.id === x.section || page === own ? page : `${page} › ${own}`;
}
