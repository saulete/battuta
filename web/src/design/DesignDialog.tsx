import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t } from '../store.ts';
import { IconButton, Button } from './buttons.tsx';
import { Dialog } from './dialog.tsx';
import { Sheet } from './sheets.tsx';

type Which = '' | 'normal' | 'wide' | 'alert' | 'dock';

/** Dialog: normal, wide, alert (with no X) and docked (a window at the bottom right), each opened over the gallery. */
export function DesignDialog(): VNode {
  const tr = t.value;
  const [which, setWhich] = useState<Which>('');
  const close = () => setWhich('');
  const sample = which === 'wide'
    ? { title: tr('design.dialogWideTitle'), body: tr('design.dialogWideBody'), size: 'wide' as const, alert: false }
    : which === 'alert'
      ? { title: tr('design.dialogAlertTitle'), body: tr('design.dialogAlertBody'), size: 'normal' as const, alert: true }
      : { title: tr('design.dialogSampleTitle'), body: tr('design.dialogSampleBody'), size: 'normal' as const, alert: false };
  return (
    <>
      <Sheet title={tr('design.dialogTitle')} subtitle={tr('design.dialogSub')}>
        <p class="ds-meta"><code class="ds-mono">{'--s-z-dialog'}</code> {tr('design.dialogZ')}</p>
        <div class="design-row-wrap">
          <Button onClick={() => setWhich('normal')}>{tr('design.dialogNormal')}</Button>
          <Button onClick={() => setWhich('wide')}>{tr('design.dialogWide')}</Button>
          <Button onClick={() => setWhich('alert')}>{tr('design.dialogAlert')}</Button>
          <Button onClick={() => setWhich('dock')}>{tr('design.dialogDock')}</Button>
        </div>
      </Sheet>

      {which === 'dock' ? (
        <Dialog
          title={tr('design.dialogDockTitle')}
          placement="dock"
          closeLabel={tr('common.close')}
          onClose={close}
          headActions={<IconButton icon="minus" size="sm" label={tr('design.dialogFold')} onClick={close} />}
          actions={
            <>
              <Button variant="ghost" onClick={close}>{tr('design.dialogFold')}</Button>
              <Button variant="primary" onClick={close}>{tr('design.dialogOk')}</Button>
            </>
          }
        >
          <p class="ds-ui">{tr('design.dialogDockBody')}</p>
        </Dialog>
      ) : which ? (
        <Dialog
          title={sample.title}
          size={sample.size}
          alert={sample.alert}
          closeLabel={tr('common.close')}
          onClose={close}
          actions={
            <>
              <Button variant="ghost" onClick={close}>{tr('life.cancel')}</Button>
              <Button variant="primary" onClick={close}>{tr('design.dialogOk')}</Button>
            </>
          }
        >
          <p class="ds-ui">{sample.body}</p>
        </Dialog>
      ) : null}
    </>
  );
}
