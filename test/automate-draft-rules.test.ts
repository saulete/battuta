import { test } from 'node:test';
import './web-dom.ts';
import assert from 'node:assert/strict';
const { editedFields, touchedAfter, ownRoutineContent, ownPieceContent, proposalStep, routineProposalStep, tryBlock, offerFor, sameName, sameName: sameNameOf, declinedMarks, appliedMarks, dealtElsewhere } = await import('../web/src/builder/draft-rules.ts');
const { draftOfAutomation, appliedRoutineDraft } = await import('../web/src/builder/routine-builder.ts');
const { appliedPieceDraft, blankPieceForm } = await import('../web/src/automation.ts');
import type { RoutineDraftState } from '../web/src/routine-draft.ts';
import type { RoutineDraft } from '../src/shared/chat.ts';
import type { SkillFormState } from '../web/src/components/SkillForm.tsx';

/**
 * The rules of an «Automatizar» draft, one piece for routines, recipes and skills: a value the page
 * set never counts as the person's, a form with nothing of theirs never holds a proposal back (and
 * one dealt with but never applied over it fills it again), what decides is whether this proposal was
 * dealt with (never which is newer), applying writes the form with `appliedFrom` and `handled`, and
 * «Probar» goes only when the form can be tried.
 */
const routine = (over: Partial<RoutineDraftState> = {}): RoutineDraftState => ({ ...draftOfAutomation(null, '/w/x'), ...over });
const piece = (kind: 'recipe' | 'skill', over: Partial<SkillFormState> = {}): SkillFormState => ({ ...blankPieceForm(kind), ...over });
const routineProposal = (id = 'p1', d: Partial<RoutineDraft> = {}) => ({ id, draft: { name: 'Parte diario', kind: 'script', schedule: '30 23 * * *', command: ['python3', 'x.py'], ...d } as RoutineDraft });
const pieceProposal = (kind: 'recipe' | 'skill', id = 'p1') => ({ id, kind, draft: { name: 'resumen', description: 'Resume un texto', instructions: 'Resume en tres líneas.', ...(kind === 'recipe' ? { recipe: { title: 'Resumen', fields: [] } } : {}) } as never });
const KINDS = ['routine', 'recipe', 'skill'] as const;
/** The step of a proposal for a draft of each kind, by the same piece the panels use. */
function step(kind: (typeof KINDS)[number], marks: { appliedFrom?: string; handled?: string; declined?: string[]; touched?: string[] }, content: 'empty' | 'mine', sameName = false) {
  if (kind === 'routine') {
    const d = routine({ ...marks, ...(content === 'mine' ? { name: sameName ? 'parte diario' : 'Mío', prompt: 'lo mío' } : {}) });
    return routineProposalStep(d, routineProposal());
  }
  const f = piece(kind, content === 'mine' ? { name: sameName ? 'resumen' : 'mio', description: 'lo mío', instructions: 'lo mío' } : {});
  // The proposal names it with capitals: the comparison is the routine's one.
  return proposalStep(marks, 'p1', { content: ownPieceContent(f), sameName: sameNameOf(f.name, 'Resumen ') });
}

test('a value the page sets again is no edit, for the three kinds; a real change is', () => {
  const d = routine();
  assert.deepEqual(editedFields(d, { kind: 'text' }), [], 'routine: the kind already chosen');
  assert.deepEqual(editedFields(d, { schedule: '', values: {}, attachments: [] }), []);
  assert.deepEqual(editedFields(d, { kind: 'recipe', name: 'informe' }).sort(), ['kind', 'name']);
  for (const kind of ['recipe', 'skill'] as const) {
    const f = piece(kind);
    assert.deepEqual(editedFields(f, { kind }), [], `${kind}: the kind already chosen`);
    assert.deepEqual(editedFields(f, { name: '', fields: [] }), [], `${kind}: empty again`);
    assert.deepEqual(editedFields(f, { instructions: 'haz' }), ['instructions']);
  }
  assert.deepEqual(touchedAfter(['kind'], []), ['kind']);
  assert.deepEqual(touchedAfter(undefined, ['name', 'name']), ['name']);
});

