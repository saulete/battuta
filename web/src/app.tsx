import { ReleaseNotesDialog } from './components/ReleaseTurnCard.tsx';
import { useEffect, useRef, useState } from 'preact/hooks';
import { route, routeId, routeRest, appState, signedIn, t, go, openSession } from './store.ts';
import { localSignInAvailable, passkeyAvailable, redeemCode, signInWithPasskey, startLocalSignIn, waitLocalSignIn, type LocalSignInError } from './api.ts';
import { passwordAvailable } from './password-api.ts';
import { PasswordSignIn } from './components/PasswordSignIn.tsx';
import { codeFromPaste, reloadPage } from './paste-code.ts';
import type { Key } from '../../src/shared/i18n/t.ts';
import { LAYOUT } from './design/layout.ts';
import { DesignScreen } from './design/DesignScreen.tsx';
import { Button, Input, Page, Sheet, TooltipLayer } from './design/primitives.tsx';
import { Topbar } from './shell/Topbar.tsx';
import { NavRail } from './shell/NavRail.tsx';
import { railShownCollapsed, toggleRail } from './shell/rail-fold.ts';
import { MobileBar } from './shell/MobileBar.tsx';
import { ConnectionBar, LimitBar, UpdateBar, SelfUpdateBar, GateBar, ResumedBar, CloseResumeBar, SlowBar } from './components/ConnectionBar.tsx';
import { NewSessionScreen } from './screens/NewSessionScreen.tsx';
import { ProjectHome } from './screens/ProjectHome.tsx';
import { Projects } from './screens/Projects.tsx';
import { DeliverablesScreen } from './screens/DeliverablesScreen.tsx';
import { pageApp } from './app-kit/list.ts';
import { appName } from './app-kit/shown.ts';
import { MailScreen } from './screens/MailScreen.tsx';
import { TasksScreen } from './screens/TasksScreen.tsx';
import { AutomateScreen } from './screens/AutomateScreen.tsx';
import { InboxWorkspace } from './inbox/index.ts';
import { AllSessionsScreen } from './screens/AllSessionsScreen.tsx';
import { SessionsWorkspace } from './screens/SessionsWorkspace.tsx';
import { Settings } from './screens/Settings.tsx';
import { Search } from './screens/Search.tsx';
import { Usage } from './screens/Usage.tsx';
import { Palette, paletteMode, paletteOpen } from './components/Palette.tsx';
import { battutaClosed } from './close.ts';
import { Closed } from './screens/Closed.tsx';
import { RestartPrepDialog } from './components/RestartPrepDialog.tsx';
import { ToastBar } from './components/Toast.tsx';
import { ConfirmDialog } from './components/ConfirmDialog.tsx';
import { FolderTrustDialog, FolderTrustReview } from './components/FolderTrustDialog.tsx';

import { DeleteProjectDialog } from './components/ProjectActions.tsx';
import { FirstStart, ModuleOff } from './screens/Modules.tsx';
import { DemoOffer } from './screens/DemoOffer.tsx';
import { demoOfferShown } from './demo-project.ts';
import { FirstRun } from './screens/first-run/FirstRun.tsx';
import { SkipLink } from './components/SkipLink.tsx';
import { TryOpencodeDialog } from './components/TryOpencode.tsx';
import { firstTimeSpace, focusLaunch, noLanding } from './first-time.ts';
import { isOn, screenOff } from './modules.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { hasBlockingOverlay } from './list-keys.ts';

import { saveUiPrefs } from './ui-prefs.ts';

/** The whole page, inside its outermost boundary: what breaks outside a screen says so too (spec 4). */
export function Root() {
  return <ErrorBoundary whole resetKey={`${route.value}|${routeId.value ?? ''}|${routeRest.value ?? ''}`}><App /></ErrorBoundary>;
}

const FLUSH_ROUTES = new Set(['your-turn', 'sessions', 'session', 'outside', 'mail', 'deliverables', 'recipes', 'routines', 'flows', 'library']);

/** «Todas las sesiones» (`#/sessions/all`): a page of its own, that scrolls as any other. */
const allSessions = (): boolean => route.value === 'sessions' && routeId.value === 'all';

