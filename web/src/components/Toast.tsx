import { hideToast, holdToast, resumeToast, toast } from '../toast.ts';
import { t } from '../store.ts';
import { Button, IconButton } from '../design/primitives.tsx';

export function ToastBar() {
  const v = toast.value;
  if (!v) return null;
  const inside = (e: FocusEvent): boolean => {
    const next = e.relatedTarget as Node | null;
    return !!next && e.currentTarget instanceof Node && e.currentTarget.contains(next);
  };
  return (
    <div
      class="toast ds-ui"
      onPointerEnter={() => holdToast(v.id)}
      onPointerLeave={() => resumeToast(v.id)}
      onFocusIn={() => holdToast(v.id)}
      onFocusOut={(e) => { if (!inside(e)) resumeToast(v.id); }}
    >
      <div class="toast-main" role={v.alert ? 'alert' : 'status'} aria-live={v.alert ? undefined : 'polite'}>
        <span>{v.text}</span>
      </div>
      <div class="toast-actions">
        {v.actions?.map((a) => <Button key={a.label} variant="on-dark" size="sm" onClick={() => { hideToast(v.id); void a.run(); }}>{a.label}</Button>)}
        {v.undo && <Button variant="on-dark" size="sm" onClick={() => { void v.undo?.(); hideToast(v.id); }}>{t.value('ask.undo')}</Button>}
        <IconButton icon="close" variant="on-dark" size="sm" label={t.value('toast.close')} onClick={() => hideToast(v.id)} />
      </div>
    </div>
  );
}
