import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { FlowInputView, FlowProposalView, IncludedFlowCardView, IncludedFlowView } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { ApiError, api } from '../../api.ts';
import { go, routeId, routeQuery, t } from '../../store.ts';
import { flowSchedule, includedFlowOf } from '../../../../src/kit/flows.ts';
import { includedFlows, loadIncludedFlows } from '../../included-flows.ts';
import { useKeptForm } from '../../automate-kept.ts';
import { RunFacts } from '../../builder/RunFacts.tsx';
import { projects } from '../../sessions.ts';
import { showToast } from '../../toast.ts';
import { Button, Dialog, Field, GroupHeading, Input, Select } from '../../design/primitives.tsx';
import { StepEnclosureNotice } from '../../components/StepEnclosure.tsx';
import { FlowSteps, stepsSummary } from '../../components/FlowSteps.tsx';
import { FolderPicker } from '../../components/FolderPicker.tsx';
import { folderOf } from '../../components/flow-choices/index.ts';
import { groupInfoLabel } from '../automate-head.tsx';
import './included-flows.css';

/**
 * «Incluidos en Battuta» in Flujos (plan of Flujos, C4): the kit's flow with what it does in one
 * line, «Usar» and «Ver cómo funciona». «Usar» asks only what this flow has to be completed with —
 * the project, each thing that enters and where it leaves the sheet — and the last two are chosen
 * with the picker anywhere on this computer, inside or outside the project: the flow's own
 * `entradas` say which are folders and which are files, with their extensions. «Ver cómo funciona»
 * starts the real demo in a project of Battuta's own. Everything the flow's files say is painted as
 * text; no path here is written by the page.
 */

/** What the server says a form or the demo could not do, in the person's words. */
function said(e: unknown, tr: typeof t.value): string {
  const code = e instanceof ApiError ? e.message : '';
  const body = e instanceof ApiError && e.body && typeof e.body === 'object' ? e.body as { errors?: { message?: string }[]; reason?: string } : null;
  const detail = body?.errors?.[0]?.message ?? '';
  switch (code) {
    case 'no-assistant': return tr('flows.included.form.noModel');
    case 'exists': return tr('flows.included.form.exists');
    case 'changed': return tr('flows.included.form.changed');
    case 'invalid': return tr('flows.included.form.cardFailed', { detail });
    case 'flow-input': return tr(body?.reason === 'not-accepted' ? 'flows.included.form.badFile' : 'flows.included.form.pickAgain');
    case 'flow-output': return tr('flows.included.form.pickFolderAgain');
    case 'needs-confirmation': return tr('flows.included.demo.needsBox');
    default: return tr('flows.included.form.failed', { detail });
  }
}

/** The fact that a card has no model for an AI step: the form says so before «Crear». */
const noModel = (card: FlowProposalView): boolean => card.steps.some((s) => s.kind === 'ai' && !s.ai?.model);

