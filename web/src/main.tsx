import { render } from 'preact';
import { effect } from '@preact/signals';
// Inter (interface), Source Serif 4 (reading) and IBM Plex Mono; bundled, since the page loads nothing from outside (spec 2).
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/source-serif-4/wght.css';
import '@fontsource-variable/source-serif-4/wght-italic.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-ext-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-ext-500.css';
import 'katex/dist/katex.min.css';
import '@xterm/xterm/css/xterm.css';
import './design/tokens.css';
import './shell/base.css';
import './shell/shared.css';
import '../styles/session.css';
import '../styles/activity.css';
import '../styles/start.css';
import '../styles/projects.css';
import '../styles/routines.css';
import '../styles/library.css';
import '../styles/recipes.css';
import '../styles/models.css';
import '../styles/mobile.css';
import '../styles/print.css';
import './shell/shell.css';
import './components/deliverables-reader.css';
import './components/composers.css';
import './screens/workspace.css';
import './screens/projects-home.css';
import './screens/automate-screen.css';
import './screens/search-usage.css';
import './screens/connectors.css';
import { Root } from './app.tsx';
import { installNextTurnShortcut } from './next-turn.ts';
import { installErrorReporting } from './client-errors.ts';
import { api, hasSession, signInFromAddress, setSignedOutHandler } from './api.ts';
import { appState, signedIn, openFile, receiveState, t } from './store.ts';
import { showToast } from './toast.ts';
import { bootScreen, reloadOnSignIn } from './boot.ts';
import { connect } from './events.ts';
import { loadSessions, loadProjects, loadOutside, externalLive, parkedWorktrees } from './sessions.ts';
import { loadTaskProposals, loadTasksModel } from './tasks.ts';
import { loadFlowCards } from './flows-cards.ts';
import { loadMailRoutineAsks } from './mail-routine-asks.ts';
import { loadApps } from './app-kit/plugs.ts';
import './apps/index.ts';
import './apps/installed.ts';
import { pageTitle } from './page-title.ts';
import { loadModelSettings } from './models.ts';
import { listenForInstall, setThemeColor } from './install.ts';
import { applyBrandOverrides, resolveActiveSkin } from './ui-prefs.ts';
import { followSystemScheme, refreshFavicon } from './favicon.ts';

// Before anything else: Chrome and Edge may offer their «Instalar» right after the page loads.
listenForInstall(window);
// A page in «Sistema»: the tab's icon follows the system's light or dark too.
followSystemScheme(window, () => void refreshFavicon(document, appState.peek()?.brand?.logoSvg));

effect(() => {
  const s = appState.value;
  if (!s) return;
  document.documentElement.lang = s.lang;
  document.documentElement.dataset.theme = s.theme;
  document.documentElement.dataset.skin = resolveActiveSkin(s).skin;
  applyBrandOverrides(s.brand, document.documentElement.style);
  setThemeColor(s.theme);
  // The tab's icon in the style and mode just set (or the brand's logo).
  void refreshFavicon(document, s.brand?.logoSvg);
  const title = pageTitle();
  // While printing, the tab is named after the document (the PDF's name); put back afterwards.
  if (!document.documentElement.classList.contains('printing')) document.title = title;
});

setSignedOutHandler(() => { signedIn.value = 'signed-out'; });
// Locked here, signed in from another tab (the link of `battuta open`): enter with that session.
reloadOnSignIn(window, () => signedIn.value === 'signed-out' || signedIn.value === 'bad-code', () => location.reload());
// Page errors go to the server's log, scrubbed (spec 4); a screen that breaks says so (Root).
installErrorReporting(window);
render(<Root />, document.getElementById('app')!);
installNextTurnShortcut();

// ?open=<path> opens that file in the Ficheros tab of the page it lands on (battuta open --file …).
const openParam = new URLSearchParams(location.search).get('open');
if (openParam) { openFile.value = { path: openParam }; history.replaceState(null, '', location.pathname + location.hash); }
// Spec 4: another site may open this page with any address, so on boot the address only signs in
// with its one-time code and chooses what to show. Everything else here only reads (GET).
const login = await signInFromAddress();
window.dispatchEvent(new HashChangeEvent('hashchange'));
const screen = bootScreen(login, hasSession());
if (screen === 'bad-code' || screen === 'signed-out') signedIn.value = screen;
else {
  try {
    receiveState(await api.state());
    signedIn.value = 'yes';
    if (screen === 'load-stale-link') showToast(t.value('locked.staleLink'));
    void connect();
    // Each list on its own, waited for patiently (issue 117): a slow one never holds the page nor
    // the others, never paints an empty list, and says «Battuta tarda en responder» meanwhile.
    void loadModelSettings().catch(() => {});
    void loadSessions().catch(() => {});
    void loadProjects().then(loadOutside).catch(() => {});
    void loadTasksModel();
    void loadTaskProposals();
    void loadFlowCards();
    void loadMailRoutineAsks();
    loadApps();
    void api.externalLive().then((x) => { externalLive.value = x; }, () => {});
    void api.parked().then((x) => { parkedWorktrees.value = x; }, () => {});
  } catch {
    if (signedIn.value !== 'signed-out') signedIn.value = 'signed-out';
  }
}
