import { useEffect, useState } from 'preact/hooks';
import { effect } from '@preact/signals';
import type { AutomationView, DeliverableRow, SessionSummary } from '../../../../src/shared/api.ts';
import { api } from '../../api.ts';
import { automationAvailable, automationViews, loadAutomation } from '../../automation.ts';
import { deliverablesQuery, deliverablesTick, docOfSession } from '../../deliverables.ts';
import { isOn } from '../../modules.ts';
import { useHasVersions } from '../../panels/HistoryPanel.tsx';
import { generatedTick } from '../../sessions.ts';

/**
 * Reads session deliverables for the `document` work tab badge & `DeliverableReader`. `loaded`:
 * the list of this session has arrived (until then the tab is not hidden for being empty).
 */
export function useSessionDeliverables(s: SessionSummary | undefined): { rows: DeliverableRow[]; loaded: boolean } {
  const [delivs, setDelivs] = useState<{ of: string | null; rows: DeliverableRow[] }>({ of: null, rows: [] });
  const tick = (s ? generatedTick.value[s.id] ?? 0 : 0) + deliverablesTick.value;

  useEffect(() => {
    if (!s || !isOn('deliverables')) {
      setDelivs({ of: s?.id ?? null, rows: [] });
      return;
    }
    let live = true;
    void api
      .deliverables(deliverablesQuery('all', s.projectPath, 'all', undefined, true, false, true))
      .then(
        (r) => {
          if (live) {
            setDelivs({ of: s.id, rows: [...r.delivered, ...r.suggested].filter((x) => (x.exists || x.kept) && docOfSession(x, s.id)) });
          }
        },
        () => {},
      );
    return () => {
      live = false;
    };
  }, [s?.id, s?.projectPath, s?.updatedAt, tick]);

  const mine = !!s && delivs.of === s.id;
  return { rows: mine ? delivs.rows : [], loaded: mine };
}

/**
 * What the tabs of results of a session have, for `sessionWorkTabs`: its deliverables (null until
 * they arrive) and whether Historial has something (read again as each turn ends).
 */
export function useSessionResults(s: SessionSummary | undefined): { rows: DeliverableRow[]; delivCount: number | null; hasHistory: boolean | null } {
  const delivs = useSessionDeliverables(s);
  // Versions are kept after a turn (a moment after it ends) and on a save: asked again on each change of the session.
  const hasHistory = useHasVersions('session', s ? s.id : null, `${s?.turns ?? 0}:${s?.updatedAt ?? 0}:${s ? generatedTick.value[s.id] ?? 0 : 0}`);
  return { rows: delivs.rows, delivCount: delivs.loaded ? delivs.rows.length : null, hasHistory };
}

/** Reads session automation view & unlocks automation form when a turn ends. */
export function useSessionAutomationView(s: SessionSummary | undefined): AutomationView | null | undefined {
  const autoOn = !!s && automationAvailable(s);
  const [view, setView] = useState<AutomationView | null | undefined>(undefined);

  useEffect(() => {
    if (!s) {
      setView(null);
      return;
    }
    return effect(() => setView(automationViews.value[s.id]));
  }, [s?.id]);

  useEffect(() => {
    if (!s || !autoOn) return;
    let live = true;
    void loadAutomation(s.id).then((v) => {
      if (live && v) setView(v);
    });
    return () => {
      live = false;
    };
  }, [s?.id, s?.status, autoOn]);

  return view?.sessionId === s?.id ? view : undefined;
}
