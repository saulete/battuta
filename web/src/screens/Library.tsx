import { useEffect, useRef, useState } from 'preact/hooks';
import { t, go, openSession, routeId, routeQuery } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { sessions, projects, projectPathOf } from '../sessions.ts';
import { editInSession } from '../automation.ts';
import { ActionMenu, BannerBar, Button, ColumnSearch, DetailHeader, GroupHeading, ListRow, MasterDetail, TypeLabel, type ActionMenuItem, type ColumnHeadProps } from '../design/primitives.tsx';
import { libraryView, libraryTick, loadLibrary, layerLabel, sameNameText, matches, BLOCKING } from '../library.ts';
import { saveAs } from '../panels/FileViews.tsx';
import { askConfirm } from '../confirm.ts';
import { showToast } from '../toast.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { SkillProposalCard } from '../components/SkillProposalCard.tsx';
import { EDITOR_ID } from './RecipeEditor.tsx';
import { NewPiece } from './automate-new.tsx';
import { AutomateHome, TabLead } from './automate-home/index.ts';
import { AutomatePage, groupInfoLabel, projectFilter, useAutomateHead } from './automate-head.tsx';
import { AutomateCanvas, canvasAddress, type CanvasTab } from './automate-canvas.tsx';
import { SkillVista } from './automate-vista.tsx';
import { PieceEdit } from './automate-edit.tsx';
import type { LibraryLayerView, LibraryPieceView, LibraryView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { isOn } from '../modules.ts';

type Sel = { layer: string; kind: LibraryPieceView['kind']; name: string };
const same = (a: Sel | null, layer: LibraryLayerView, p: LibraryPieceView) => !!a && a.layer === layer.id && a.kind === p.kind && a.name === p.name;

/** One piece in the list, as Rutinas' rows: its name as sessions call it, what it does, and its marks at the right. */
function Row({ layer, p, on, onPick }: { layer: LibraryLayerView; p: LibraryPieceView; on: boolean; onPick: () => void }) {
  const tr = t.value;
  const warn = !!sameNameText(tr, layer, p) || !!p.hiddenByClaudeUser || p.problems.length > 0;
  const marks = [
    ...(p.kind !== 'skill' ? [<TypeLabel key="kind">{tr(`library.kind.${p.kind}`)}</TypeLabel>] : []),
    ...(p.recipe ? [<TypeLabel key="recipe" tone="accent">{tr('library.recipe')}</TypeLabel>] : []),
    ...(!p.enabled ? [<TypeLabel key="off">{tr('library.off')}</TypeLabel>] : []),
  ];
  return (
    <ListRow
      class={`lb-item${p.enabled ? '' : ' is-off'}`}
      selected={on}
      onClick={onPick}
      title={<span class="ds-mono">{p.invocation}</span>}
      subtitle={p.description || undefined}
      badge={warn ? <DesignIcon name="alert" size={14} class="lb-warn" /> : undefined}
      trailing={marks.length ? <span class="lb-item-side">{marks}</span> : undefined}
    />
  );
}

/** What one piece is, where it lives and what to do with it; its file below, as it is. */
function Detail({ layer, p }: { layer: LibraryLayerView; p: LibraryPieceView }) {
  const tr = t.value;
  const [text, setText] = useState<string | null>(null);
  // «Editar» only where the server says it can (a skill or recipe of «Tuya», not a link, a form it can show):
  // a form written by hand that the tab cannot show is not offered a button that would only refuse.
  const [editable, setEditable] = useState(false);
  useEffect(() => {
    let gone = false;
    setText(null);
    void api.library.piece(layer.id, p.kind, p.name).then((x) => { if (!gone) { setText(x.text); setEditable(!!x.editable); } }, () => { if (!gone) { setText(''); setEditable(false); } });
    return () => { gone = true; };
  }, [layer.id, p.kind, p.name, libraryTick.value]);
  const failed = (e: unknown) => showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
  const toggle = () => void api.library.setEnabled(p.kind, p.name, !p.enabled).then(() => loadLibrary(), failed);
  const remove = () => askConfirm({
    title: tr('library.remove'), body: tr('library.removeConfirm', { name: p.name }), action: tr('library.remove'), danger: true,
    onYes: async () => { try { await api.library.remove(p.kind, p.name); showToast(tr('library.removed', { name: p.name })); await loadLibrary(); } catch (e) { failed(e); } },
  });
  const dup = sameNameText(tr, layer, p);
  const blocking = p.problems.some((x) => BLOCKING.has(x));
  // A library layer keeps skills/, agents/ and commands/ inside; the other layers are a skills folder already.
  const where = p.kind === 'skill' ? `${layer.folder}${layer.kind === 'library' ? '/skills' : ''}/${p.name}` : `${layer.folder}/${p.kind === 'agent' ? 'agents' : 'commands'}/${p.name}.md`;
  // «Editar»: in a session's «Automatizar» tab with its form, only where the server says it can open
  // it (a skill or recipe of «Tuya», not a link, a form it can show); off while it opens.
  const canEdit = layer.writable && p.kind === 'skill' && !p.linked && editable && (p.recipe ? isOn('recipes') : true);
  const [opening, setOpening] = useState(false);
  const edit = async () => {
    if (opening) return;
    setOpening(true);
    const projectPath = projectPathOf(routeQuery.value.get('project'));
    try { await editInSession({ kind: p.recipe ? 'recipe' : 'skill', name: p.name, ...(projectPath ? { projectPath } : {}) }); } finally { setOpening(false); }
  };
  const more: ActionMenuItem[] = layer.writable ? [
    ...(p.kind === 'skill' && p.recipe && isOn('recipes') ? [{ label: tr('recipes.proposal.open'), icon: 'recipes' as const, onClick: () => go('recipes', p.name) }] : []),
    { label: tr(p.enabled ? 'library.turnOff' : 'library.turnOn'), icon: 'power', server: true, onClick: toggle },
    { label: tr('library.remove'), icon: 'trash', danger: true, sep: true, onClick: remove },
  ] : [];
  // «Hacer mi copia» (4B): a skill of another layer into «Tuya», where it can be changed.
  const [copying, setCopying] = useState(false);
  const canCopy = !layer.writable && p.kind === 'skill' && !p.linked;
  const copy = async () => {
    if (copying) return;
    setCopying(true);
    try { await api.recipes.copyToOwn(layer.id, p.name); showToast(tr('automate.canvas.copyDone')); await loadLibrary(); }
    catch (e) {
      if (e instanceof ApiError && e.message === 'exists') {
        // Already yours: said, and its copy opened (where it can be changed).
        showToast(tr('recipes.copyExists', { name: p.name }));
        go('library', p.name);
      } else failed(e);
    } finally { setCopying(false); }
  };
  const notes = (
    <>
      {!p.enabled && <span class="meta proposal-note">{tr('library.offHint')}</span>}
      {p.linked && <span class="meta proposal-note">{tr('library.linkedHint')}</span>}
      {dup && <span class="proposal-note warn" role="note"><DesignIcon name="alert" size={14} />{dup}</span>}
      {p.hiddenByClaudeUser && <span class="proposal-note warn" role="note"><DesignIcon name="alert" size={14} />{tr('library.hiddenByClaudeUser')}</span>}
      {p.problems.map((x) => (
        <span key={x} class="proposal-note warn" role="note"><DesignIcon name="alert" size={14} />{tr(`library.problem.${x}` as Key)}{layer.writable && BLOCKING.has(x) && blocking ? ` ${tr('library.notHanded')}` : ''}</span>
      ))}
      {/* A recipe with Recetas off: its form is part of that module, so it is changed with it on. */}
      {layer.writable && p.kind === 'skill' && !p.linked && p.recipe && !isOn('recipes') && <p class="meta" role="note">{tr('library.recipeNeedsModule')}</p>}
    </>
  );
  return (
    <AutomateCanvas
      item={{
        kind: p.kind === 'agent' ? 'agent' : 'skill',
        title: p.title || p.name,
        meta: <>
          <TypeLabel>{layerLabel(tr, layer)}</TypeLabel>
          {!layer.writable && <TypeLabel>{tr('automate.canvas.readOnly')}</TypeLabel>}
          {p.recipe && <TypeLabel tone="accent">{tr('library.recipe')}</TypeLabel>}
        </>,
        readOnly: !canEdit,
        tabs: (canEdit ? ['vista', 'edit'] : ['vista']) as CanvasTab[],
      }}
      tab={(routeQuery.value.get('tab') === 'edit' && canEdit ? 'edit' : 'vista')}
      onTab={(x) => canvasAddress({ tab: x }, { replace: true })}
      actions={canEdit || canCopy || more.length ? <>
        {canEdit && <Button size="sm" ai icon="pencil" disabled={opening} onClick={() => void edit()}>{tr('automate.canvas.editWithAi')}</Button>}
        {canCopy && <Button size="sm" icon="copy" disabled={copying} onClick={() => void copy()}>{tr('automate.canvas.copy')}</Button>}
        {more.length > 0 && <ActionMenu label={tr('automate.moreActions')} items={more} />}
      </> : undefined}
    >
      {text === null ? <p class="ac-lead" role="status">{tr('files.loading')}</p>
        : routeQuery.value.get('tab') === 'edit' && canEdit ? (
          <PieceEdit
            name={p.name}
            kind={p.recipe ? 'recipe' : 'skill'}
            editing={p.editing}
            origin={{ kind: 'library', name: p.name }}
            onGone={() => { void loadLibrary().catch(() => {}); }}
          />
        ) : (
          <SkillVista
            piece={p}
            layer={layerLabel(tr, layer)}
            text={text}
            folder={layer.kind === 'builtin' ? tr('library.layer.builtinFolder') : (layer.kind === 'library' ? where.replace(layer.folder, `…/library/${layer.id}`) : where)}
            notes={notes}
          />
        )}
    </AutomateCanvas>
  );
}

/**
 * Skills (once «Biblioteca»): the skills that reach the sessions, by layer. «Tuya» is Battuta's and is
 * changed by asking a session (rule 6); the project's and Claude Code's own are shown read only.
 * Exportar and Importar move «Tuya» as a zip.
 */
/** Skills, or the new canvas at its address (two screens: neither keeps the other's state). */
export function Library() {
  return routeId.value === EDITOR_ID ? <NewPiece kind="skill" /> : <LibraryList />;
}

function LibraryList() {
  const tr = t.value;
  const automate = useAutomateHead();
  const v = libraryView.value;
  // A project's own layer in the address: the panel's «Ver todas» opens the screen on it,
  // and a reload, «atrás» or a link keep it. Resolved at render, so it holds also when the list of
  // projects arrives a moment after the page.
  const scope = projectPathOf(routeQuery.value.get('project'));
  const scopeName = scope ? projects.value.find((p) => p.path === scope)?.name ?? scope.split(/[\\/]/).pop() ?? '' : '';
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Sel | null>(null);
  // A phone shows one pane: the list, or the detail (a piece).
  const [pane, setPane] = useState<'list' | 'detail'>('list');
  const file = useRef<HTMLInputElement>(null);
  // Back to the list: an address that named a piece lets go of it (a reload does not open it again);
  // MasterDetail takes the focus back to the row.
  const back = () => {
    setPane('list');
    if (routeId.value) go('library', undefined, undefined, { project: routeQuery.value.get('project') });
  };
  const read = () => void loadLibrary().then(() => setFailed(false), () => setFailed(true));
  useEffect(read, []);
  useEffect(() => { if (libraryTick.value) read(); }, [libraryTick.value]);
  // #/library/<name>: that skill of «Tuya» (from a saved proposal's card) or, with a project, of its
  // own layer. Looked up again whenever the list changes: one read before the skill existed (the
  // session's tab loads it) would otherwise leave «Ver la skill» on an empty detail.
  useEffect(() => {
    const n = routeId.value;
    if (!n || !v) return;
    // `?layer=`: that layer's piece (Recetas' «Ver la incluida»), not the first of that name.
    const only = routeQuery.value.get('layer');
    const pool = scope ? v.layers.filter((l) => l.kind === 'project' && l.project?.path === scope) : only ? v.layers.filter((l) => l.id === only) : v.layers;
    // The one chosen by hand, if it has that name and is still listed, stays (the same name lives in «Tuya» and in a project).
    if (sel && sel.name === n && pool.some((l) => l.id === sel.layer && l.pieces.some((p) => p.kind === sel.kind && p.name === n))) return;
    for (const l of pool) {
      const p = l.pieces.find((x) => x.kind === 'skill' && x.name === n);
      if (p) { setSel({ layer: l.id, kind: p.kind, name: p.name }); setPane('detail'); return; }
    }
  }, [routeId.value, v, scope, routeQuery.value.get('layer')]);
  const exportZip = async () => {
    try { saveAs(await api.library.exportZip(), tr('library.exportName')); } catch (e) { showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' })); }
  };
  const importZip = async (f: File) => {
    try {
      const r = await api.library.importZip(f);
      showToast(tr('library.imported', { added: r.added.length, replaced: r.replaced.length, skipped: r.skipped.length }));
      if (r.skipped.length) showToast(tr('library.importSkipped', { list: r.skipped.map((x) => `${x.name} (${tr(`library.problem.${x.why}` as Key)})`).join(', ') }));
      await loadLibrary();
    } catch (e) { showToast(e instanceof Error && e.message === 'nothing-to-import' ? tr('library.importNothing') : tr('library.importFailed', { detail: e instanceof Error ? e.message : '' })); }
  };
  // Filtros › Proyecto: the projects with skills of their own. The piece chosen (or the one the
  // address names) stays in the address while the new choice still lists it.
  const wanted = routeQuery.value.get('project');
  const pickProject = (id: string) => {
    const to = projectPathOf(id || null);
    const name = sel?.name ?? routeId.value;
    const keep = name && v?.layers.some((l) => (!to || (l.kind === 'project' && l.project?.path === to)) && l.pieces.some((p) => p.name === name)) ? name : undefined;
    go('library', keep, undefined, { project: id, layer: keep && !to ? routeQuery.value.get('layer') : null });
  };
  const { filter, chip } = projectFilter({
    paths: (v?.layers ?? []).flatMap((l) => (l.kind === 'project' && l.project && l.pieces.length > 0 ? [l.project.path] : [])),
    wanted,
    wantedName: scopeName || wanted || '',
    name: 'lb-project',
    onPick: pickProject,
  });
  // The same head in every state: Filtros and «···» beside the title, the search and «✦ Nueva skill»
  // under the tabs. «···» and «Nueva skill» write to «Tuya», a layer a project's screen does not show:
  // out of it.
  const head: ColumnHeadProps = {
    ...automate,
    actions: (
      <>
        {filter}
        {!scope && (
          <>
            <ActionMenu
              label={tr('automate.moreActions')}
              items={[
                // Written by hand, with nothing spent (spec 6).
                { label: tr('library.createByHand'), icon: 'pencil', onClick: () => go('library', EDITOR_ID, undefined, { tab: 'edit' }) },
                { label: tr('library.export'), icon: 'download', sep: true, onClick: () => void exportZip() },
                { label: tr('library.import'), icon: 'paperclip', onClick: () => file.current?.click() },
              ]}
            />
            <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; (e.target as HTMLInputElement).value = ''; if (f) void importZip(f); }} />
          </>
        )}
      </>
    ),
    tools: (
      <>
        <ColumnSearch value={q} placeholder={tr('library.search')} onInput={setQ} />
        {!scope && <Button variant="primary" size="sm" ai onClick={() => go('library', EDITOR_ID)}>{tr('library.new')}</Button>}
      </>
    ),
    chips: chip ?? undefined,
  };
  if (!v) {
    return (
      <AutomatePage head={head} class="lb-screen" busy={!failed}>
        {failed && <BannerBar tone="amber" action={<Button size="sm" onClick={read}>{tr('library.retry')}</Button>}>{tr('library.loadFailed')}</BannerBar>}
      </AutomatePage>
    );
  }
  // «Tuya» is not among the layers of a project's screen: the piece the address names, if it is not
  // in that project's layer, is said instead of opened from another.
  const asked = routeId.value;
  const outside = scope && asked && !v.layers.some((l) => l.kind === 'project' && l.project?.path === scope && l.pieces.some((p) => p.name === asked)) ? asked : null;
  // A piece of a layer the project's screen leaves out (chosen before the filter) is not shown in it.
  const chosen = outside || (scope && sel && !v.layers.some((l) => l.id === sel.layer && l.kind === 'project' && l.project?.path === scope)) ? null : findSel(v, sel);
  // Claude Code's own skills (~/.claude/skills), only when there are some: an empty section with a system path says nothing.
  const layers = v.layers.filter((l) => l.kind === 'library' || l.pieces.length > 0);
  // One project: its layer alone; its chip (or Filtros) takes the project out of the address. Else
  // the groups Recetas and Skills share, in one order: Tuyas, Tuyas en Claude Code, the projects',
  // Incluidas en Battuta.
  const visible = (scope ? layers.filter((l) => l.kind === 'project' && l.project?.path === scope) : layers)
    .map((l, i) => ({ l, i }))
    .sort((a, b) => GROUP_ORDER[a.l.kind] - GROUP_ORDER[b.l.kind] || a.i - b.i)
    .map(({ l }) => l);
  const pick = (l: LibraryLayerView, p: LibraryPieceView) => { setSel({ layer: l.id, kind: p.kind, name: p.name }); setPane('detail'); };
  // The recipes included in Battuta live in Recetas (spec 6): said in Tuyas' ⓘ, not listed here.
  const kitInRecipes = v.layers.flatMap((l) => l.pieces.filter((p) => kitRecipe(l, p))).length;
  const searching = q.trim() !== '';
  const kitMatches = searching ? v.layers.flatMap((l) => l.pieces.filter((p) => kitRecipe(l, p) && matches(p, q))).length : 0;
  const groups = visible.map((l) => {
    const listed = l.pieces.filter((p) => !kitRecipe(l, p));
    return { l, listed, shown: listed.filter((p) => matches(p, q)) };
  // Each only with something; «Tuyas» also empty (it says how one is made), unless a search leaves it out.
  }).filter((g) => (searching ? g.shown.length > 0 : g.l.kind === 'library' || g.listed.length > 0));
  const infoOf = (l: LibraryLayerView): string => {
    if (l.kind === 'library') {
      const kit = kitInRecipes === 0 ? '' : kitInRecipes === 1 ? tr('library.kitInRecipesOne') : tr('library.kitInRecipes', { n: kitInRecipes });
      return [tr('library.layer.userHint'), kit].filter(Boolean).join(' ');
    }
    return tr(l.kind === 'project' ? 'library.layer.projectHint' : l.kind === 'builtin' ? 'library.layer.builtinHint' : 'library.layer.claudeUserHint');
  };
  return (
    <MasterDetail
      class="lb-screen"
      listLabel={tr('library.title')}
      pane={outside ? 'detail' : pane}
      onBack={back}
      backLabel={tr('automate.backTo', { name: tr('library.title') })}
      head={{ ...head, notices: <BridgeBanner v={v} /> }}
      list={(
        <div class="lb-list">
          {!searching && <TabLead tab="skills" />}
          {v.proposals.length > 0 && (
            <section class="lb-group" aria-labelledby="lb-group-proposals">
              <GroupHeading id="lb-group-proposals" label={tr('automate.group.proposals')} count={v.proposals.length} />
              {v.proposals.map((p) => {
                const s = sessions.value.find((x) => x.id === p.sessionId);
                return (
                  <div key={p.id} class="lb-proposal">
                    <SkillProposalCard item={{ kind: 'skill-proposal', id: p.id, skill: p.draft, status: 'waiting' }} />
                    {s && <Button variant="link" class="meta" type="button" onClick={() => openSession(s.id, { from: { kind: 'library', name: p.draft.name } })}>{tr('library.proposal.fromSession')}: {s.name}</Button>}
                  </div>
                );
              })}
            </section>
          )}
          {scope && !visible.length && <p class="meta lb-note">{tr('library.noneInProject', { name: scopeName })}</p>}
          {groups.map(({ l, listed, shown }, i) => {
            const label = groupLabel(tr, l);
            return (
              <section key={l.id} class="lb-group" aria-labelledby={`lb-group-${i}`}>
                <GroupHeading
                  id={`lb-group-${i}`}
                  label={label}
                  count={shown.length}
                  info={infoOf(l)}
                  infoLabel={groupInfoLabel(label)}
                  end={l.writable ? undefined : tr('library.readOnly')}
                />
                {shown.map((p) => <Row key={`${p.kind}:${p.name}`} layer={l} p={p} on={same(sel, l, p)} onPick={() => pick(l, p)} />)}
                {!listed.length && <p class="meta lb-note">{tr(l.kind === 'library' ? 'library.emptyUser' : 'library.emptyClaudeUser')}</p>}
              </section>
            );
          })}
          {/* Words that match nothing in any group: said once, never empty groups. Words that match a
              recipe included in Battuta: where it lives (Tuyas' ⓘ, which says it, may be out of the list). */}
          {searching && visible.length > 0 && !groups.length && <p class="meta lb-note">{tr('library.noMatch', { q })}</p>}
          {searching && !scope && kitMatches > 0 && (
            <Button variant="link" class="lb-note lb-kit-link" type="button" onClick={() => go('recipes')}>{kitMatches === 1 ? tr('library.kitInRecipesOne') : tr('library.kitInRecipes', { n: kitMatches })}</Button>
          )}
        </div>
      )}
      detail={outside ? (
        // The address names a piece «Tuya» has, not this project: said; the project's chip is the way back to every layer.
        <div class="rt-detail2"><span class="meta">{tr('library.notInProject', { name: outside, project: scopeName })}</span></div>
      ) : chosen ? <Detail layer={chosen.layer} p={chosen.piece} /> : <AutomateHome tab="skills" />}
      bareDetail={!outside}
    />
  );
}

