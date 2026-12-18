import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { ApiError, api } from '../api.ts';
import { showToast } from '../toast.ts';
import { Button, Field, Input } from '../design/primitives.tsx';
import type { PageSourceGroup } from '../../../src/shared/chat.ts';
import { TechDetail } from './TechDetail.tsx';

/**
 * A page's new sources to approve, on one card (create_page, try_source; spec 6, «Páginas»): each
 * approval once (a program, a web origin, a connector's tool) with what every source of the page
 * reads through it, in the recipe's words, first; then where from in plain words, a field for each
 * key it names that the person does not keep yet, and its first call folded. One «Permitir» and one
 * «No» for them all; approved, they are kept in Ajustes › Permisos.
 */
export function SourcesApproval({ groups, answer }: { groups: PageSourceGroup[]; answer: (allow: boolean) => Promise<void> }) {
  const tr = t.value;
  // The keys the person does not keep yet, by the approval that names them: typed here.
  const missing = groups.flatMap((g, i) => (g.secrets ?? []).filter((x) => !x.kept).map((x) => ({ group: i, name: x.name })));
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const slot = (m: { group: number; name: string }) => `${m.group}:${m.name}`;
  const allow = async () => {
    setBusy(true);
    try {
      // A program's keys are kept for programs; a web address's, for its origin.
      for (const m of missing) {
        const g = groups[m.group]!;
        await api.keepSourceSecret({ name: m.name, origin: g.kind === 'script' ? 'script' : g.id, value: keys[slot(m)] ?? '' });
      }
    } catch (e) {
      setBusy(false);
      // The server's code says nothing to the person: a store that only reads variables has its own words.
      showToast(tr(e instanceof ApiError && e.message === 'secrets-env' ? 'providers.error.secrets-env-only' : 'ask.source.keyFailed'));
      return;
    }
    await answer(true);
  };
  return (
    <>
      {groups.map((g, i) => (
        <div class="ask-source-group" key={`${g.kind}:${g.id}:${g.tool}`}>
          <ul class="ask-source-list">
            {g.sources.map((s, j) => <li key={j}><strong>«{s.label}»</strong>{s.says ? ` ${s.says}` : ''}</li>)}
          </ul>
          <p class="meta">{fromOf(g)}</p>
          {missing.filter((m) => m.group === i).map((m) => (
            <Field key={slot(m)} label={tr('ask.source.key', { name: m.name })} hint={g.kind === 'script' ? tr('ask.source.keyHintScript') : tr('ask.source.keyHint', { host: hostOf(g.id) })}>
              <Input type="password" autocomplete="off" value={keys[slot(m)] ?? ''} onInput={(e) => setKeys({ ...keys, [slot(m)]: (e.target as HTMLInputElement).value })} />
            </Field>
          ))}
          <TechDetail text={g.kind === 'script' ? scriptDetail(g.detail) : `${g.id} · ${g.tool}\n${JSON.stringify(g.detail, null, 2)}`} />
        </div>
      ))}
      <p class="meta">{tr('ask.sources.again')}</p>
      <div class="actions">
        <Button variant="danger" type="button" disabled={busy} onClick={() => void answer(false)}>{tr('ask.sources.deny')}</Button>
        <Button variant="primary" type="button" disabled={busy || missing.some((m) => !(keys[slot(m)] ?? '').trim())} onClick={() => void allow()}>{tr('ask.sources.allow')}</Button>
      </div>
    </>
  );
}

const hostOf = (origin: string): string => { try { return new URL(origin).host; } catch { return origin; } };

/** Where a group reads from, and what its approval covers, in plain words. */
function fromOf(g: PageSourceGroup): string {
  const tr = t.value;
  const system = g.sources.find((s) => s.system)?.system;
  // «Any argument» only for code of the project; any other command is approved as it is written.
  if (g.kind === 'script' && g.anyArgs) return tr(system ? 'ask.sources.script' : 'ask.sources.scriptPlain', { system: system ?? '', program: g.tool });
  if (g.kind === 'script') return tr(system ? 'ask.sources.scriptExact' : 'ask.sources.scriptExactPlain', { system: system ?? '', program: g.tool });
  if (g.kind === 'http') {
    const host = hostOf(g.id);
    if (g.tool === 'GET') return tr(system ? 'ask.sources.webAny' : 'ask.sources.webAnyPlain', { system: system ?? '', host });
    return tr(system ? 'ask.sources.webPath' : 'ask.sources.webPathPlain', { system: system ?? '', host, request: g.tool });
  }
  return tr(system ? 'ask.sources.connector' : 'ask.sources.connectorPlain', { system: system ?? '', connector: g.id, tool: g.tool });
}

/** A program's technical detail: its command, its variables by the keys they name, and the start of its file. */
function scriptDetail(a: Record<string, unknown>): string {
  const command = Array.isArray(a.command) ? a.command.map(String).join(' ') : '';
  const env = a.env && typeof a.env === 'object' ? Object.entries(a.env as Record<string, unknown>).map(([k, v]) => `${k}=${String(v)}`).join('\n') : '';
  const code = a.code && typeof a.code === 'object' ? a.code as { file?: unknown; text?: unknown } : null;
  return [command, env, code ? `${String(code.file ?? '')}\n${String(code.text ?? '')}` : ''].filter(Boolean).join('\n\n');
}
