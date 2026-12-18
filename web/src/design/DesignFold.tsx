import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t } from '../store.ts';
import { Sheet } from './sheets.tsx';
import { TechDetail } from '../components/TechDetail.tsx';

/**
 * A sheet that folds with its title (a project's page remembers each fold), and an error's
 * technical detail folded under its plain sentence (TechDetail), as Correo, Conectores and Flujos
 * say them.
 */
export function DesignFold(): VNode {
  const tr = t.value;
  const [open, setOpen] = useState(true);
  return (
    <Sheet title={tr('design.foldTitle')} fold={{ open, onToggle: () => setOpen((v) => !v) }} elevated={false}>
      <p class="ds-meta">{tr('design.foldBody')}</p>
      <p class="ds-meta">{tr('design.techDetailBody')}</p>
      <p class="error">{tr('settingsMail.unreadable')}</p>
      <TechDetail text={tr('settingsMail.unreadableDetail')} />
    </Sheet>
  );
}