/** The order of the groups, the same as Recetas': Tuyas, Tuyas en Claude Code, the projects', Incluidas en Battuta. */
const GROUP_ORDER: Record<LibraryLayerView['kind'], number> = { library: 0, 'claude-user': 1, project: 2, builtin: 3 };

/** A layer's name as a group of the list, the same words as Recetas' groups. */
function groupLabel(tr: typeof t.value, l: LibraryLayerView): string {
  if (l.kind === 'library') return tr('automate.group.mine');
  if (l.kind === 'claude-user') return tr('automate.group.claudeUser');
  if (l.kind === 'project') return tr('automate.group.project', { name: l.project?.name ?? '' });
  return tr('automate.group.builtin');
}

/** A recipe included in Battuta, shown in Recetas instead of here (only while Recetas is on: the server sends none otherwise). */
const kitRecipe = (l: LibraryLayerView, p: LibraryPieceView): boolean => l.kind === 'builtin' && p.recipe && isOn('recipes');

function findSel(v: LibraryView, sel: Sel | null): { layer: LibraryLayerView; piece: LibraryPieceView } | null {
  if (!sel) return null;
  const layer = v.layers.find((l) => l.id === sel.layer);
  const piece = layer?.pieces.find((p) => p.kind === sel.kind && p.name === sel.name);
  return layer && piece ? { layer, piece } : null;
}

/** The bridge's state when it needs saying: blocked, not loaded, or an old claude. */
export function BridgeBanner({ v }: { v: LibraryView }) {
  const tr = t.value;
  const b = v.bridge;
  const lines: string[] = [];
  if (b.state === 'blocked') lines.push(tr('library.bridge.blocked'));
  if (b.state === 'broken') lines.push(tr('library.bridge.broken'));
  if (b.claude.tooOld) lines.push(tr(b.claude.usingBundled ? 'library.bridge.oldClaude' : 'library.bridge.oldForced', { version: b.claude.version ?? '', min: b.claude.min }));
  if (!lines.length) return null;
  return <BannerBar tone="amber">{lines.map((l) => <span key={l} class="lb-bridge-line">{l}</span>)}</BannerBar>;
}
