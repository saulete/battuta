import { Page, RailSub, Sheet, appText, go, registerApp, routeId } from '@battuta/app-kit/web';

/**
 * The example app's screen (docs/spec.md, «Aplicaciones»): built into the page by scripts/web-build.ts
 * when the installation names this folder, through the page's only door. In the rail, a number that
 * waits and its own places beneath it on its screen: its notes, and one that waits with its dot. In a
 * session of one of its projects, its panel beside the chat.
 */
function ExampleScreen() {
  return (
    <Page class="example-screen" width="narrow" title={appText('example.screen.title')}>
      <Sheet>
        <p>{appText('example.screen.body')}</p>
      </Sheet>
    </Page>
  );
}

function ExampleRail() {
  return (
    <ul class="bt-rail-subs" aria-label={appText('example.name')}>
      <RailSub label={appText('example.rail.notes')} active={!routeId.value} onClick={() => go('example')} />
      <RailSub label={appText('example.rail.waiting')} active={routeId.value === 'waiting'} dot onClick={() => go('example', 'waiting')} />
    </ul>
  );
}

/** Beside the chat of a session of one of its projects, opened with it on a desktop. */
function ExamplePanel() {
  return <section class="example-panel"><p>{appText('example.panel.body')}</p></section>;
}

registerApp({
  id: 'example', icon: 'dashboards', name: () => appText('example.name'), screen: ExampleScreen,
  rail: { count: () => 2, label: () => appText('example.rail.label', { n: 2 }), subs: ExampleRail },
  session: { panel: { label: () => appText('example.panel.label'), icon: 'dashboards', view: ExamplePanel, opensBeside: true } },
});
