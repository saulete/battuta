import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CoreRoute, Route } from '../web/src/store.ts';
import type { ScreenIds } from './a11y-axe-support.ts';

/**
 * Every route of the page has an axe case: `screenGroups` (the light, dark and phone passes), the
 * skins pass, or a written exception with its reason. `ROUTES` is the page's own list, so a new
 * screen cannot stay out of the accessibility floor by forgetting to add it here.
 */
const { ROUTES } = await import('../web/src/store.ts');
const { screenGroups } = await import('./a11y-axe-support.ts');

/** The routes the skins pass checks on its own; the rest come from `screenGroups`. */
const SKINS: ReadonlySet<Route> = new Set(['design']);

/** A route with no case of its own, and why. Empty: every route has one. */
const EXCEPTIONS: Partial<Record<Route, string>> = {};

/** What the routes need to name their pages; the check only builds the screen names. */
const IDS: ScreenIds = {
  projectId: 'p', sessionId: 's', runningId: 'u', emptyId: 'e', proposerId: 'q', openFlowId: 'f', recipeDraftId: 'r',
  skillDraftId: 'k', longId: 'l', documentId: 'd', pageId: 'pg', outsideId: 'o', takenOutId: 't',
  taskCreateProposalId: 'pc', taskUpdateProposalId: 'pu', taskRemoveProposalId: 'pr', taskId: 'tk',
};

/** The top-level route of a screen: `settings/mail` and `settings?x` are `settings`. */
const top = (screen: string): string => screen.split(/[?/\s>]/)[0] ?? '';

test('every route has an axe case or a written exception', () => {
  const covered = new Set(screenGroups(IDS, 'light').flat().map(top));
  const missing = ROUTES.filter((r) => !covered.has(r) && !SKINS.has(r) && !EXCEPTIONS[r]);
  assert.deepEqual(missing, [], 'a route with no axe case: add it to screenGroups, to the skins pass, or to EXCEPTIONS with its reason');
  const stale = Object.keys(EXCEPTIONS).filter((r) => !ROUTES.includes(r as CoreRoute));
  assert.deepEqual(stale, [], 'an exception for a route that no longer exists');
  for (const [route, why] of Object.entries(EXCEPTIONS)) assert.ok(why?.trim(), `${route}: the exception needs a reason`);
});
