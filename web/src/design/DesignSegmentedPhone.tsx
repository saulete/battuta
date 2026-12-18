import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t } from '../store.ts';
import { SegmentedControl } from './tabs.tsx';

/** The phone's SegmentedControl → Select rule, shown with the Select forced so it is visible at a desk. */
export function DesignSegmentedPhone(): VNode {
  const tr = t.value;
  const [value, setValue] = useState<'all' | 'new' | 'routines' | 'done'>('all');
  return (
    <>
      <SegmentedControl
        label={tr('design.sampleSegPhone')}
        value={value}
        onChange={setValue}
        phone="select"
        options={[
          { value: 'all', label: tr('design.segAll'), count: 12 },
          { value: 'new', label: tr('design.segNew'), count: 3 },
          { value: 'routines', label: tr('design.segRoutines') },
          { value: 'done', label: tr('design.segDone') },
        ]}
      />
      <p class="ds-meta">{tr('design.sampleSegPhoneNote')}</p>
    </>
  );
}
