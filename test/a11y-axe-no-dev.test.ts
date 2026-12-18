import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { noDevGroups, openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * The starting point without development tools (no git, no worktrees, no terminal): the screens it
 * changes, with that filter's own pieces (the box's «Que responda a otra sesión», Estado's folded
 * technical details, the cloud's line at the end of Rutinas). A page of its own, so the other files
 * keep the starting point with development tools. The screens are listed once, in `noDevGroups`.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

for (let part = 1; part <= 2; part++) {
  test(`axe: no accessibility violations without development tools (light, desktop, ${part}/2)`, { skip }, async () => {
    await axe.view(1280, 860, false, 'light');
    // The first question's starting point: it leaves the technical modules off; the screens follow the modules.
    assert.equal((await axe.post('/api/modules/profile', { profile: 'office' })).ok, true, 'the starting point without development tools is on');
    assert.equal(axe.report(await axe.check(noDevGroups(axe.ids)[part - 1]!)), '', 'axe-core found violations');
  });
}