test('content: choices alone are nothing of the person\'s; something written is, for the three kinds', () => {
  assert.equal(ownRoutineContent(routine({ kind: 'recipe', notify: 'always', where: 'worktree' })), false);
  for (const over of [{ name: ' x ' }, { prompt: 'haz' }, { schedule: '0 9 * * *' }, { command: ['node', 'a.js'] }]) assert.equal(ownRoutineContent(routine(over)), true);
  for (const kind of ['recipe', 'skill'] as const) {
    assert.equal(ownPieceContent(piece(kind, { needsFiles: true, modelMayUse: true })), false, `${kind}: switches alone`);
    for (const over of [{ name: 'x' }, { title: 'X' }, { description: 'algo' }, { instructions: 'haz' }]) assert.equal(ownPieceContent(piece(kind, over)), true);
  }
});

for (const kind of KINDS) {
  test(`${kind}: a form without content never holds a proposal back, even with fields marked touched`, () => {
    assert.equal(step(kind, { touched: ['kind'] }, 'empty'), 'apply');
    assert.equal(step(kind, { touched: ['kind', 'notify'] }, 'empty'), 'apply');
  });
  test(`${kind}: hand-written content asks before another one; the same one, or nothing touched, applies`, () => {
    assert.equal(step(kind, { touched: ['name'] }, 'mine'), 'ask');
    assert.equal(step(kind, { touched: ['name'] }, 'mine', true), 'apply', 'a refinement');
    assert.equal(step(kind, {}, 'mine'), 'apply', 'nothing touched by hand');
  });
  test(`${kind}: what decides is whether this proposal was dealt with, never which one is newer`, () => {
    assert.equal(step(kind, { appliedFrom: 'p1' }, 'empty'), 'skip');
    assert.equal(step(kind, { appliedFrom: 'p1', touched: ['name'] }, 'mine'), 'skip');
    assert.equal(step(kind, { handled: 'p1', touched: ['name'] }, 'mine'), 'skip');
    assert.equal(step(kind, { declined: ['p1'], touched: ['name'] }, 'mine'), 'skip');
    assert.equal(step(kind, { appliedFrom: 'p0', handled: 'p0' }, 'empty'), 'apply', 'another proposal is a new one');
  });
  test(`${kind}: recovery: handled but never applied nor declined, over a form with nothing of the person, applies again`, () => {
    assert.equal(step(kind, { handled: 'p1' }, 'empty'), 'apply');
  });
  test(`${kind}: a declined proposal is never applied by itself; it is offered, asking first over the person's work`, () => {
    assert.equal(step(kind, { handled: 'p1', declined: ['p1'] }, 'empty'), 'skip');
    assert.equal(step(kind, { declined: ['p1'] }, 'empty'), 'skip');
    const fit = (content: boolean) => ({ content, ...(content ? { sameName: false } : {}) });
    const idle = { asking: false, unanswered: false };
    assert.equal(offerFor({ handled: 'p1', declined: ['p1'] }, 'p1', fit(false), idle), 'apply', 'an empty form: one click applies');
    assert.equal(offerFor({ declined: ['p1'], touched: ['name'] }, 'p1', fit(true), idle), 'ask', 'a «Cancelar» by mistake over a full form: the click asks');
    assert.equal(offerFor({ declined: ['p1'] }, 'p1', fit(false), { asking: true, unanswered: false }), null, 'not while it is being asked');
    assert.equal(offerFor({ appliedFrom: 'p1', declined: ['p1'] }, 'p1', fit(false), idle), null, 'applied: nothing to offer');
  });
  test(`${kind}: a question closed without an answer leaves the proposal offered in the same visit`, () => {
    const marks = { touched: ['name'] };
    assert.equal(offerFor(marks, 'p1', { content: true, sameName: false }, { asking: false, unanswered: false }), null, 'still to be asked on arrival');
    assert.equal(offerFor(marks, 'p1', { content: true, sameName: false }, { asking: false, unanswered: true }), 'ask', 'closed unanswered: offered, asking again');
  });
}

