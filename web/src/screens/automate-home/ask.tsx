import type { VNode } from 'preact';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { automateBox, forgetAutomateBox } from '../../automate-kept.ts';
import { armAutomation } from '../../automation.ts';
import { Composer } from '../../components/composer/Composer.tsx';
import { NARROW_QUERY } from '../../design/layout.ts';
import { Button, useMedia } from '../../design/primitives.tsx';
import { includedFlows } from '../../included-flows.ts';
import { isOn } from '../../modules.ts';
import { routinesView } from '../../routines.ts';
import { go, openSession, routeQuery, t } from '../../store.ts';
import type { AutomateTab } from '../AutomateScreen.tsx';
import { useNewPieceProject } from '../automate-project.ts';
import { EDITOR_ID } from '../RecipeEditor.tsx';
import './automate-home.css';

/**
 * «¿Qué quieres que se haga solo?»: asked in the person's words, without choosing a kind first
 * (`automate: any`): the assistant chooses between a routine, a flow and a recipe, and says why. The
 * session opens on its chat, since it has no draft; its first proposal brings «Automatizar» in front,
 * as after any message of the person's. Nothing is made before the person accepts it. What is written
 * stays while the person moves in Automatizar and goes with them to «Nueva …». In Skills it says that a
 * skill is made with «Nueva skill», where that is offered.
 */
export function AskBox({ tab }: { tab?: AutomateTab }): VNode {
  const tr = t.value;
  const { project, choose } = useNewPieceProject();
  return (
    <section class="ah-ask" aria-labelledby="ah-ask-title">
      <h2 id="ah-ask-title" class="ah-title">{tr('automate.home.ask')}</h2>
      <p class="ds-meta">{tr(isOn('recipes') ? 'automate.home.askLead' : 'automate.home.askLeadNoRecipes')}{tab === 'skills' && !routeQuery.value.get('project') ? ` ${tr('automate.home.askSkill')}` : ''}</p>
      <Composer
        mode="launch"
        project={project}
        onProjectChange={choose}
        placeholder={tr('automate.home.placeholder')}
        emptyText={tr('automate.home.empty')}
        automate="any"
        kept={automateBox}
        compact
        onCreated={(id) => { forgetAutomateBox(); armAutomation(id); openSession(id, { from: { kind: 'routines', key: '' } }); }}
      />
    </section>
  );
}

/** For who already knows which kind they want: each one's own «Nueva …», and the routine's form by hand. */
export function KnownKinds(): VNode {
  const tr = t.value;
  const { chosen } = useNewPieceProject();
  const at = { project: chosen || null };
  const kinds: { label: Key; on: boolean; run: () => void }[] = [
    { label: 'automate.newRoutine', on: true, run: () => go('routines', 'new', undefined, at) },
    { label: 'flows.new', on: true, run: () => go('flows', 'new', undefined, at) },
    { label: 'automate.newRecipe', on: isOn('recipes'), run: () => go('recipes', EDITOR_ID, undefined, at) },
    // A new skill is yours, not a project's: with one in the address, not offered (as in Skills).
    { label: 'automate.newSkill', on: isOn('library') && !routeQuery.value.get('project'), run: () => go('library', EDITOR_ID, undefined, at) },
    { label: 'automate.home.byHand', on: true, run: () => go('routines', 'new', undefined, { ...at, tab: 'edit' }) },
  ];
  return (
    <div class="ah-known" role="group" aria-labelledby="ah-known-title">
      <span id="ah-known-title" class="ds-meta">{tr('automate.home.known')}</span>
      {kinds.filter((k) => k.on).map((k) => <Button key={k.label} variant="link" size="sm" onClick={k.run}>{tr(k.label)}</Button>)}
    </div>
  );
}

/**
 * On a phone the list comes first: the box is at its top, and only there. The examples are the list's
 * own group of included ones, further down: `examples` is its heading, to go straight to it.
 */
export function PhoneAsk({ examples }: { examples: string }): VNode | null {
  const narrow = useMedia(NARROW_QUERY);
  const some = examples === 'fl-included-title' ? includedFlows.value.length > 0 : isOn('recipes') && !!routinesView.value.templates?.length;
  if (!narrow) return null;
  const toExamples = () => {
    const heading = document.getElementById(examples);
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start' });
  };
  return (
    <div class="ah-phone">
      <AskBox />
      {some && <Button variant="link" size="sm" onClick={toExamples}>{t.value('automate.home.seeExamples')}</Button>}
    </div>
  );
}
