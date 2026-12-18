import { routinesView } from './routines.ts';
import { libraryProposals } from './library.ts';
import { isOn } from './modules.ts';
import { skillProposalName } from '../../src/shared/proposal-names.ts';
import { isObsolete, pieceStaleness, routineStaleness, type Staleness } from '../../src/shared/proposal-staleness.ts';
import type { SessionSummary } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

/** A proposal of a routine, a skill or a recipe waiting for the person (a session's has its own card). */
export interface TurnProposal {
  kind: 'routine' | 'skill' | 'recipe';
  id: string;
  sessionId: string;
  name: string;
  createdAt: number;
  /** Its project: a routine's own; a skill's or recipe's, the one of the session that proposed it. */
  projectPath: string | null;
}

/**
 * The routine, skill and recipe proposals waiting for an answer, oldest first: in Te
 * toca and its numbers until they are accepted or discarded, whatever the session that made them is
 * doing. Only of the modules that are on (a recipe needs Recetas too). `list`: the sessions, for the
 * project of a skill's or recipe's.
 */
export function turnProposals(list: readonly SessionSummary[]): TurnProposal[] {
  const projectOf = (id: string) => list.find((s) => s.id === id)?.projectPath ?? null;
  const routines = isOn('routines') ? routinesView.value.proposals.map((p): TurnProposal => ({ kind: 'routine', id: p.id, sessionId: p.sessionId, name: p.draft.name, createdAt: p.createdAt, projectPath: p.projectPath })) : [];
  const library = isOn('library') ? (libraryProposals.value ?? []).filter((p) => !p.draft.recipe || isOn('recipes')).map((p): TurnProposal => ({
    kind: p.draft.recipe ? 'recipe' : 'skill', id: p.id, sessionId: p.sessionId, name: skillProposalName(p.draft), createdAt: p.createdAt, projectPath: projectOf(p.sessionId),
  })) : [];
  return [...routines, ...library].sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * What a proposal still asks for, from the views the page has: null when there is nothing to say
 * (a routine of another project, a piece whose snapshot is not there).
 */
export function turnProposalStaleness(p: TurnProposal): Staleness<string> | null {
  if (p.kind === 'routine') {
    const r = routinesView.value.proposals.find((x) => x.id === p.id);
    return r ? routineStaleness(r.draft, routinesView.value.routines, r.projectPath) : null;
  }
  const s = (libraryProposals.value ?? []).find((x) => x.id === p.id);
  return s ? pieceStaleness(s.draft) : null;
}

/** The proposals nobody has to answer any more, for Te toca's one-click discard. */
export function staleTurnProposals(list: readonly TurnProposal[]): TurnProposal[] {
  return list.filter((p) => isObsolete(turnProposalStaleness(p)));
}

/**
 * What an obsolete proposal says, in Te toca's row and its sheet: a routine you already have (by its
 * name or by doing the same), to open and compare; or a change already applied.
 */
export function staleWords(p: Pick<TurnProposal, 'kind'>, stale: Staleness<string> | null): Key {
  if (stale?.state === 'exists') return stale.existing?.by === 'work' ? 'routines.proposal.existsWork' : 'routines.proposal.existsName';
  return p.kind === 'routine' ? 'routines.proposal.applied' : 'library.proposal.applied';
}
