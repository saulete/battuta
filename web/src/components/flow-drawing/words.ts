import type { T, Key } from '../../../../src/shared/i18n/t.ts';
import { parseCondition, type Literal } from '../../../../src/shared/flows-condition.ts';
import { shownModelText } from '../../model-names.ts';
import { runsOnFailure, type DrawStep, type DrawingWords } from './source.ts';

/**
 * The words of the drawing, in the person's language: what a box says it is, and a step's `si` as a
 * short plain phrase for its arrow («si es nueva», «si está completa»), never the long sentence of
 * the card. Field and value names are the flow's own words, which the session wrote for the person.
 */

type ShortKey = 'ifState' | 'ifNotState' | 'ifField' | 'ifNotField' | 'ifValue' | 'ifNotValue' | 'ifAbsent' | 'ifPresent' | 'ifList';

const SHORT: Record<ShortKey, Key> = {
  ifState: 'flows.drawing.ifState',
  ifNotState: 'flows.drawing.ifNotState',
  ifField: 'flows.drawing.ifField',
  ifNotField: 'flows.drawing.ifNotField',
  ifValue: 'flows.drawing.ifValue',
  ifNotValue: 'flows.drawing.ifNotValue',
  ifAbsent: 'flows.drawing.ifAbsent',
  ifPresent: 'flows.drawing.ifPresent',
  ifList: 'flows.drawing.ifList',
};

const valueText = (v: Literal, tr: T): string => {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (v === null) return tr('flows.flowCard.valueNothing');
  return tr(v ? 'flows.flowCard.valueTrue' : 'flows.flowCard.valueFalse');
};

/** A `si` as the arrow says it: «si es nueva», «si está completa», «si falla», «si no falla». */
export function conditionShort(when: string, tr: T): string {
  const c = parseCondition(when);
  if ('error' in c) return tr('flows.drawing.ifSomething');
  // Only `fallo != null` is a failure; `fallo == null` is the path of a step that did not fail.
  if (c.field === 'fallo' && runsOnFailure(when)) return tr('flows.drawing.ifFails');
  if (c.field === 'fallo' && c.op === '==' && c.values[0] === null) return tr('flows.drawing.ifNoFails');
  const values = c.values.map((v) => valueText(v, tr));
  const key = (name: ShortKey): Key => SHORT[name];
  if (c.op === 'en' && c.values.length > 1) return tr(key('ifList'), { field: c.field, values: values.join(tr('flows.flowCard.conditionOr')) });
  const v = c.values[0];
  if (v === true) return tr(key(c.op === '!=' ? 'ifNotField' : 'ifField'), { field: c.field });
  if (v === false) return tr(key(c.op === '!=' ? 'ifField' : 'ifNotField'), { field: c.field });
  if (v === null) return tr(key(c.op === '!=' ? 'ifPresent' : 'ifAbsent'), { field: c.field });
  if (c.field === 'estado') return tr(key(c.op === '!=' ? 'ifNotState' : 'ifState'), { value: values[0] ?? '' });
  return tr(key(c.op === '!=' ? 'ifNotValue' : 'ifValue'), { field: c.field, value: values[0] ?? '' });
}

export function drawingWords(noun: { one: string; many: string }, tr: T): DrawingWords {
  return {
    start: tr('flows.drawing.start'),
    startEach: tr('flows.drawing.startEach', { one: noun.one }),
    end: tr('flows.drawing.end'),
    split: tr('flows.drawing.split', { one: noun.one }),
    pending: tr('flows.drawing.pending'),
    ifFails: tr('flows.drawing.ifFails'),
    ifNot: tr('flows.drawing.ifNot'),
    typeOf: (step: DrawStep) => step.split ? tr('flows.drawing.splitType')
      : step.place ? tr('flows.drawing.place')
        : step.reach?.call ? tr('flows.drawing.connector')
          : step.kind === 'approval' ? tr('flows.drawing.approval')
            : step.kind === 'ai' ? (step.ai?.model ? tr('flows.drawing.aiModel', { model: shownModelText(step.ai.model) }) : tr('flows.drawing.ai'))
              : tr('flows.drawing.code'),
    condition: (step: DrawStep) => step.when ? conditionShort(step.when, tr) : '',
  };
}
