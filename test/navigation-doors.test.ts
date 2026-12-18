import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sep } from 'node:path';
import { codeOf } from './assistant-boundary.ts';
import { listFiles } from './scan.ts';

/**
 * The page's navigation keeps its doors in `store.ts` (CONTRIBUTING, «Architecture»): a session
 * opens through `openSession()`, a link builds its address with `sessionHref()`, and a project's
 * name comes from `sessions.ts`. This watches that the old doors and the local copies do not come
 * back while the remaining ones have a reason and the issue that takes them out.
 */
const files = [...(await listFiles('web/src'))]
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => f.split(sep).join('/'));
const textOf = new Map(await Promise.all(files.map(async (f) => [f, await readFile(f, 'utf8')] as const)));
const code = new Map(files.map((f) => [f, codeOf(textOf.get(f)!)]));

/** A file that may still name a door, and why (with the issue that takes it out when it has one). */
type Reason = string;
const withReason = (list: readonly string[], allowed: Readonly<Record<string, Reason>>): void => {
  assert.deepEqual([...list].sort(), Object.keys(allowed).sort(), 'a door came back, or an exception was left behind');
  for (const [file, why] of Object.entries(allowed)) assert.ok(why.trim().length > 20, `${file}: say why it is still here`);
};
const matching = (pattern: RegExp): string[] => files.filter((f) => pattern.test(code.get(f)!));

test('openInCopies and openTaskId are gone: each opens through its own door', () => {
  assert.deepEqual(matching(/\bopenInCopies\b/), [], 'the copied deliverable opens through its own doors');
  assert.deepEqual(matching(/\bopenTaskId\b/), [], 'a task opens through openTask and its address, #/tasks/:id');
});

test('projectName is declared once, in sessions.ts, and each exception has its reason', () => {
  withReason(matching(/(?:^|\n)\s*(?:export\s+)?(?:const|let|var|function)\s+projectName(?:Of)?\b/), {
    'web/src/sessions.ts': 'the one rule; every screen reads this',
    'web/src/components/Palette.tsx': 'its own optional label (null is no name, not a folder)',
    'web/src/screens/Search.tsx': 'its own optional label for the filters (null is no name)',
    'web/src/screens/task-page/TaskPage.tsx': 'a display string from projectLabel for the page’s header',
    'web/src/screens/task-page/TaskForm.tsx': 'a display string of the task’s project, kept when the project is not registered',
    'web/src/control-room.ts': 'projectNameOf names the control room’s own tiles',
  });
  // The rule's own file is the source; the others are the named exceptions above.
  assert.match(textOf.get('web/src/sessions.ts')!, /export const projectName =/);
});

test('go() opens a session only in store.ts, with the doors that wait for their issue named', () => {
  const literal = /\bgo\(\s*(?:(?:'session'|"session"|'outside'|"outside")\s*[,)]|(?:target\.kind|nextRoute)\b)/;
  // A route chosen at the call: `go(condition ? 'session' : 'outside', …)`.
  const chosen = /\bgo\([^;\n]*\?[^;\n]*(?:'session'|"session"|'outside'|"outside")[^;\n]*(?:'session'|"session"|'outside'|"outside")/;
  withReason([...new Set([...matching(literal), ...matching(chosen)])], {
    'web/src/store.ts': 'the door itself: openSession and anchorToChat write the session address',
  });
});

test('the Bandeja is one folder behind its facade, and it never mounts a session', () => {
  const outside = files.filter((f) => !f.startsWith('web/src/inbox/'));
  const fromInside = outside.filter((f) => /from\s+['"][^'"]*\/inbox\/(?!index\.ts)/.test(textOf.get(f)!));
  assert.deepEqual(fromInside, [], 'outside web/src/inbox only its index.ts is imported');
  assert.match(textOf.get('web/src/app.tsx')!, /from '\.\/inbox\/index\.ts'/, 'the page enters by the facade');
  const inbox = textOf.get('web/src/inbox/InboxWorkspace.tsx')!;
  for (const door of ['SessionView', 'SessionRoute', 'syncLocalRoute', 'openSessionTarget', 'localNavRef']) {
    assert.doesNotMatch(inbox, new RegExp(`\\b${door}\\b`), `the Bandeja keeps no session door: ${door}`);
  }
  assert.equal(files.includes('web/src/screens/SessionRoute.tsx'), false, 'SessionRoute is gone');
});

test('a deliverable has one door, and no viewer over the page', () => {
  assert.deepEqual(matching(/\bopenCopy\b/), [], 'openCopy came back');
  assert.deepEqual(matching(/\bopenSessionDeliverable\b/), [], 'openSessionDeliverable came back');
  assert.deepEqual(matching(/\bCopyViewer\b/), [], 'CopyViewer came back');
});

test('Entregables’s address is built, never written by hand', () => {
  assert.deepEqual(matching(/#\/deliverables/), [], 'a href, location.hash or location.replace came back');
});

test('a session’s address is built by sessionHref, never written by hand', () => {
  assert.deepEqual(matching(/#\/(?:session|outside)\//), [], 'a href, location.hash or location.replace came back');
});

test('the Bandeja’s address is built by inboxHref, never written by hand', () => {
  assert.deepEqual(matching(/#\/your-turn/), [], 'a href, location.hash or location.replace came back');
});

test('Correo opens only through openMail()', () => {
  withReason(matching(/\bgo\(\s*['"]mail['"]/), {
    'web/src/mail.ts': 'openMail is the one door to the section',
  });
  assert.deepEqual(matching(/#\/mail/), [], 'a Correo address written by hand came back');
});