test('the same routine or piece by name: the same comparison for the three kinds', () => {
  assert.equal(sameName('Parte Diario ', 'parte diario'), true);
  assert.equal(sameName('resumen', 'Resumen'), true);
  assert.equal(sameName('', ''), false, 'no name is no refinement');
  assert.equal(sameName('uno', 'otro'), false);
});

test('a proposal of another kind: recovery, offer and its «no» kept, as for its own kind', () => {
  const other = { content: false, otherKind: { fixed: false } };
  assert.equal(proposalStep({ handled: 'p1' }, 'p1', other), 'apply', 'handled but neither applied nor declined, over nothing: applies again');
  assert.equal(proposalStep({ handled: 'p1', touched: ['name'] }, 'p1', { content: true, otherKind: { fixed: false } }), 'skip');
  assert.equal(proposalStep({ declined: ['p1'] }, 'p1', other), 'skip');
  assert.equal(offerFor({ declined: ['p1'] }, 'p1', other, { asking: false, unanswered: false }), 'apply');
  assert.equal(offerFor({ declined: ['p1'], touched: ['name'] }, 'p1', { content: true, otherKind: { fixed: false } }, { asking: false, unanswered: false }), 'ask');
  // What was declined goes with the draft into its new kind.
  const piece = appliedPieceDraft(pieceProposal('skill', 'p2'), { declined: ['p1'] });
  assert.deepEqual(piece.declined, ['p1']);
  const routineAgain = appliedRoutineDraft(routine({ declined: ['p1', 'p2'] }), routineProposal('p3'));
  assert.deepEqual(routineAgain.declined, ['p1', 'p2']);
});

test('«No» and «Deshacer» write declined; applying takes the proposal out of it', () => {
  assert.deepEqual(declinedMarks({ declined: ['p0'] }, 'p1'), { handled: 'p1', declined: ['p0', 'p1'] });
  assert.deepEqual(appliedMarks({ declined: ['p0', 'p1'] }, 'p1'), { appliedFrom: 'p1', handled: 'p1', touched: [], declined: ['p0'] });
  assert.deepEqual(appliedMarks({ declined: ['p1'] }, 'p1'), { appliedFrom: 'p1', handled: 'p1', touched: [] });
});

test('a decision made in another tab about the proposal waiting now is taken; this tab\'s own lag is not', () => {
  // Another tab applied it; this one still holds the copy from before.
  assert.equal(dealtElsewhere({ touched: ['kind'] }, { appliedFrom: 'p1', handled: 'p1' }, 'p1'), true);
  assert.equal(dealtElsewhere({}, { handled: 'p1', declined: ['p1'] }, 'p1'), true);
  // This tab dealt with it and its save has not come back yet: its own copy stays.
  assert.equal(dealtElsewhere({ appliedFrom: 'p1', handled: 'p1' }, {}, 'p1'), false);
  assert.equal(dealtElsewhere({ handled: 'p1', declined: ['p1'] }, { appliedFrom: 'p1', handled: 'p1' }, 'p1'), false);
  // About another proposal, or none: nothing to take.
  assert.equal(dealtElsewhere({}, { handled: 'p0' }, 'p1'), false);
  assert.equal(dealtElsewhere({}, null, 'p1'), false);
  assert.equal(dealtElsewhere({}, { handled: 'p1' }, undefined), false);
});

