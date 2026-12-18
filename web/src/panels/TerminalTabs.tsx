import { useRef, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button, ClosableTabs } from '../design/primitives.tsx';
import { TerminalPanel } from './TerminalPanel.tsx';
import { TERMINAL_LIMITS, TERMINAL_MAX_N, isShell } from '../../../src/shared/terminal.ts';
import { askConfirm } from '../confirm.ts';
import type { AskFn } from '../terminal-ask.ts';

/** One terminal of the strip: `key` stays for its life; `n` is its number on the server. */
interface Term { key: number; n: number; ended: boolean }

/** The lowest number from `from` up that `used` does not have, or null past the last one. */
export function freeNumber(used: readonly number[], from = 1): number | null {
  for (let n = Math.max(1, from); n <= TERMINAL_MAX_N; n++) if (!used.includes(n)) return n;
  return null;
}

/**
 * The terminals of a project or session (spec 6, «+ otra terminal»): a strip of
 * tabs, «Terminal 1», «Terminal 2»…, each its own shell, all kept alive while the page is on screen
 * (the caller keeps this mounted); switching hides the others without ending them. × closes only
 * that one; a shell that ended says «terminó» in its tab and opens again from its panel. A proper
 * tablist, as the files' tabs: one tab in the Tab order, ←/→, Inicio and Fin move, Supr closes.
 *
 * Nothing here opens a shell because of the address (spec 4): the first terminal waits
 * for «Abrir la terminal» unless the user already acted in the page, and «+» is a click. The
 * server holds the limits; the page's «+» only mirrors them. A number taken in another window moves
 * on to the next free one.
 */
export function TerminalTabs({ kind, id, place }: { kind: 'session' | 'project'; id: string; /** «main» or the worktree. */ place?: string }) {
  const tr = t.value;
  const [terms, setTermsNow] = useState<Term[]>([{ key: 1, n: 1, ended: false }]);
  const [active, setActive] = useState(1);
  // The list as it is now, for the terminals' callbacks (they keep the one of their first render).
  const list = useRef(terms);
  const nextKey = useRef(2);
  // What each panel says runs there, for the question before closing.
  const askers = useRef(new Map<number, AskFn>());
  const setTerms = (f: (ts: Term[]) => Term[]) => { list.current = f(list.current); setTermsNow(list.current); };
  const max = TERMINAL_LIMITS.perScope;
  const full = terms.length >= max;
  const tabId = (key: number) => `term-${kind}-${id}-${key}`;

  const add = () => {
    if (list.current.length >= max) return;
    const n = freeNumber(list.current.map((x) => x.n));
    if (n === null) return;
    const key = nextKey.current++;
    setTerms((ts) => [...ts, { key, n, ended: false }]);
    setActive(key);
  };
  const drop = (key: number) => {
    const ts = list.current;
    const i = ts.findIndex((x) => x.key === key);
    if (i < 0) return;
    const rest = ts.filter((x) => x.key !== key);
    askers.current.delete(key);
    setTerms(() => rest);
    // The one on its right takes its place, or the one on its left.
    if (key === active) setActive((rest[i] ?? rest[i - 1])?.key ?? 0);
  };
  // Something running in the shell: the tab asks before ending it.
  const close = async (key: number) => {
    if (!list.current.some((x) => x.key === key)) return;
    const name = await (askers.current.get(key)?.() ?? Promise.resolve(''));
    if (!isShell(name)) {
      askConfirm({ title: tr('terminal.closeTitle'), body: tr('terminal.closeBody', { name }), action: tr('terminal.closeAction'), onYes: () => drop(key) });
      return;
    }
    drop(key);
  };
  const status = (key: number, s: 'open' | 'ended') => setTerms((ts) => ts.map((x) => (x.key === key && x.ended !== (s === 'ended') ? { ...x, ended: s === 'ended' } : x)));
  const busy = (key: number): boolean => {
    const me = list.current.find((x) => x.key === key);
    const n = me ? freeNumber(list.current.map((x) => x.n), me.n + 1) : null;
    if (n === null) return false;
    setTerms((ts) => ts.map((x) => (x.key === key ? { ...x, n } : x)));
    return true;
  };

  const shown = terms.some((x) => x.key === active) ? active : terms[0]?.key;
  const keyOf = (k: string) => Number(k);

  return (
    <div class="terminal-tabs">
      <ClosableTabs
        class="ttabs-band"
        label={tr('terminal.tabs')}
        keysHint={tr('terminal.tabKeys')}
        tabs={terms.map((x) => {
          const name = tr('terminal.tab', { n: x.n });
          return { key: String(x.key), name, muted: x.ended, ...(x.ended ? { badge: tr('terminal.ended') } : {}), closeLabel: tr('terminal.closeTab', { name }) };
        })}
        active={shown === undefined ? null : String(shown)}
        tabId={(k) => tabId(keyOf(k))}
        controls={(k) => `${tabId(keyOf(k))}-panel`}
        onOpen={(k) => setActive(keyOf(k))}
        onClose={(k) => void close(keyOf(k))}
        trailing={<>
          <Button variant="ghost" size="sm" icon="plus" class="ttab-add" disabled={full} ariaLabel={tr('terminal.another')}
            tip={full ? tr('terminal.full', { max }) : tr('terminal.another')} onClick={add}>
            <span class="ttab-add-label">{tr('terminal.another')}</span>
          </Button>
          {full && <span class="meta ttab-full" role="status">{tr('terminal.full', { max })}</span>}
        </>}
      />
      {terms.length === 0 && <div class="banner" role="status"><span>{tr('terminal.none')}</span></div>}
      {terms.map((x) => (
        <div key={x.key} class="ttab-panel" role="tabpanel" id={`${tabId(x.key)}-panel`} aria-labelledby={tabId(x.key)} hidden={x.key !== shown}>
          <TerminalPanel kind={kind} id={id} n={x.n} {...(place ? { place } : {})} onStatus={(s) => status(x.key, s)} onBusy={() => busy(x.key)} registerAsk={(ask) => { askers.current.set(x.key, ask); }} />
        </div>
      ))}
    </div>
  );
}
