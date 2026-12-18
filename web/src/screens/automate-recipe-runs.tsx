import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { DeliverableRow, RecipeView, SessionSummary } from '../../../src/shared/api.ts';
import { api } from '../api.ts';
import { appState, openSession, t } from '../store.ts';
import { sessions } from '../sessions.ts';
import { deliverablesQuery, deliverablesTick, rowName } from '../deliverables.ts';
import { dayTime } from '../routines.ts';
import { plainLine } from '../format.ts';
import { stateOf, stateVars } from '../session-order.ts';
import { DeliverableReader } from '../components/DeliverableReader.tsx';
import { Button, PaperSheet } from '../design/primitives.tsx';

const lang = () => appState.value?.lang ?? 'es';

/**
 * The Ejecuciones tab of a recipe (4B, task 7): the sessions launched from it, newest first, with
 * their state, when they started and the documents they left; a document opens on the canvas with the
 * reader of Entregables and its ×, and «Abrir la sesión» goes there with the recipe as its origin.
 * A session from before the mark is not listed: nothing says it came from this recipe.
 */
export function RecipeRuns({ r }: { r: RecipeView }): VNode {
  const tr = t.value;
  const l = lang();
  const mine = sessions.value
    .filter((s) => s.recipe?.name === r.name && s.recipe.layer === r.layer)
    .sort((a, b) => b.createdAt - a.createdAt);
  const [rows, setRows] = useState<DeliverableRow[]>([]);
  const [doc, setDoc] = useState<DeliverableRow | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let on = true;
    // Grouped and brief: one row per showing, without looking at the originals on each refresh.
    void api.deliverables(deliverablesQuery('session', null, 'all', undefined, true, false, true, false))
      .then((v) => { if (on) setRows(v.delivered); }, () => {});
    return () => { on = false; };
  }, [deliverablesTick.value, mine.length]);
  useEffect(() => { if (doc) closeRef.current?.focus(); }, [doc?.id]);
  if (doc) return <div class="ac-doc-slot"><DeliverableReader row={doc} onClose={() => setDoc(null)} closeRef={closeRef} expandable={false} /></div>;
  const docsOf = (s: SessionSummary) => rows.filter((x) => x.sessionId === s.id);
  return (
    <PaperSheet>
      <div class="ac-runs-box">
        <div class="ac-runs">
          {mine.length === 0 ? <p class="ac-runs-empty">{tr('automate.runs.noneRecipe')}</p> : mine.map((s) => {
            const st = stateOf(s, { now: Date.now() });
            const docs = docsOf(s);
            const note = plainLine(s.lastText ?? '');
            return (
              <div class="ac-run" key={s.id}>
                <span class="ac-run-when">{dayTime(l, s.createdAt, Date.now(), true)}</span>
                <span class="ac-run-state"><span class={`dot ${st.dot}`} aria-hidden="true" />{tr(st.word, stateVars(st))}</span>
                <span class="ac-run-note" title={note || undefined}>{note}</span>
                <span class="ac-run-docs">
                  {docs.length
                    ? docs.slice(0, 5).map((d) => <Button variant="link" class="mono run-left-file" key={d.id} type="button" tip={d.path} onClick={() => setDoc(d)}>{rowName(d)}</Button>)
                    : <span class="meta">{tr('automate.canvas.noDocs')}</span>}
                </span>
                <button type="button" class="ac-run-open" onClick={() => openSession(s.id, { from: { kind: 'recipes', name: r.name } })}>{tr('automate.canvas.openSession')}</button>
              </div>
            );
          })}
        </div>
      </div>
    </PaperSheet>
  );
}
