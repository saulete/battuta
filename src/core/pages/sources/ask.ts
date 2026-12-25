import { callsOut, sourcesOf, type SourceDecl } from '../../../shared/pages/sources/index.ts';
import { approvalOf, carriedOver, type Asked, type Need, type Where } from './calls.ts';
import { connectorNeed } from './connector.ts';
import { webNeed } from './http.ts';
import { scriptNeed } from './script.ts';
import type { SourceDeps } from './file.ts';

/**
 * One card per page (spec 6, «Páginas»): before a session's create_page or try_source reads a page's
 * sources, every one that calls out and is not approved yet is gathered, by what is approved (a
 * program five sources run is one), and the person answers them all on one card with one «Permitir»
 * and one «No». A command the session itself could run without asking (bypass, or a «Permitir
 * siempre» rule that covers it, and nothing that would refuse it) is approved exact, as it is now,
 * with no card, and said in that session's Activity: it could already run that command, never every
 * other argument. Not one that names a key: the session never had the keys the person keeps in
 * Battuta, so a program it writes must not get them without their yes.
 *
 * What it answers: the approvals the person refused on this card, by `refusal(what, print)`, which the
 * read then says as refused. A source that cannot be read (a tool that writes, a forbidden file) is
 * not on the card: its read says why.
 */

/** The key of an approval this card asked: its kind, id, tool and print. */
export const refusal = (n: Pick<Need, 'what' | 'print'>): string => JSON.stringify([n.what.kind, n.what.id, n.what.tool, n.print]);

/** What one source needs approved, or null when it cannot be read (its read says why). */
async function needOf(d: SourceDeps, w: Where, s: SourceDecl, o: { now: number; zone?: string }): Promise<Need | null> {
  const r = s.kind === 'http' ? await webNeed(d.web, w, s, o)
    : s.kind === 'script' ? await scriptNeed(d.scripts, d, w, s, o)
      : await connectorNeed(d.connectors, w, s, o);
  return r.ok ? r.need : null;
}

type Gathered = { need: Need; asked: Asked };

export async function askOnce(d: SourceDeps, w: Where, recipe: unknown, zoneOf: (s: SourceDecl) => string | undefined): Promise<Set<string>> {
  const a = d.approvals;
  const refused = new Set<string>();
  if (!a || (!a.card && !a.session)) return refused;
  const now = d.now();
  const asked = new Map<string, Gathered>();
  // What the session approved itself, by program: one line in its Activity each.
  const own = new Map<string, Asked>();
  for (const s of sourcesOf(recipe)) {
    if (!callsOut(s)) continue;
    const zone = zoneOf(s);
    const need = await needOf(d, w, s, { now, ...(zone ? { zone } : {}) }).catch(() => null);
    if (!need) continue;
    const said = approvalOf(a, w, need);
    if (said === 'no') continue;
    const approved = said === 'yes' || await carriedOver(a, w, need);
    // Approved, but a key it names is not here (after a restore): the card is where it is typed.
    if (approved && !need.what.keys?.length) continue;
    const { source, ...shown } = await need.shown();
    if (approved && shown.secrets?.every((k) => k.kept)) continue;
    const exact = need.exact;
    if (a.session && exact && need.command && !exact.what.keys?.length && await a.session.canRun(need.command)) {
      await a.approve(w, exact.what, exact.print);
      const mine = own.get(exact.what.id);
      if (mine) mine.sources.push(source);
      else own.set(exact.what.id, { ...shown, ...exact.what, tool: exact.what.id, sources: [source] });
      continue;
    }
    const key = refusal(need);
    const one = asked.get(key);
    if (one) one.asked.sources.push(source);
    else asked.set(key, { need, asked: { ...shown, sources: [source] } });
  }
  for (const x of own.values()) a.session?.approved(x);
  if (!asked.size || !a.card) return refused;
  const card = [...asked.values()];
  const answer = await a.card(card.map((x) => x.asked));
  if (answer === 'allow') for (const x of card) await a.approve(w, x.need.what, x.need.print);
  else if (answer === 'deny') for (const x of card) refused.add(refusal(x.need));
  return refused;
}
