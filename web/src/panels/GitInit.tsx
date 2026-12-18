import { useRef, useState } from 'preact/hooks';
import { t, appState, repoCreated } from '../store.ts';
import { Dialog, Button, EmptyNotice, Field, Input } from '../design/primitives.tsx';
import { api, ApiError, type InitPlanView } from '../api.ts';
import { showToast } from '../toast.ts';
import { bytes } from '../components/WorktreeCard.tsx';
import { GithubAuthorButton } from '../components/GithubAuthor.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';

const REFUSED: Record<NonNullable<InitPlanView['refused']>, Key> = {
  'not-found': 'git.init.refused.notFound',
  home: 'git.init.refused.home',
  forbidden: 'git.init.refused.forbidden',
  'top-level': 'git.init.refused.topLevel',
  'already-repo': 'git.init.refused.alreadyRepo',
  'inside-repo': 'git.init.refused.insideRepo',
  'contains-repo': 'git.init.refused.containsRepo',
  'git-missing': 'git.init.refused.gitMissing',
};
const EMAIL = /^[^\s@<>]+@[^\s@<>]+$/;

/**
 * Control de versiones of a folder without git: what git would give, and «Iniciar git»
 * with a dialog that says in plain words what it does, asks for a name and email if git has none,
 * and warns about synced folders and very big content before going on.
 */
export function GitInit({ kind, id, writable, onDone }: { kind: string; id: string; writable: boolean; onDone: () => void }) {
  const tr = t.value;
  const [plan, setPlan] = useState<InitPlanView | null>(null);
  const [loading, setLoading] = useState(false);
  const open = async () => {
    setLoading(true);
    try { setPlan(await api.panel.initPlan(kind, id)); }
    catch (e) { showToast(tr('git.init.failed', { detail: e instanceof ApiError ? e.message : '' })); }
    finally { setLoading(false); }
  };
  return (
    <div class="git-empty git-init">
      <EmptyNotice>{tr('git.notRepo')}</EmptyNotice>
      {writable && (
        <>
          <p class="meta">{tr('git.init.why')}</p>
          <div class="actions"><Button variant="primary" disabled={loading} onClick={() => void open()}>{tr('git.init.button')}</Button></div>
        </>
      )}
      {plan && <InitDialog kind={kind} id={id} plan={plan} onClose={() => setPlan(null)} onDone={() => { setPlan(null); onDone(); }} onPlan={setPlan} />}
    </div>
  );
}

function InitDialog({ kind, id, plan, onClose, onDone, onPlan }: { kind: string; id: string; plan: InitPlanView; onClose: () => void; onDone: () => void; onPlan: (p: InitPlanView) => void }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [name, setName] = useState(plan.lastIdentity?.name ?? '');
  const [email, setEmail] = useState(plan.lastIdentity?.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const ask = !plan.identity;
  const identityOk = !ask || (name.trim().length > 0 && name.trim().length <= 100 && !/[<>]/.test(name) && EMAIL.test(email.trim()));
  const blocked = !!plan.refused || plan.busyBy !== null;
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.panel.init(kind, id, { ...(ask ? { identity: { name: name.trim(), email: email.trim() } } : {}), confirmBig: plan.tooBig, confirmSecrets: plan.suspicious.length > 0 });
      repoCreated.value++;
      showToast(tr('git.init.done'));
      onDone();
    } catch (e) {
      const code = e instanceof ApiError ? e.message : '';
      // Something changed meanwhile (a session started, a big file appeared…): the dialog says it again.
      if (['busy', 'too-big', 'suspicious', 'no-identity', 'already-repo', 'inside-repo', 'contains-repo', 'not-found'].includes(code)) onPlan(await api.panel.initPlan(kind, id).catch(() => plan));
      else setError(code === 'bad-identity' ? tr('git.init.badIdentity') : tr('git.init.failed', { detail: code }));
    } finally { setBusy(false); }
  };
  const size = bytes(lang, plan.bytes);
  return (
    <Dialog
      class="init-dialog"
      title={tr('git.init.title')}
      onClose={onClose}
      initialFocus={() => {
        const field = [...(content.current?.querySelectorAll<HTMLInputElement>('input') ?? [])].find((i) => !i.value);
        return field ?? cancel.current;
      }}
      actions={<>
        <Button ref={cancel} onClick={onClose}>{tr(plan.refused ? 'git.init.close' : 'life.cancel')}</Button>
        {!plan.refused && (
          <Button variant="primary" disabled={busy || blocked || !identityOk} onClick={() => void start()}>
            {tr(busy ? 'git.init.working' : plan.tooBig || plan.suspicious.length > 0 || plan.synced ? 'git.init.goOn' : 'git.init.button')}
          </Button>
        )}
      </>}
    >
      <div ref={content} class="ds-dialog-content">
        {plan.refused ? (
          <p>{tr(REFUSED[plan.refused], { repo: plan.parentRepo ?? '', repos: plan.nestedRepos.join(', ') })}</p>
        ) : (
          <>
            <p>{tr('git.init.body', { folder: plan.folder })}</p>
            <ul class="init-list">
              <li>{tr(plan.hasGitignore ? 'git.init.ignoreKept' : 'git.init.ignoreNew')}</li>
              <li>{tr(plan.complete ? (plan.files === 1 ? 'git.init.countOne' : 'git.init.countN') : 'git.init.countPartial', { n: plan.files.toLocaleString(lang), size })}</li>
              {plan.identity && <li>{tr('git.init.signedAs', { name: plan.identity.name, email: plan.identity.email })}</li>}
            </ul>
            {ask && (
              <div class="init-who">
                <p class="meta">{tr('git.init.who')}</p>
                <div class="init-fields">
                  <Field label={tr('git.init.name')}>
                    <Input autocomplete="name" maxLength={100} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
                  </Field>
                  <Field label={tr('git.init.email')}>
                    <Input type="email" autocomplete="email" maxLength={200} value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
                  </Field>
                </div>
                {/* Only fills the fields, saved in this repository on «Iniciar git». */}
                <GithubAuthorButton small onAuthor={(a) => { setName(a.name); setEmail(a.email); }} />
              </div>
            )}
            {plan.suspicious.length > 0 && <p class="init-warn" role="note">{tr('git.init.secrets', { list: plan.suspicious.join(', ') })}</p>}
            {plan.synced && <p class="init-warn" role="note">{tr('git.init.synced', { service: plan.synced })}</p>}
            {plan.big.length > 0 && <p class="init-warn" role="note">{tr('git.init.bigFiles', { list: plan.big.map((b) => `${b.path} (${bytes(lang, b.bytes)})`).join(', ') })}</p>}
            {plan.tooBig && plan.big.length === 0 && <p class="init-warn" role="note">{tr('git.init.bigTotal', { size })}</p>}
            {plan.busyBy !== null && <p class="init-warn" role="alert">{tr('git.init.busy', { name: plan.busyBy || tr('git.init.someone') })}</p>}
            {error && <p class="error" role="alert">{error}</p>}
          </>
        )}
      </div>
    </Dialog>
  );
}
