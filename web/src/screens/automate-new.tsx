import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { SessionOrigin } from '../session-origin.ts';
import { Composer } from '../components/composer/Composer.tsx';
import { Button, PaperSheet, ReadingBody, useMedia } from '../design/primitives.tsx';
import { NARROW_QUERY } from '../design/layout.ts';
import { projects } from '../sessions.ts';
import { go, openSession, routeQuery, t } from '../store.ts';
import { AutomatePage, useAutomateHead } from './automate-head.tsx';
import { AutomateCanvas } from './automate-canvas.tsx';
import { RecipeEditor, EDITOR_ID } from './RecipeEditor.tsx';
import { NewRoutine } from './NewRoutine.tsx';
import { FlowDraftEmpty } from '../components/flow-draft/index.ts';
import './automate-new.css';

/**
 * Creating a piece of Automatizar (4B) at `#/recipes/_new`, `#/routines/new` and `#/library/_new`,
 * with the list hidden: the empty canvas, with the box to tell the assistant on the right; its first
 * message creates the session and its draft (server, `automate`). `?tab=edit` is the form, written by
 * hand, with nothing spent. «Nuevo flujo» (`#/flows/new`) has no form: its canvas is the flow's
 * drawing, empty until the session writes it, and the session opens with that drawing beside it.
 */
export type NewKind = 'routine' | 'recipe' | 'skill' | 'flow';
type FormKind = Exclude<NewKind, 'flow'>;

const TITLE: Record<FormKind, Key> = { routine: 'automate.newRoutine', recipe: 'automate.newRecipe', skill: 'automate.newSkill' };
const BODY: Record<FormKind, Key> = { routine: 'automate.newBodyRoutine', recipe: 'automate.newBodyRecipe', skill: 'automate.newBodySkill' };
const SECTION: Record<FormKind, 'routines' | 'recipes' | 'library'> = { routine: 'routines', recipe: 'recipes', skill: 'library' };

/** The section a session made here comes from: the piece does not exist yet, so there is no key. */
const originOf = (kind: NewKind): SessionOrigin => kind === 'flow' ? { kind: 'flows' } : kind === 'routine' ? { kind: 'routines', key: '' } : kind === 'recipe' ? { kind: 'recipes', name: '' } : { kind: 'library', name: '' };

export function NewPiece({ kind }: { kind: NewKind }): VNode {
  const head = useAutomateHead();
  const edit = routeQuery.value.get('tab') === 'edit';
  if (edit && kind !== 'flow') {
    return (
      <AutomatePage head={head} class="an-form-page">
        {kind === 'routine' ? <NewRoutine /> : <RecipeEditor startKind={kind} />}
      </AutomatePage>
    );
  }
  return <AutomatePage head={head} class="an-page"><NewSplit kind={kind} /></AutomatePage>;
}

/** The empty canvas and the box: two columns, or one on a phone, the box first. */
function NewSplit({ kind }: { kind: NewKind }): VNode {
  const tr = t.value;
  const narrow = useMedia(NARROW_QUERY);
  const [pane, setPane] = useState<'chat' | 'canvas'>('chat');
  const list = projects.value
    .filter((p) => p.exists && !p.hidden)
    .sort((a, b) => Number(!!b.space) - Number(!!a.space));
  // The project the page was opened from (`✓ Nueva` in one project), else the first one.
  const wanted = routeQuery.value.get('project');
  const [chosen, setChosen] = useState(list.find((p) => p.id === wanted)?.id ?? '');
  const project = list.find((p) => p.id === chosen) ?? list[0] ?? null;
  const hand = () => { if (kind !== 'flow') go(SECTION[kind], kind === 'routine' ? 'new' : EDITOR_ID, undefined, { tab: 'edit', project: chosen || null }); };

  const canvas = kind === 'flow' ? (
    <div class="an-canvas an-canvas--flow">
      <div class="an-flow-head">
        <h2 class="an-chat-title">{tr('flows.new')}</h2>
        <p class="ds-meta">{tr('flows.draft.newLead')} {tr('flows.draft.newNothing')}</p>
      </div>
      <FlowDraftEmpty />
    </div>
  ) : (
    <div class="an-canvas">
      <AutomateCanvas
        item={{ kind, title: tr(TITLE[kind]), readOnly: false, tabs: ['vista', 'edit'] }}
        tab="vista"
        onTab={(x) => { if (x === 'edit') hand(); }}
      >
        <PaperSheet>
          <ReadingBody>
            <h2>{tr(TITLE[kind])}</h2>
            <p class="ac-lead">{tr('automate.newLead')}</p>
            <p>{tr(BODY[kind])}</p>
            <p><Button size="sm" onClick={hand}>{tr('automate.newHand')}</Button></p>
          </ReadingBody>
        </PaperSheet>
      </AutomateCanvas>
    </div>
  );
  const chat = (
    <div class="an-chat">
      <h2 class="an-chat-title">{tr('automate.newChat')}</h2>
      <Composer
        mode="launch"
        key={project?.id ?? 'any'}
        project={project}
        onProjectChange={setChosen}
        autoFocus
        automate={kind}
        // A flow's session opens on its chat with the drawing beside it; the others on «Automatizar».
        onCreated={(id) => openSession(id, kind === 'flow' ? { from: originOf(kind) } : { tab: 'automate', from: originOf(kind) })}
      />
    </div>
  );

  if (!narrow) return <div class="an-split">{canvas}{chat}</div>;
  return (
    <div class="an-split an-split--narrow">
      <div class="an-switch" role="group" aria-label={tr('automate.tabsLabel')}>
        <Button size="sm" variant={pane === 'chat' ? 'primary' : 'secondary'} ariaPressed={pane === 'chat'} onClick={() => setPane('chat')}>{tr('automate.newSeeChat')}</Button>
        <Button size="sm" variant={pane === 'canvas' ? 'primary' : 'secondary'} ariaPressed={pane === 'canvas'} onClick={() => setPane('canvas')}>{tr(kind === 'flow' ? 'flows.draft.see' : 'automate.newSeeCanvas')}</Button>
      </div>
      {pane === 'chat' ? chat : canvas}
    </div>
  );
}
