/**
 * The orders a trial of a routine let through with «Permitir una vez», kept so the trial's card can
 * offer them as rules when it ends. It lives in memory, inside this Battuta: the trial is minutes
 * long, and a restart simply leaves nothing to offer (the run is over and the card says what it did).
 *
 * The rule is the one the person's card showed, as the server made it (`ruleOf`); the page never sends
 * a rule's text, only which one of these it wants saved.
 */

/** One order a trial was allowed once, as its card would have saved it. */
export interface TrialRule {
  /** The ask's own id: what the page says when it wants this one saved. */
  id: string;
  /** The exact rule, in the assistant's syntax (`Bash(npm test)`, `WebFetch(domain:…)`, `mcp__…`). */
  rule: string;
  /** The tool the card named, when it did. */
  tool?: string;
  at: number;
  /** Saved as an exact rule or with other arguments; absent: still to decide. */
  saved?: 'exact' | 'args';
  /** The rule's id, for «Deshacer». */
  ruleId?: string;
}

/** How many orders one trial keeps: more than a card can show without turning into a list. */
export const TRIAL_RULES_MAX = 20;
/** How many trials' lists are kept at once: an ended trial's stay for its card, and the oldest go. */
export const TRIALS_KEPT_MAX = 200;

export class TrialRules {
  private readonly byTrial = new Map<string, TrialRule[]>();

  /** Keeps one more order for a trial, once per rule: two cards for the same one are one entry. */
  note(trialId: string, o: { id: string; rule: string; tool?: string; at?: number; saved?: 'exact' | 'args' }): TrialRule | null {
    const list = this.byTrial.get(trialId) ?? [];
    if (list.some((r) => r.rule === o.rule)) return null;
    if (!this.byTrial.has(trialId) && this.byTrial.size >= TRIALS_KEPT_MAX) this.byTrial.delete(this.byTrial.keys().next().value!);
    const rule: TrialRule = { id: o.id, rule: o.rule, ...(o.tool ? { tool: o.tool } : {}), at: o.at ?? Date.now(), ...(o.saved ? { saved: o.saved } : {}) };
    this.byTrial.set(trialId, [...list, rule].slice(-TRIAL_RULES_MAX));
    return { ...rule };
  }

  /** The orders of a trial, in the order they were allowed. */
  list(trialId: string): TrialRule[] {
    return (this.byTrial.get(trialId) ?? []).map((r) => ({ ...r }));
  }

  /** Marks one as saved (or already saved) so the card stops offering it. */
  markSaved(trialId: string, id: string, how: 'exact' | 'args', ruleId: string): TrialRule | null {
    const list = this.byTrial.get(trialId);
    const found = list?.find((r) => r.id === id);
    if (!list || !found) return null;
    const next = list.map((r) => (r.id === id ? { ...r, saved: how, ruleId } : r));
    this.byTrial.set(trialId, next);
    return { ...next.find((r) => r.id === id)! };
  }

  /** A trial that ended, was let go or was cut: nothing of it is offered any more. */
  forget(trialId: string): void {
    this.byTrial.delete(trialId);
  }
}