function Screen() {
  // Tests only: a screen the test asked to break, to prove a broken screen never blanks the app.
  // The list comes from createApp's option in code; a real Battuta never sends it.
  if (appState.value?.testFailScreens?.includes(route.value)) throw new Error(`test: the ${route.value} screen breaks on purpose`);
  // A screen of a module that is off says so, instead of an empty page.
  const off = screenOff(route.value);
  if (off) return <ModuleOff id={off} />;
  switch (route.value) {
    // Te toca is its list and its sheet; a session always lives in Sesiones, with its column
    // and «‹ Te toca» or the section it came from as its way back (issue 317).
    case 'your-turn': return <InboxWorkspace />;
    case 'sessions': return allSessions() ? <AllSessionsScreen /> : <SessionsWorkspace />;
    case 'session':
    case 'outside': return <SessionsWorkspace />;
    case 'new': return <NewSessionScreen />;
    case 'project': return <ProjectHome />;
    case 'projects': return <Projects />;
    case 'mail': return <MailScreen />;
    case 'deliverables': return <DeliverablesScreen />;
    case 'tasks': return <TasksScreen />;
    case 'recipes': return <AutomateScreen initialTab="recipes" />;
    case 'routines': return <AutomateScreen initialTab="routines" />;
    case 'flows': return <AutomateScreen initialTab="flows" />;
    case 'library': return <AutomateScreen initialTab="skills" />;
    case 'search': return <Search />;
    case 'usage': return <Usage />;
    case 'settings':
    case 'status': return <Settings />;
    case 'design': return <DesignScreen />;
    default: {
      // An app's screen (docs/spec.md, «Aplicaciones»); an address of an app this page lacks, Te toca.
      const app = pageApp(route.value);
      if (!app) return <InboxWorkspace />;
      if (!isOn(app.id)) return <ModuleOff id={app.id} name={appName(app)} />;
      const AppScreen = app.screen;
      return <AppScreen />;
    }
  }
}

function Locked() {
  const [passkey, setPasskey] = useState<Awaited<ReturnType<typeof passkeyAvailable>> | null>(null);
  const [password, setPassword] = useState<Awaited<ReturnType<typeof passwordAvailable>> | null>(null);
  const [note, setNote] = useState<Key | null>(null);
  // «Entrar en este equipo»: only when Battuta says this machine can show its question.
  const [local, setLocal] = useState(false);
  useEffect(() => {
    void passkeyAvailable().then(setPasskey);
    void passwordAvailable().then(setPassword);
    void localSignInAvailable().then(setLocal);
  }, []);
  const enter = async () => {
    setNote(null);
    const r = await signInWithPasskey();
    if (r === 'signed-in') location.reload();
    else if (r !== 'cancelled') setNote(r === 'too-many' ? 'locked.tooMany' : 'locked.passkeyFailed');
  };
  const server = !!passkey?.enabled;
  const passwordOn = !!password?.configured;
  // Only on this machine the server sends the full command (spec 4); anywhere else, the words of always.
  const command = passkey?.openCommand ?? null;
  const failed = signedIn.value === 'bad-code';
  const serverBody = passwordOn
    ? (failed ? 'locked.failedServerPassword' : 'locked.bodyServerPassword')
    : (failed ? 'locked.failedServer' : 'locked.bodyServer');
  const how = command ? (
    <>
      {failed && <p>{t.value('locked.failedLocal')}</p>}
      <p>{t.value(command.windows ? 'locked.bodyLocalWin' : 'locked.bodyLocal')}</p>
      <OpenCommandBox text={command.text} />
    </>
  ) : (
    <p>{t.value(server ? serverBody : passkey?.app ? (failed ? 'locked.failedApp' : 'locked.bodyApp') : (failed ? 'locked.failed' : 'locked.body'))}</p>
  );
  return (
    <main class="bt-gate-page locked">
      <Page width="narrow" title={t.value('locked.title')}>
        <Sheet>
          <div class="locked-body">
            {local && <LocalSignIn />}
            {passwordOn && <PasswordSignIn />}
            {server && passkey.registered > 0 && (
              <p><Button variant="primary" type="button" onClick={() => void enter()}>{t.value('locked.passkey')}</Button></p>
            )}
            {note && <p>{t.value(note)}</p>}
            {local ? (
              // With the button, the other ways go below, small; how to get the code (the command with
              // «Copiar» on this machine) folded, so nobody is nudged into typing commands in a terminal.
              // A failed link is still said in full.
              <section class="locked-other" aria-labelledby="locked-other-title">
                <h2 id="locked-other-title">{t.value('locked.otherTitle')}</h2>
                {failed ? how : <details><summary>{t.value('locked.otherHow')}</summary>{how}</details>}
                <PasteCode local={!!command} />
              </section>
            ) : (
              <>
                {how}
                <PasteCode local={!!command} />
              </>
            )}
          </div>
        </Sheet>
      </Page>
    </main>
  );
}

