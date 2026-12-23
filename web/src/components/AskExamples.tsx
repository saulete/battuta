import type { VNode } from 'preact';
import { Button } from '../design/primitives.tsx';
import { t } from '../store.ts';
import './ask-examples.css';

/** The things to ask for that Battuta suggests, by the name of their words (`launch.examples`). */
export type AskExampleId = 'letter' | 'summary' | 'sheet' | 'meeting' | 'folder' | 'explain' | 'bugs' | 'weekly' | 'news' | 'rivals' | 'review' | 'translate';

/** Examples of what to ask for: choosing one hands over its message, to be written in a box and never sent. */
export function AskExamples({ ids, onPick }: { ids: readonly AskExampleId[]; onPick: (text: string) => void }): VNode {
  const tr = t.value;
  return (
    <div class="bt-ask-examples" role="group" aria-label={tr('launch.examples.label')}>
      {ids.map((id) => (
        <Button key={id} variant="secondary" size="sm" onClick={() => onPick(tr(`launch.examples.${id}.prompt`))}>
          {tr(`launch.examples.${id}.title`)}
        </Button>
      ))}
    </div>
  );
}