test('a proposal of another kind replaces the draft unasked only when it holds nothing', () => {
  assert.equal(proposalStep({ touched: ['kind'] }, 'p1', { content: false, otherKind: { fixed: false } }), 'apply');
  assert.equal(proposalStep({ touched: ['name'] }, 'p1', { content: true, otherKind: { fixed: false } }), 'ask');
  assert.equal(proposalStep({ appliedFrom: 'p0' }, 'p1', { content: true, otherKind: { fixed: false } }), 'ask', 'something applied');
  assert.equal(proposalStep({}, 'p1', { content: false, otherKind: { fixed: true } }), 'ask', 'a change of something saved');
  assert.equal(proposalStep({ declined: ['p1'] }, 'p1', { content: false, otherKind: { fixed: false } }), 'skip');
});

test('applying writes the form with appliedFrom and handled together, for the three kinds', () => {
  const r = appliedRoutineDraft(routine({ touched: ['kind'] }), routineProposal('p9', { name: 'Parte' }));
  assert.equal(r.name, 'Parte');
  assert.equal(r.appliedFrom, 'p9');
  assert.equal(r.handled, 'p9');
  assert.deepEqual(r.touched, []);
  for (const kind of ['recipe', 'skill'] as const) {
    const p = appliedPieceDraft(pieceProposal(kind, 'p9'), { declined: ['p3'] });
    assert.equal(p.form.kind, kind);
    assert.equal(p.form.name, 'resumen');
    assert.equal(p.form.instructions, 'Resume en tres líneas.');
    assert.equal(p.appliedFrom, 'p9');
    assert.equal(p.handled, 'p9');
    assert.deepEqual(p.touched, []);
    assert.deepEqual(p.declined, ['p3'], 'what was declined before stays');
  }
});

test('«Probar»: the first reason it cannot go, or none', () => {
  const ok = { assistant: true, liveTrial: false, locked: false, archived: false };
  assert.equal(tryBlock(ok), null);
  // A script is tried like the rest; only one that sends something, or has no order to try, is not.
  assert.deepEqual(tryBlock({ ...ok, sends: true, missing: ['Nombre'] }), { why: 'sends' }, 'a script that sends first');
  assert.deepEqual(tryBlock({ ...ok, notApplied: true, noCommand: true }), { why: 'not-applied' }, 'a proposal not applied or declined before no order');
  assert.deepEqual(tryBlock({ ...ok, noCommand: true, missing: ['Nombre'] }), { why: 'no-command' }, 'then a script with no order');
  assert.deepEqual(tryBlock({ ...ok, problems: ['Sin descripción.'], task: true }), { why: 'problems', problems: ['Sin descripción.'] });
  assert.deepEqual(tryBlock({ ...ok, missing: ['Nombre', 'Cuándo'] }), { why: 'missing', list: ['Nombre', 'Cuándo'] });
  assert.deepEqual(tryBlock({ ...ok, task: true }), { why: 'task' });
  assert.deepEqual(tryBlock({ ...ok, assistant: false }), { why: 'assistant' });
  assert.deepEqual(tryBlock({ ...ok, liveTrial: true }), { why: 'live' });
  assert.deepEqual(tryBlock({ ...ok, locked: true }), { why: 'locked' });
  assert.deepEqual(tryBlock({ ...ok, archived: true }), { why: 'archived' });
});

test('the draft as it was kept (empty form, «kind» touched, a proposal 40 s older, nothing handled): the proposal applies', () => {
  const page = { form: { name: '', schedule: '', prompt: '', kind: 'text' as const, notify: 'files' as const, missed: 'once' as const, where: 'main' as const, projectPath: '/w/x' }, touched: ['kind'], at: 1795170457776 };
  const kept: RoutineDraftState = { ...draftOfAutomation(page.form, page.form.projectPath), touched: page.touched };
  const p = { ...routineProposal('d132eeee', { name: 'Parte diario de actividad y calidad' }), at: 1795170418005 };
  assert.ok(p.at < page.at, 'the proposal is older than the kept form');
  assert.equal(routineProposalStep(kept, p), 'apply');
});