/**
 * The full `open --print` command with «Copiar» (spec 4). The page writes to the clipboard only when
 * the person presses the button and never reads it. Without a clipboard (refused, or an old
 * browser) the command is left selected and the page says how to copy it with the keyboard.
 */
function OpenCommandBox({ text }: { text: string }) {
  const [said, setSaid] = useState<{ key: Key; n: number } | null>(null);
  const code = useRef<HTMLElement>(null);
  /** A new node for each press, so a screen reader says it again. */
  const say = (key: Key) => setSaid((s) => ({ key, n: (s?.n ?? 0) + 1 }));
  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
      await navigator.clipboard.writeText(text);
      say('locked.copied');
    } catch {
      const sel = window.getSelection();
      if (code.current && sel) {
        const range = document.createRange();
        range.selectNodeContents(code.current);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      say('locked.copyFailed');
    }
  };
  return (
    <div class="locked-command">
      <div class="locked-command-row">
        <code ref={code} class="locked-command-text">{text}</code>
        <Button type="button" ariaLabel={t.value('locked.copyLabel')} onClick={() => void copy()}>{t.value('locked.copy')}</Button>
      </div>
      <p class="meta" role="status">{said && <span key={said.n}>{t.value(said.key)}</span>}</p>
    </div>
  );
}

const LOCAL_ERROR: Record<LocalSignInError, Key> = {
  denied: 'locked.localDenied', timeout: 'locked.localTimeout', busy: 'locked.localBusy', 'too-many': 'locked.localTooMany',
  unavailable: 'locked.localUnavailable', 'unknown-user': 'locked.localUnknownUser', 'not-local': 'locked.localNotLocal', failed: 'locked.localFailed',
};
/** Answers after which the button would not work again here: it goes, and the paste field stays. */
const LOCAL_GONE = new Set<LocalSignInError>(['unavailable', 'unknown-user', 'not-local']);

/**
 * «Entrar en este equipo» (spec 4): asks Battuta to show the system's question on this
 * machine's screen, with the four digits it shows here too, and waits for its answer. «Cancelar»
 * drops the wait, which closes the question. Each answer but «Permitir» is said, in an alert.
 */
function LocalSignIn() {
  const [waiting, setWaiting] = useState<{ digits: string; stop: AbortController } | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<{ key: Key; n: number } | null>(null);
  const busy = useRef(false);
  const askButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  /** The person pressed the button: from then on the focus may be moved. */
  const moved = useRef(false);
  const fail = (e: LocalSignInError) => {
    setError((x) => ({ key: LOCAL_ERROR[e], n: (x?.n ?? 0) + 1 }));
    if (LOCAL_GONE.has(e)) setGone(true);
  };
  const ask = async () => {
    if (busy.current) return;
    busy.current = true;
    moved.current = true;
    setError(null);
    try {
      const r = await startLocalSignIn();
      if ('error' in r) { fail(r.error); return; }
      const stop = new AbortController();
      setWaiting({ digits: r.digits, stop });
      const a = await waitLocalSignIn(r.id, stop.signal);
      setWaiting(null);
      if (a === 'signed-in') reloadPage();
      else if (a !== 'cancelled') fail(a);
    } finally {
      busy.current = false;
    }
  };
  // The keyboard's focus follows what is on screen (never moved on the first render): «Cancelar»
  // while waiting, the button again afterwards, or the paste field when the button goes.
  useEffect(() => {
    if (waiting) { cancelButton.current?.focus({ preventScroll: true }); return; }
    if (!moved.current) return;
    if (gone) document.getElementById('locked-paste-code')?.focus({ preventScroll: true });
    else askButton.current?.focus({ preventScroll: true });
  }, [waiting, gone]);
  return (
    <section class="locked-local">
      {waiting ? (
        <>
          <div role="status">
            <p>{t.value('locked.localWaiting')}</p>
            {/* Shown as one number, read digit by digit by a screen reader. */}
            <p class="locked-local-digits"><span aria-hidden="true">{waiting.digits}</span><span class="sr-only">{waiting.digits.split('').join(' ')}</span></p>
          </div>
          <Button ref={cancelButton} type="button" onClick={() => waiting.stop.abort()}>{t.value('locked.localCancel')}</Button>
        </>
      ) : !gone && (
        <>
          <Button ref={askButton} variant="primary" type="button" class="locked-local-go" onClick={() => void ask()}>{t.value('locked.localGo')}</Button>
          <p class="meta">{t.value('locked.localHint')}</p>
        </>
      )}
      {error && <p key={error.n} role="alert">{t.value(error.key)}</p>}
    </section>
  );
}

