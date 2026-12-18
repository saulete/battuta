import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t, appState } from '../store.ts';
import { api } from '../api.ts';
import { projectName } from '../sessions.ts';
import { deliverablesTick } from '../deliverables.ts';
import { rowTime } from '../routines.ts';
import { showToast } from '../toast.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Button } from '../design/primitives.tsx';
import type { DeliverableRow } from '../../../src/shared/api.ts';

const lang = () => appState.value?.lang ?? 'es';
const lastPart = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/**
 * «Superados» under Entregables' list: folded, read only when opened, each document with
 * «Ver» (it opens in the reader) and «Recuperar» (it goes back to the list).
 */
export function DeliverablesSuperseded({
  total,
  query,
  now,
  onSelect,
}: {
  total: number;
  query: string;
  now: number;
  onSelect: (r: DeliverableRow) => void;
}): VNode | null {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<DeliverableRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const before = useRef({ total, query });
  const toggle = useRef<HTMLButtonElement>(null);
  const tick = deliverablesTick.value;

  useEffect(() => {
    if (query === before.current.query && total > before.current.total) {
      showToast(tr('deliverables.supersededNew', { n: total }));
    }
    before.current = { total, query };
  }, [total, query]);

  useEffect(() => {
    if (!open) return;
    let gone = false;
    void api.deliverables(query).then(
      (v) => {
        if (!gone) {
          setRows(v.delivered);
          setFailed(false);
        }
      },
      () => {
        if (!gone) setFailed(true);
      },
    );
    return () => {
      gone = true;
    };
  }, [open, query, tick]);

  if (total <= 0) return null;

  const recover = async (row: DeliverableRow, name: string) => {
    try {
      await api.recoverDeliverable(row.id);
    } catch (e) {
      showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
      return;
    }
    if (total <= 1) document.getElementById('dl-delivered-title')?.focus();
    else toggle.current?.focus();
    showToast(tr('deliverables.recovered', { name }));
    deliverablesTick.value++;
  };

  const id = 'dl-superseded-list';
  return (
    <section class="bt-deliv-superseded dl-superseded" aria-label={tr('deliverables.supersededTitle', { n: total })}>
      <Button
        ref={toggle}
        variant="link"
        type="button"
        class="dl-versions-toggle"
        ariaExpanded={open}
        ariaControls={id}
        onClick={() => setOpen(!open)}
      >
        <DesignIcon name={open ? 'chevron-down' : 'chevron-right'} size={13} />
        {tr('deliverables.supersededTitle', { n: total })}
      </Button>
      <div id={id} hidden={!open}>
        <p class="ds-meta">{tr('deliverables.supersededLead')}</p>
        {failed ? <p class="ds-meta">{tr('deliverables.listRefreshFailed')}</p> : null}
        <ul class="dl-versions-list">
          {(rows ?? []).map((r) => {
            const name = lastPart(r.rel);
            const by = r.supersededBy ? lastPart(r.supersededBy) : null;
            return (
              <li key={r.id} class="dl-version">
                <span class="ds-mono rt-card-time">{rowTime(lang(), r.at, now)}</span>
                <span class="dl-version-caption" title={r.path}>
                  {r.rel}
                  {by ? ` · ${tr('deliverables.supersededBy', { name: by })}` : ''}
                  {` · ${projectName(r.projectPath)}`}
                </span>
                <span class="dl-actions">
                  {r.open ? (
                    <Button size="sm" onClick={() => onSelect(r)}>
                      {tr('deliverables.view')}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    ariaLabel={tr('deliverables.recoverLabel', { name })}
                    onClick={() => void recover(r, name)}
                  >
                    {tr('deliverables.recover')}
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