/** «Usar» on an included flow: the project, each thing that enters, where it leaves and the card. */
function UseForm({ flow, name, onClose, onCreated, onSeeHow }: { flow: IncludedFlowView; name: string; onClose: () => void; onCreated: () => void; onSeeHow: () => void }) {
  const tr = t.value;
  const list = projects.value.filter((p) => p.exists && !p.hidden && !p.deleted).sort((a, b) => Number(!!b.demo) - Number(!!a.demo) || b.lastActivity - a.lastActivity);
  // The project of the address (the list's filter), as the box; what was filled comes back after «Ver cómo funciona».
  const wanted = routeQuery.value.get('project');
  const form = useKeptForm(`use-${flow.id}`, () => ({ project: '', paths: {} as Record<string, string>, out: '', time: flow.time }));
  const { paths, out, time } = form.value;
  const project = (list.find((p) => p.path === form.value.project) ?? list.find((p) => p.id === wanted) ?? list[0])?.path ?? '';
  // With its project, so it never comes back in another one.
  const fill = (patch: Partial<typeof form.value>) => form.change({ project, ...patch });
  const cancel = () => { form.drop(); onClose(); };
  const [picking, setPicking] = useState<{ id: string } | 'out' | null>(null);
  const [card, setCard] = useState<FlowProposalView | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => { first.current?.focus(); }, []);

  // The card is the flow itself: it needs the project for its draft, not the places (they are the person's).
  useEffect(() => {
    if (!project) { setCard(null); return; }
    let on = true;
    setCard(null);
    setLoading(true);
    setFailed(null);
    void api.includedCard(flow.id, { projectPath: project, inputs: {}, output: '' })
      .then((x) => { if (on) setCard(x.card); }, (e: unknown) => { if (on) { setCard(null); setFailed(said(e, tr)); } })
      .finally(() => { if (on) setLoading(false); });
    return () => { on = false; };
  }, [project, flow.id]);

  // Another flow, another version: the earlier box does not count (the server would ask again too).
  useEffect(() => { setChecked(false); }, [card?.print]);
  const entries = card ? card.inputs ?? (card.input ? [card.input] : []) : [];
  const picked = entries.every((e) => !!paths[e.id]);
  const needsOut = card?.output != null;
  const ready = !!project && !!card && picked && (!needsOut || !!out) && !!time;
  const needsBox = card?.enclosure.needsConfirmation === true;
  const missingModel = card ? noModel(card) : false;
  const canCreate = ready && !missingModel && (!needsBox || checked) && !busy && !loading;

  const create = async (e: Event) => {
    e.preventDefault();
    if (!card || !canCreate) return;
    setBusy(true);
    setFailed(null);
    try {
      const made = await api.includedUse(flow.id, {
        projectPath: project, inputs: paths, output: out, time, flowPrint: card.print, ...(needsBox ? { confirm: checked } : {}),
      });
      showToast(tr('flows.included.form.created'), undefined);
      form.drop();
      onCreated();
      go('flows', `r-${made.routineId}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.message === 'flow-changed' && err.body && typeof err.body === 'object' && 'card' in err.body) {
        setCard((err.body as { card: FlowProposalView }).card);
        setChecked(false);
      }
      setFailed(said(err, tr));
    } finally { setBusy(false); }
  };

  const pick = (path: string) => {
    if (picking === 'out') fill({ out: path });
    else if (picking) fill({ paths: { ...paths, [picking.id]: path } });
    setPicking(null);
  };
  const idp = `fi-${flow.id}`;
  // Each place says in a short question what it is, and in the flow's own words what goes there.
  const entryLabel = (e: FlowInputView): string => e.explica;
  const outLabel = card?.output?.explica ?? tr('flows.included.form.out');
  const place = (id: string, question: string, help: string, path: string, isOpen: boolean, toggle: () => void) => (
    <Field key={id} id={`${idp}-${id}`} label={question} hint={help}>
      <div class="fi-place">
        <span class={path ? 'mono ellipsis' : 'meta'}>{path || tr('flows.choices.none')}</span>
        <Button type="button" ariaExpanded={isOpen} ariaLabel={`${tr(path ? 'flows.choices.change' : 'flows.choices.pick')} ${question} ${help}`} onClick={toggle}>{tr(path ? 'flows.choices.change' : 'flows.choices.pick')}</Button>
      </div>
    </Field>
  );
  const kit = includedFlowOf(flow.id);
  const pickingEntry = picking && picking !== 'out' ? entries.find((e) => e.id === picking.id) ?? null : null;

  return (
    <Dialog size="wide" title={tr('flows.included.form.title', { name })} closeLabel={tr('flows.included.form.cancel')} onClose={cancel}>
      <form class="fi-form" aria-label={tr('flows.included.form.title', { name })} onSubmit={(e) => void create(e)}>
        <p class="meta ds-meta">{tr('flows.included.form.lead')}</p>
        {list.length === 0 ? <p class="meta" role="status">{tr('flows.included.form.noProject')}</p> : (
          <>
            <Field id={`${idp}-project`} label={tr('flows.included.form.project')}>
              <Select ref={first} value={project} onChange={(e) => { fill({ project: (e.target as HTMLSelectElement).value, paths: {}, out: '' }); setPicking(null); setCard(null); }}>
                {list.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
              </Select>
            </Field>
            {loading && <p class="meta" role="status">{tr('flows.included.form.cardLoading')}</p>}
            {card && (
              <div class="fi-places">
                {entries.map((e) => place(
                  e.id, tr(e.kind === 'file' ? 'flows.choices.inputFile' : 'flows.choices.inputFolder'), entryLabel(e), paths[e.id] ?? '',
                  pickingEntry?.id === e.id, () => setPicking(pickingEntry?.id === e.id ? null : { id: e.id }),
                ))}
                {needsOut && place('out', tr('flows.choices.output'), outLabel, out, picking === 'out', () => setPicking(picking === 'out' ? null : 'out'))}
              </div>
            )}
            {picking && card && (
              <FolderPicker
                start={picking === 'out' ? out || project : paths[picking.id] ? folderOf(paths[picking.id]!) : project}
                files={pickingEntry?.kind === 'file'}
                {...(pickingEntry?.accept ? { accept: pickingEntry.accept } : {})}
                onPick={(path) => pick(path)}
                onClose={() => setPicking(null)}
              />
            )}
            <Field id={`${idp}-time`} label={tr('flows.included.form.time')}>
              <Input type="time" required value={time} onInput={(e) => fill({ time: (e.target as HTMLInputElement).value })} />
            </Field>
          </>
        )}
        {card && (
          <div class="fi-card">
            <h3 class="fi-card-summary">{tr('flows.flowCard.steps')} <span class="meta">· {stepsSummary(card.steps)}</span></h3>
            <FlowSteps steps={card.steps} noun={card.noun} variant="inline" />
            {missingModel && (
              <p class="fi-note" role="status">
                {tr('flows.included.form.noModel')} <Button type="button" variant="link" onClick={() => go('settings', 'models')}>{tr('flows.included.form.prepare')}</Button>
              </p>
            )}
            {card.enclosure.hasCode && (
              <StepEnclosureNotice
                steps={card.enclosure}
                {...(needsBox ? { confirm: { checked, onChange: setChecked } } : {})}
              />
            )}
          </div>
        )}
        {/* Before «Crear»: when it will run, what it spends and how to see it work without your own files. */}
        {card && (
          <RunFacts
            schedule={kit ? flowSchedule(kit, time) : null}
            spends={card.steps.some((s) => s.kind === 'ai') ? 'flow-ai' : 'flow-code'}
            missed="once"
            tryIt={<>{tr('routines.facts.tryFlow')} <Button type="button" variant="link" size="sm" onClick={onSeeHow}>{tr('flows.included.how')}</Button></>}
          />
        )}
        {failed && <p class="error" role="alert">{failed}</p>}
        <div class="actions">
          <Button type="submit" variant="primary" size="sm" disabled={!canCreate}>{tr(busy ? 'flows.included.form.creating' : 'flows.included.form.create')}</Button>
          <Button type="button" size="sm" onClick={cancel}>{tr('flows.included.form.cancel')}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** «Ver cómo funciona»: what the demo is, the box where it is needed, and its start, open or removal. */
function DemoDialog({ flow, onClose, onGone, onChanged }: { flow: IncludedFlowView; onClose: () => void; /** It went on to its routine. */ onGone: () => void; onChanged: () => void }) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const demo = flow.demo;
  const needsBox = flow.enclosure.needsConfirmation;
  const start = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const made = await api.includedDemo(flow.id, needsBox && checked);
      showToast(tr('flows.included.demo.running'), undefined);
      onChanged();
      onGone();
      go('flows', `r-${made.routineId}`, undefined, { tab: 'runs' });
    } catch (e) {
      setCode(e instanceof ApiError ? e.message : null);
      setFailed(said(e, tr));
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await api.includedRemoveDemo(flow.id);
      showToast(tr('flows.included.demo.deleted'), undefined);
      onChanged();
      onClose();
    } catch (e) {
      setFailed(e instanceof ApiError && e.message === 'not-demo' ? tr('flows.included.demo.exists') : tr('flows.included.demo.deleteFailed', { detail: e instanceof Error ? e.message : '' }));
      setBusy(false);
    }
  };
  const demoName = tr('flows.included.demoProject');
  return (
    <Dialog
      title={tr('flows.included.demo.title')}
      closeLabel={tr('flows.included.demo.cancel')}
      onClose={onClose}
      actions={<>
        {demo && <Button type="button" variant="link" onClick={() => { onGone(); go('flows', `r-${demo.routineId}`, undefined, { tab: 'runs' }); }}>{tr('flows.included.demo.open')}</Button>}
        {demo && <Button type="button" onClick={() => void remove()} disabled={busy}>{tr(busy ? 'flows.included.demo.deleting' : 'flows.included.demo.delete')}</Button>}
        <Button type="button" onClick={onClose}>{tr('flows.included.demo.cancel')}</Button>
        <Button type="button" variant="primary" disabled={busy || (needsBox && !checked)} onClick={() => void start()}>{tr(busy ? 'flows.included.demo.starting' : demo ? 'flows.included.demo.again' : 'flows.included.demo.start')}</Button>
      </>}
    >
      <div class="fi-demo">
        {demo ? <p class="meta">{tr('flows.included.demo.there', { project: demoName })}</p> : <p>{tr('flows.included.demo.lead')}</p>}
        <p class="meta ds-meta">{tr('flows.included.demo.project', { name: demoName })}</p>
        {!demo && <p class="meta ds-meta">{tr('flows.included.demo.cost')}</p>}
        {flow.enclosure.hasCode && (
          <StepEnclosureNotice steps={flow.enclosure} cases={tr('flows.included.demoProject')} {...(needsBox ? { confirm: { checked, onChange: setChecked } } : {})} />
        )}
        {code === 'no-assistant'
          ? <p class="fi-note" role="status">{tr('flows.included.demo.noAssistant')} <Button type="button" variant="link" onClick={() => go('settings', 'models')}>{tr('flows.included.demo.prepare')}</Button></p>
          : failed && <p class="error" role="alert">{failed}</p>}
      </div>
    </Dialog>
  );
}

const idOfUse = (f: IncludedFlowView) => `fl-use-${f.id}`;

/** The group «Incluidos en Battuta»: the kit's flows, what each does and the two ways to start. */
export function IncludedFlows(): VNode | null {
  const tr = t.value;
  const flows = includedFlows.value;
  // `over`: opened from «Usar», whose address stays; closing it brings the form back as it was.
  const [demo, setDemo] = useState<{ flow: IncludedFlowView; over: boolean } | null>(null);
  const reload = () => void loadIncludedFlows();
  useEffect(reload, []);
  // «Usar» has its own address, `#/flows/use-<id>`, so Automatizar's home opens the same form.
  const using = flows.find((f) => `use-${f.id}` === routeId.value) ?? null;
  const goTo = (key?: string) => go('flows', key, undefined, { project: routeQuery.value.get('project') });
  // Opened from the home, the form has no button of its own to give the focus back to: its «Usar» here.
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (using) { last.current = idOfUse(using); return; }
    const button = last.current;
    last.current = null;
    if (button && document.activeElement === document.body) document.getElementById(button)?.focus();
  }, [using?.id]);
  useEffect(() => { if (!using) setDemo((d) => (d?.over ? null : d)); }, [using?.id]);
  if (!flows.length) return null;
  const title = (f: IncludedFlowView) => tr(`flows.included.${f.id}.title` as Key);
  return (
    <section class="rt-lgroup rt-templates" aria-labelledby="fl-included-title">
      <GroupHeading
        id="fl-included-title"
        label={tr('flows.included.title')}
        count={flows.length}
        info={tr('flows.included.lead')}
        infoLabel={groupInfoLabel(tr('flows.included.title'))}
      />
      {flows.map((f) => (
        <div key={f.id} class="rt-template">
          <div class="rt-template-head">
            <span class="rt-template-text">
              <span class="rt-card-name">{title(f)}</span>
              <span class="meta">{tr(`flows.included.${f.id}.line` as Key)}</span>
            </span>
            <span class="actions">
              <Button size="sm" variant="primary" id={idOfUse(f)} ariaLabel={tr('flows.included.useLabel', { name: title(f) })} onClick={() => goTo(`use-${f.id}`)}>{tr('flows.included.use')}</Button>
              <Button size="sm" variant="ghost" ariaLabel={tr('flows.included.howLabel', { name: title(f) })} onClick={() => setDemo({ flow: f, over: false })}>{tr('flows.included.how')}</Button>
            </span>
          </div>
        </div>
      ))}
      {using && !demo?.over && <UseForm flow={using} name={title(using)} onClose={() => goTo()} onCreated={reload} onSeeHow={() => setDemo({ flow: using, over: true })} />}
      {demo && <DemoDialog flow={demo.flow} onClose={() => setDemo(null)} onGone={() => { if (!demo.over) setDemo(null); }} onChanged={reload} />}
    </section>
  );
}