/** `spellcheck="false"` written as an attribute: a `false` value would drop it where the property is missing. */
const NO_SPELLCHECK = 'false' as unknown as boolean;

const PASTE_ERROR: Record<'not-code' | 'other-battuta' | 'bad-code' | 'people' | 'failed', Key> = {
  'not-code': 'locked.pasteInvalid', 'other-battuta': 'locked.pasteOther', 'bad-code': 'locked.pasteExpired', people: 'locked.pastePeople', failed: 'locked.pasteFailed',
};

/**
 * «Pegar código o enlace» (spec 4): for a window with no address bar (Safari's app, the iPhone's
 * home screen) or a server. Sent only when the person presses «Entrar»; the field starts empty,
 * nothing in the address fills it, and it is emptied after each try: the code is kept nowhere.
 */
function PasteCode({ local }: { local: boolean }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<{ key: Key; n: number } | null>(null);
  const busy = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  /** A new node for each try, so a screen reader says the same message again. */
  const fail = (key: Key) => setError((e) => ({ key, n: (e?.n ?? 0) + 1 }));
  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy.current) return;
    const pasted = codeFromPaste(value, location.origin);
    setValue('');
    field.current?.focus();
    if ('error' in pasted) { fail(PASTE_ERROR[pasted.error]); return; }
    setError(null);
    busy.current = true;
    const r = await redeemCode(pasted.code).finally(() => { busy.current = false; });
    if (r === 'signed-in') reloadPage();
    // On this machine the way to a new code is the command above, not a folder to look for.
    else fail(local && r === 'bad-code' ? 'locked.pasteExpiredLocal' : PASTE_ERROR[r]);
  };
  return (
    <form class="locked-paste" onSubmit={(e) => void submit(e)}>
      <label for="locked-paste-code">{t.value('locked.pasteLabel')}</label>
      <p class="meta" id="locked-paste-hint">{t.value(local ? 'locked.pasteHintLocal' : 'locked.pasteHint')}</p>
      <div class="locked-paste-row">
        <Input ref={field} id="locked-paste-code" type="text" value={value} autocomplete="off" spellcheck={NO_SPELLCHECK} autocorrect="off" autocapitalize="off"
          aria-describedby={error ? 'locked-paste-error locked-paste-hint' : 'locked-paste-hint'} onInput={(e) => setValue((e.target as HTMLInputElement).value)} />
        <Button variant="primary" type="submit">{t.value('locked.pasteGo')}</Button>
      </div>
      {error && <p key={error.n} id="locked-paste-error" role="alert">{t.value(error.key)}</p>}
    </form>
  );
}

