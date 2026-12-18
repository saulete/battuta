import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';
import { invoiceFlow, writeFlow } from './support/flows.ts';
import { until } from './until.ts';

/**
 * «Nuevo flujo» (tanda 2, «Dibujo junto al chat»), in one style: the page before the first message
 * with the drawing still empty, a session writing a flow with the steps drawn beside its chat, and
 * one that proposed it, with the card and its fichas in the column and a pointer in the chat.
 * Checked by axe-core.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

test('«Nuevo flujo»: the empty drawing, the drawing of a flow half written and the proposal in the column pass axe in one style', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  // The project's folder, as the page reads it: where the session writes its flow.
  const cwd = String(await axe.evaluate(`fetch('/api/sessions/${axe.ids.openFlowId}', { headers: { 'x-battuta-session': localStorage.getItem('battuta.session') } }).then((r) => r.json()).then((v) => v.summary.cwd)`));
  const made = await axe.post('/api/sessions', { cwd, text: 'Cada viernes, un Word por cliente con los partes', permissionMode: 'default', automate: 'flow' });
  assert.equal(made.status, 201);
  const { id } = (await made.json()) as { id: string };
  await writeFlow(cwd, 'partes', invoiceFlow);

  const shots = await axe.check(['flows/new', `session/${id}?from=flows`, `session/${axe.ids.openFlowId}?from=flows`]);
  assert.equal(axe.report(shots), '');

  await axe.go(`session/${id}?from=flows`);
  await until(async () => (await axe.evaluate('document.querySelectorAll(".bt-session-canvas .fd-column [data-flow-step]").length')) === 5, 'the five steps drawn beside the chat', 20_000);
  // A box is a button of the keyboard, and Enter opens the step's own card, the one «Qué hace» has.
  const box = await axe.evaluate(`(() => {
    const n = document.querySelector('.fd-column g.node[data-flow-step]');
    if (!n) return null;
    n.focus();
    return { role: n.getAttribute('role'), tabindex: n.getAttribute('tabindex'), focused: document.activeElement === n };
  })()`) as { role: string; tabindex: string; focused: boolean } | null;
  assert.deepEqual(box, { role: 'button', tabindex: '0', focused: true }, 'a box takes the focus');
  await axe.evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
  await until(async () => (await axe.evaluate('!!document.querySelector(".ds-dialog .fv-detail")')) === true, 'the card of the step, opened with the keyboard', 20_000);
  await axe.go(`session/${axe.ids.openFlowId}?from=flows`);
  await until(async () => (await axe.evaluate('!!document.querySelector(".bt-session-canvas .fd-column section.fc-choices")')) === true, 'the fichas in the column', 20_000);
  assert.equal(await axe.evaluate('!!document.querySelector("section.bt-session-pane section.fc-choices")'), false, 'and not in the chat');
  assert.equal(await axe.evaluate('document.querySelector("section.bt-session-pane")?.innerText.includes("Está en el dibujo") ?? false'), true, 'the chat points to it');
});
