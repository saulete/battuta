import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';
import { until } from './until.ts';
import type { FakeStep } from '../src/engine/fake.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * A permission waiting, in the four places that answer it (the chat, Te toca's sheet, the control
 * room and the bell), on the computer (light and dark: the room's amber band) and on the phone: no accessibility violations, and nothing of
 * the order cut out of sight without a scroll of its own. With a short order, a long one and one with
 * characters that do not show.
 */
const LONG = ['set -e', ...Array.from({ length: 40 }, (_, i) => `echo paso ${i}`), 'rm -rf build'].join('\n');
const ORDERS: Record<string, string> = { corta: 'npm run migrate -- --name order-draft', larga: LONG, oculta: 'npm test \u202Etxt.exe\u200B' };
const ask = (command: string): FakeStep[] => [{ permission: { toolName: 'Bash', input: { command, description: 'Lista los ficheros del proyecto' } } }];
const BELL = `[...document.querySelectorAll('.bt-topbar button[aria-haspopup="dialog"]')].find((b) => /^Te toca/.test(b.getAttribute('aria-label') ?? ''))`;

let axe: A11yPage;
/** Each order's session and its request. */
let ids: Record<string, string> = {};
before(async () => {
  if (skip) return;
  axe = await openA11y({
    turns: Object.fromEntries(Object.entries(ORDERS).map(([k, v]) => [`Orden ${k}`, ask(v)])),
    seed: async ({ get, post }) => {
      const all = async () => (await (await get('/api/sessions')).json()) as SessionSummary[];
      const cwd = (await all())[0]!.cwd;
      const made: Record<string, string> = {};
      for (const k of Object.keys(ORDERS)) {
        const { id } = (await (await post('/api/sessions', { cwd, text: `Orden ${k}`, permissionMode: 'default', name: `orden-${k}` })).json()) as { id: string };
        made[k] = id;
        made[`${k}-ask`] = (await until(async () => (await all()).find((s) => s.id === id)?.asks[0]?.id, `the request of orden-${k}`, 20_000))!;
      }
      return made;
    },
  });
  ids = axe.ids.apps!;
});
after(async () => { await axe?.close(); });

/** The boxes with an order in `root` whose text goes out of them with no scroll to reach it. */
const cut = (root: string) => `[...document.querySelectorAll(${JSON.stringify(`${root} code, ${root} pre, ${root} .rule-scope`)})].filter((e) => {
  const s = getComputedStyle(e); const over = e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1;
  return e.clientHeight > 0 && (s.textOverflow === 'ellipsis' || (over && !/auto|scroll/.test(s.overflowY)));
}).map((e) => e.className + ': ' + e.textContent.slice(0, 60)).join(' | ')`;

/** What axe finds inside `root`, in one line. */
const violations = (root: string) => `axe.run({ include: [[${JSON.stringify(root)}]] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] })
  .then((r) => r.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message ?? '')).join(', ')).join(' | '))`;

for (const [where, width, height, mobile, scheme] of [['desktop, light', 1280, 860, false, 'light'], ['phone, light', 390, 844, true, 'light'], ['desktop, dark', 1280, 860, false, 'dark']] as const) {
  test(`axe: a permission waiting, in the chat, the sheet, the room and the bell (${where})`, { skip }, async () => {
    await axe.view(width, height, mobile, scheme);
    // Not `check`: after each screen it presses Escape, which in a chat stops the turn and takes the request away.
    const seen = async (root: string, what: string) => {
      await until(async () => (await axe.evaluate(`!!document.querySelector(${JSON.stringify(root)})`)) === true, `${what} on screen`, 20_000);
      assert.equal(await axe.evaluate(cut(root)), '', `${what}: nothing cut`);
      assert.equal(await axe.evaluate(violations(root)), '', `${what}: axe`);
    };
    for (const k of Object.keys(ORDERS)) {
      await axe.go(`session/${ids[k]}`);
      await seen('.wait-card.in-chat', `the chat's card, ${k}`);
      await axe.go('your-turn');
      await axe.evaluate(`document.querySelector('[data-turn-key="${ids[`${k}-ask`]}"]').click()`);
      await seen('.bt-session-turn', `the sheet, ${k}`);
    }
    await axe.go('sessions');
    await seen('.bt-room-ask .ask-short', 'the room');
    await axe.evaluate(`${BELL}.click()`);
    await seen('.bt-pop-item .ask-short', 'the bell');
    await axe.evaluate(`${BELL}.click()`);
  });
}
