import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t } from '../store.ts';
import { Checkbox, Switch } from './check-controls.tsx';
import { Field, Input, Select, TextArea } from './fields.tsx';
import { Sheet } from './sheets.tsx';
import { SegmentedControl } from './tabs.tsx';

/** Field with Input, Select and TextArea, the four field states, and Checkbox and Switch rows. */
export function DesignField(): VNode {
  const tr = t.value;
  const [name, setName] = useState('Mi tienda');
  const [project, setProject] = useState('tienda');
  const [notes, setNotes] = useState('');
  const [email, setEmail] = useState('tienda.example');
  const [small, setSmall] = useState('Pequeño');
  const [group, setGroup] = useState('one');
  const [remember, setRemember] = useState(true);
  const [ultra, setUltra] = useState(true);
  const [connector, setConnector] = useState(false);
  return (
    <Sheet title={tr('design.fieldTitle')} subtitle={tr('design.fieldSub')} class="design-field">
      <div class="design-stack">
        <Field label={tr('design.fieldName')} hint={tr('design.fieldNameHint')}>
          <Input value={name} placeholder={tr('design.fieldNamePlaceholder')} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </Field>
        <Field label={tr('design.fieldProject')}>
          <Select value={project} onChange={(e) => setProject((e.target as HTMLSelectElement).value)}>
            <option value="">{tr('design.fieldProjectNone')}</option>
            <option value="tienda">{tr('design.fieldProjectStore')}</option>
          </Select>
        </Field>
        <Field label={tr('design.fieldNotes')}>
          <TextArea value={notes} rows={3} placeholder={tr('design.fieldNotesPlaceholder')} onInput={(e) => setNotes((e.target as HTMLTextAreaElement).value)} />
        </Field>
        <Field label={tr('design.fieldError')} error={tr('design.fieldErrorText')}>
          <Input value={email} type="email" placeholder={tr('design.fieldEmailPlaceholder')} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
        </Field>
        <Field label={tr('design.fieldDisabled')} hint={tr('design.fieldDisabledText')}>
          <Input value={tr('design.fieldFrozen')} disabled />
        </Field>
        <Field label={tr('design.fieldReadonly')} hint={tr('design.fieldReadonlyText')}>
          <Input value={tr('design.fieldReadonlyValue')} readOnly />
        </Field>
        <Field label={tr('design.fieldSmall')}>
          <Input size="sm" value={small} onInput={(e) => setSmall((e.target as HTMLInputElement).value)} />
        </Field>
        <Field layout="row" label={tr('design.fieldRow')} hint={tr('design.fieldRowHint')}>
          <Input value={small} onInput={(e) => setSmall((e.target as HTMLInputElement).value)} />
        </Field>
        <Field layout="row" label={tr('design.fieldRowTwo')}>
          <Select value={project} onChange={(e) => setProject((e.target as HTMLSelectElement).value)}>
            <option value="tienda">{tr('design.fieldProjectStore')}</option>
            <option value="">{tr('design.fieldProjectNone')}</option>
          </Select>
        </Field>
        <Field group label={tr('design.fieldGroup')} hint={tr('design.fieldGroupHint')}>
          <SegmentedControl
            label={tr('design.fieldGroupControl')}
            value={group}
            onChange={setGroup}
            options={[
              { value: 'one', label: tr('design.fieldGroupOne') },
              { value: 'two', label: tr('design.fieldGroupTwo') },
            ]}
          />
        </Field>
        <Field inline label={tr('design.fieldRemember')} hint={tr('design.fieldRememberHint')}>
          <Checkbox checked={remember} onChange={(e) => setRemember((e.target as HTMLInputElement).checked)} />
        </Field>
        <Field inline label={tr('design.fieldSome')}>
          <Checkbox indeterminate onChange={() => {}} />
        </Field>
        <Field inline label={tr('design.fieldDisabledCheck')}>
          <Checkbox checked disabled onChange={() => {}} />
        </Field>
        <Field inline label={tr('design.fieldUltracode')}>
          <Switch checked={ultra} onChange={setUltra} />
        </Field>
        <Field inline label={tr('design.fieldConnector')}>
          <Switch checked={connector} onChange={setConnector} offReason={tr('design.fieldConnectorOff')} />
        </Field>
      </div>
    </Sheet>
  );
}