export function App() {
  const firstTimeAsk = appState.value?.firstTime?.ask ?? false;
  const prepareAsk = appState.value?.prepare ?? false;
  const profileAsk = appState.value?.modules?.ask ?? false;
  const gated = signedIn.value === 'signed-out' || signedIn.value === 'bad-code' || !appState.value || battutaClosed.value || firstTimeAsk || prepareAsk || profileAsk || demoOfferShown(appState.value);
  const openGuide = () => {
    go('your-turn', undefined, undefined, { guide: '1' });
  };
  const openPalette = () => {
    paletteMode.value = 'all';
    paletteOpen.value = true;
  };
  useEffect(() => {
    if (gated) return;
    const onGuideKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.altKey || e.shiftKey) return;
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'j') return;
      if (hasBlockingOverlay()) return;
      e.preventDefault();
      openGuide();
    };
    window.addEventListener('keydown', onGuideKey);
    return () => window.removeEventListener('keydown', onGuideKey);
  }, [gated]);
  // The first time and (on a server) the profile question go in that order: once both are answered,
  // the page opens where «Empezar» said: the demo's minutes, or a project with its box ready. One
  // answered by the server alone (the order kept during a download) says it in its event.
  useEffect(() => {
    if (!appState.value || firstTimeAsk || prepareAsk || profileAsk) return;
    const told = appState.value.firstTime?.land;
    const l = firstTimeSpace.value ?? (told?.land ? { project: told.land, ...(told.session ? { session: told.session } : {}) } : null);
    if (!l) return;
    noLanding();
    if (l.session) { openSession(l.session, { tab: 'chat' }); return; }
    focusLaunch.value = l.project;
    go('project', l.project);
  }, [firstTimeAsk, prepareAsk, profileAsk]);
  if (signedIn.value === 'signed-out' || signedIn.value === 'bad-code') return <Locked />;
  if (!appState.value) return null;
  // Closed from a page: what happened and how to open it, not «reconectando».
  if (battutaClosed.value) return <><ToastBar /><Closed /></>;
  // A new install, first thing: the first time's one screen (also for an install from before still
  // waiting at its start-up step), then, on a server, the profile question. Each screen before the
  // shell draws the questions it asks (askConfirm), or they would wait unseen and open later.
  if (firstTimeAsk || prepareAsk) return <><ToastBar /><ConfirmDialog /><FirstRun /></>;
  if (appState.value.modules?.ask) return <><ToastBar /><ConfirmDialog /><FirstStart /></>;
  // Then, once for each person and with any profile, the demo project.
  if (demoOfferShown(appState.value)) return <><ToastBar /><ConfirmDialog /><DemoOffer /></>;
  const ui = appState.value.ui;
  const savedCollapsed = ui.sidebar?.collapsed ?? false;
  // Folded while a work canvas is open, without touching what is saved (rail-fold.ts).
  const collapsed = railShownCollapsed(savedCollapsed);
  const onToggleRail = () => toggleRail(savedCollapsed, (next) => {
    saveUiPrefs({
      sidebar: {
        collapsed: next,
        width: ui.sidebar?.width ?? LAYOUT.railExpanded,
      },
    });
  });
  const flush = !screenOff(route.value) && ((FLUSH_ROUTES.has(route.value) && !allSessions()) || !!pageApp(route.value)?.flush);
  return (
    <div class="bt-app-shell">
      <SkipLink />
      <Palette />
      <ToastBar />
      {/* The tooltips of every `data-tip` in the page, in a layer above everything. */}
      <TooltipLayer />
      <RestartPrepDialog />
      {/* Before the confirmation: the Office question it asks is drawn above it. */}
      <TryOpencodeDialog />
      <ConfirmDialog />
      {/* Folder trust: the question before a launch, and the update's one-time list. */}
      <FolderTrustDialog />
      <FolderTrustReview />
      <ReleaseNotesDialog />
      <DeleteProjectDialog />
      <Topbar onOpenGuide={openGuide} onOpenPalette={openPalette} />
      <div class="bt-shell-body">
        <NavRail collapsed={collapsed} onToggle={onToggleRail} />
        <main class="bt-sheet-frame" tabIndex={-1}>
          <ConnectionBar />
          <SlowBar />
          <UpdateBar />
          <SelfUpdateBar />
          <GateBar />
          <ResumedBar />
          <CloseResumeBar />
          <LimitBar />
          <div class={`screen${flush ? ' flush' : ''}`}>
            {/* A screen that breaks while drawing says so; the rail and the bars stay, another address draws again. */}
            <ErrorBoundary resetKey={`${route.value}|${routeId.value ?? ''}|${routeRest.value ?? ''}`}><Screen /></ErrorBoundary>
          </div>
        </main>
      </div>
      <MobileBar onOpenGuide={openGuide} />
    </div>
  );
}
