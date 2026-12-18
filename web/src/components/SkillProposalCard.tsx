import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { t, go } from '../store.ts';
import { Button, StatusBadge } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { libraryView, loadLibrary } from '../library.ts';
import { SkillDiff } from './SkillDiff.tsx';
import { recipeTitle } from '../../../src/shared/recipes.ts';
import { showToast } from '../toast.ts';
import { DesignIcon } from '../design/Icon.tsx';
import type { ChatItem } from '../../../src/shared/chat.ts';
import { isOn } from '../modules.ts';
import { automationViews } from '../automation.ts';
import { pieceStaleness } from '../../../src/shared/proposal-staleness.ts';
import { PIECE_FIELD } from '../proposal-words.ts';

/**
 * A skill a session proposed for the Library with propose_skill (like the routine's
 * card): its name as sessions will call it, what it does, new or a change, the instructions to read;
 * Guardar en la Biblioteca · Descartar. Nothing is written until the user says so.
 */
export function SkillProposalCard({ item, sessionId, lost, askAgain }: { item: Extract<ChatItem, { kind: 'skill-proposal' }>; sessionId?: string; lost?: boolean; askAgain?: ComponentChildren }) {
  const tr = t.value;
  const libraryOn = isOn('library');
  const v = libraryView.value;
  // In a chat, only a proposal of that session's own (a mark can name any id).
  const proposal = v?.proposals.find((p) => p.id === item.id && (!sessionId || p.sessionId === sessionId));
  // What Battuta keeps; the chat's copy, drawn again from the transcript, only shows.
  const d = proposal?.draft ?? item.skill;
  // What it still asks for: the piece already has what the change says, whole or in part.
  const stale = pieceStaleness(d);
  const missingWords = stale?.state === 'partial' ? stale.missing.map((x) => tr(PIECE_FIELD[x])) : [];
  // A recipe (propose_recipe): the same card, with its form and the Recetas words.
  const rec = d.recipe;
  // A change of a recipe: its form as it is now, to show what changes.
  const old = d.before?.recipe;
  const removed = rec && old ? old.fields.filter((f) => !rec.fields.some((x) => x.id === f.id)) : [];
  const fieldLine = (f: { title: string; description?: string; options?: (string | { value: string; label: string })[] }) =>
    `${f.title} · ${f.options ? tr('recipes.proposal.options', { list: f.options.map((o) => (typeof o === 'string' ? o : o.label)).join(', ') }) : tr('recipes.proposal.text')}${f.description ? ` — ${f.description}` : ''}`;
  // A change opens with what changes in view: the card is the only yes before it is written.
  const [open, setOpen] = useState(d.replaces && item.status === 'waiting');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (libraryOn && !libraryView.value) void loadLibrary().catch(() => {}); }, [libraryOn]);
  // Waiting in the chat but no longer in Battuta: said so, no buttons. Not loaded yet: waiting,
  // unless the card was drawn again from the transcript: that one waits for the list.
  // Biblioteca off: nothing can be saved, so nothing to press (and the line does not count it).
  // `lost` (the chat knows): it was lost in a restart, never answered nor proposed again.
  const live = libraryOn && item.status === 'waiting' && (v ? !!proposal : !item.restored);
  // A proposal that went to the session's «Automatizar» draft (never «Esperan tu sí»): the card says
  // it is there, or that the piece was saved from it; the tab is where it is dealt with.
  const tabView = sessionId ? automationViews.value[sessionId] : undefined;
  const inTab = tabView?.draft?.pieceProposal?.id === item.id;
  const madeInTab = !inTab && !proposal && !!tabView?.creations.some((c) => c.kind !== 'routine' && !c.missing && c.id === d.name);
  const clash = v?.layers.filter((l) => l.kind !== 'library' && l.pieces.some((p) => p.kind === 'skill' && p.name === d.name)) ?? [];
  const failed = (e: unknown) => showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
  const act = async (fn: () => (Promise<unknown>), ok?: string) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); if (ok) showToast(ok); } catch (e) { failed(e); } finally { setBusy(false); }
  };
  return (
    <div class={`panel proposal skill-proposal${rec ? ' recipe-proposal' : ''}`} data-proposal-id={item.id} tabIndex={-1} role="group" aria-label={rec ? recipeTitle(d.name, rec.title) : `/battuta:${d.name}`}>
      <div class="proposal-head">
        <DesignIcon name={rec ? 'recipes' : 'book'} size={15} />
        {rec && old && old.title !== rec.title && <del class="sk-del">{recipeTitle(d.name, old.title)}</del>}
        {rec && <span class="proposal-name">{recipeTitle(d.name, rec.title)}</span>}
        <span class={`proposal-name mono${rec ? ' meta' : ''}`}>/battuta:{d.name}</span>
        <span class="cat">{tr(rec ? 'recipes.proposal.title' : 'library.proposal.title')}</span>
        <StatusBadge tone={d.replaces ? 'accent' : 'neutral'}>{tr(d.replaces ? 'library.proposal.replaces' : 'library.proposal.new')}</StatusBadge>
        {stale?.state === 'applied' && <StatusBadge tone="green">{tr('library.proposal.applied')}</StatusBadge>}
      </div>
      {d.before && d.before.description !== d.description
        ? <div class="sk-desc"><del class="sk-del">{d.before.description}</del> <ins class="sk-add">{d.description}</ins></div>
        : <div class="sk-desc">{d.description}</div>}
      {d.why && <span class="meta proposal-note">{d.why}</span>}
      {rec && (
        <dl class="proposal-grid">
          <dt>{tr('recipes.proposal.fields')}</dt>
          <dd>
            {rec.fields.length || removed.length ? (
              <ul class="rc-prop-fields">
                {rec.fields.map((f) => {
                  // A change: what is new, what changes (the old one struck through) and what goes.
                  const was = old?.fields.find((x) => x.id === f.id);
                  const changed = !!was && fieldLine(was) !== fieldLine(f);
                  return (
                    <li key={f.id}>
                      {changed && <><del class="sk-del">{fieldLine(was)}</del><br /></>}
                      <span class={old && !was ? 'sk-add' : changed ? 'sk-add' : undefined}>{fieldLine(f)}</span>
                    </li>
                  );
                })}
                {removed.map((f) => <li key={`-${f.id}`}><del class="sk-del">{fieldLine(f)}</del></li>)}
              </ul>
            ) : tr('recipes.proposal.noFields')}
          </dd>
          <dt>{tr('recipes.attachments')}</dt><dd>
            {old && old.needsFiles !== rec.needsFiles && <><del class="sk-del">{old.needsFiles ? tr('recipes.proposal.files') : tr('recipes.attachmentsHint')}</del> </>}
            {rec.needsFiles ? tr('recipes.proposal.files') : tr('recipes.attachmentsHint')}
          </dd>
          <dt>{tr('recipes.indications')}</dt><dd>{tr('recipes.indicationsHint')}</dd>
          {rec.modelMayUse && <><dt>{tr('library.inSessions')}</dt><dd>{tr('recipes.proposal.modelMayUse')}</dd></>}
        </dl>
      )}
      {clash.length > 0 && (
        <span class="proposal-note warn" role="note"><DesignIcon name="alert" size={14} />
          {tr('library.sameName', { where: clash.map((l) => (l.kind === 'project' ? tr('library.whereProject', { name: l.project?.name ?? '' }) : tr('library.whereClaudeUser'))).join(', '), name: d.name })}
        </span>
      )}
      <Button variant="link" class="sk-toggle" type="button" ariaExpanded={open} onClick={() => setOpen(!open)}>
        <DesignIcon name={open ? 'chevron-down' : 'chevron-right'} size={13} />{tr('library.proposal.instructions')}
      </Button>
      {open && (d.before ? <SkillDiff before={d.before.instructions} after={d.instructions} /> : <pre class="sk-pre">{d.instructions}</pre>)}
      {live && stale?.state === 'partial' && <span class="proposal-note" role="note">{tr('library.proposal.partial', { list: missingWords.join(', ') })}</span>}
      {live ? (stale?.state === 'applied' ? (
        <div class="actions">
          <Button variant="primary" type="button" disabled={busy} onClick={() => void act(() => api.library.discard(item.id))}>{tr('library.proposal.discard')}</Button>
          <span class="spacer" />
          <Button variant="ghost" type="button" disabled={busy} onClick={() => void act(() => api.library.accept(item.id), rec ? tr('recipes.proposal.savedToast') : tr('library.proposal.savedToast', { name: d.name }))}>{tr('library.proposal.saveAnyway')}</Button>
        </div>
      ) : (
        <div class="actions">
          <Button variant="primary" type="button" disabled={busy} onClick={() => void act(() => api.library.accept(item.id), rec ? tr('recipes.proposal.savedToast') : tr('library.proposal.savedToast', { name: d.name }))}>{tr(stale?.state === 'partial' ? 'library.proposal.saveMissing' : 'library.proposal.save')}</Button>
          <span class="spacer" />
          <Button variant="ghost" type="button" disabled={busy} onClick={() => void act(() => api.library.discard(item.id))}>{tr('library.proposal.discard')}</Button>
        </div>
      )) : item.status === 'waiting' && item.restored && !v ? (
        /* Drawn again from the transcript, Battuta's list not read yet: nothing said until it is. */
        null
      ) : (
        <div class="actions">
          <StatusBadge tone={item.status === 'saved' || madeInTab ? 'green' : 'neutral'}>{tr(item.status === 'saved' || madeInTab ? 'library.proposal.saved' : item.status === 'discarded' ? 'library.proposal.discarded' : !libraryOn ? 'library.proposal.moduleOff' : inTab ? 'routines.proposal.inTab' : lost ? 'session.proposalLost' : 'library.proposal.gone')}</StatusBadge>
          {(item.status === 'saved' || madeInTab) && <Button variant="link" type="button" onClick={() => go(rec && isOn('recipes') ? 'recipes' : 'library', d.name)}>{tr(rec ? 'recipes.proposal.open' : 'library.proposal.open')}</Button>}
          {lost && askAgain && <><span class="spacer" />{askAgain}</>}
        </div>
      )}
    </div>
  );
}
