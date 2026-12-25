import type { Signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { ASSISTANT_NAMES, firstReadyAssistant, type AssistantId } from '../../../../src/shared/assistants.ts';
import type { ProjectView } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { nameFrom } from '../../../../src/shared/session-name.ts';
import { api } from '../../api.ts';
import { canCoordinate, groupsByProject } from '../../coordination.ts';
import { launchWithTrust } from '../../folder-trust.ts';
import { launchDraft } from '../../launch-draft.ts';
import { launchFailure } from '../../launch-failure.ts';
import { commandsTick, libraryTick } from '../../library.ts';
import { launchedRecipe, loadRecipes, recipesView } from '../../recipes.ts';
import { choiceOf, defaultFor, defaults, effortToSend, nextMode } from '../../models.ts';
import { isOn } from '../../modules.ts';
import { projectCounts, projectName, projects, sessions, upsert } from '../../sessions.ts';
import { appState, go, openSession, repoCreated, t } from '../../store.ts';
import { slug } from '../../worktree-name.ts';
import { worktreeRefusal, type WorktreeRefusal } from '../../worktree-refusal.ts';
import { limitsRefusal } from '../../limits-refusal.ts';
import { withAttachedPaths } from '../Attachments.tsx';
import { EngineSelectors } from '../EngineSelectors.tsx';
import { LevelPicker, levelVariant } from '../LevelPicker.tsx';
import { NoAssistant } from './NoAssistant.tsx';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button, PopoverMenu } from '../../design/primitives.tsx';
import { ComposerFrame } from './ComposerFrame.tsx';
import { useComposerInput } from './useComposerInput.ts';

/** What a new session from Nueva sesión is for (`#/new?automate=`): a routine, a recipe or a skill. */
export type AutomateFor = 'routine' | 'recipe' | 'skill';

/** `?automate=` read: an unknown value is none. */
export const automateFor = (v: string | null): AutomateFor | null => (v === 'routine' || v === 'recipe' || v === 'skill' ? v : null);

export interface LaunchComposerProps {
  project: ProjectView | null;
  /** The project is shown, not chosen (its own page). Fixed too when nobody can change it. */
  fixedProject?: boolean;
  onProjectChange?: (id: string) => void;
  /** Where the new session goes; by default its page. */
  onCreated?: (id: string) => void;
  autoFocus?: boolean;
  /**
   * What the new session is for: it opens on its «Automatizar» tab; for a recipe, with a recipe's
   * draft made (after any question of the folder's trust). None: the chat. Not with `onCreated`,
   * which decides where the session goes.
   */
  /**
   * Also `flow`, from «Nuevo flujo»: the session writes a flow with its drawing beside the chat; and
   * `any`, from Automatizar's box: the assistant chooses the kind.
   */
  automate?: AutomateFor | 'flow' | 'any' | null;
  /** The box's own words, where it has them (the Asistente). */
  placeholder?: string;
  /** What it says while nothing is written, where «Escribe el primer mensaje.» does not fit. */
  emptyText?: string;
  /** Where its words and files stay while the person moves (Automatizar), emptied once sent. */
  kept?: Signal<{ text: string; files: File[] }>;
  /** Puts this text in the box and the caret at its end, each time `seq` changes (a suggestion). */
  preset?: { text: string; seq: number };
  /** One line that unfolds when used (a project's page). */
  compact?: boolean;
}

type OpenTopMenu = 'project' | 'assistant' | 'place' | 'parent' | null;

/** Suggestions already put in a box: one drawn again (no assistant ready, then one) does not refill it. */
const presetsUsed = new WeakSet<object>();

/** The box in its launch mode: where it goes on top (project, engine, place, «Responde a») and «✦ Crear». */
export function LaunchComposer(props: LaunchComposerProps): VNode {
  const ready = appState.value?.ready;
  if (ready && ready.length === 0) return <NoAssistant />;
  return <LiveLaunchComposer {...props} />;
}

function LiveLaunchComposer({
  project,
  fixedProject,
  onProjectChange,
  onCreated,
  autoFocus = false,
  automate = null,
  placeholder,
  emptyText,
  kept,
  preset,
  compact = false,
}: LaunchComposerProps): VNode {
  const isFixed = fixedProject ?? !onProjectChange;
  const tr = t.value;
  const [text, setText] = useState(kept?.peek().text ?? '');
  const d = defaults.value;
  const ready = appState.value?.ready;
  const first: AssistantId = firstReadyAssistant(ready);
  const [assistant, setAssistant] = useState<AssistantId>(first);
  const picked = useRef(false);
  const [mode, setMode] = useState<string>(d.permissionMode);
  const [level, setLevel] = useState<import('../../../../src/shared/levels.ts').LevelId>('normal');
  const [levelPicked, setLevelPicked] = useState(false);
  const [model, setModel] = useState<string | null>(() => defaultFor(first).model);
  const [effort, setEffort] = useState<string | null>(() => defaultFor(first).effort);
  const [ultracode, setUltracode] = useState<boolean>(() => defaultFor(first).ultracode);
  const [touched, setTouched] = useState(false);
  /** The person chose the model here (not Ajustes' default): a project's limits keep it or say they do not allow it. */
  const [modelPicked, setModelPicked] = useState(false);

  const claude = assistant === 'claude-code';
  const opencodeOn = !!appState.value?.opencode?.on;
  const showEngine = (ready?.length ?? 0) > 1;
  const gone = !!ready?.length && !ready.includes(assistant);

  const takeAssistant = (id: AssistantId) => {
    setAssistant(id);
    const v = level === 'normal' ? null : levelVariant(level, id);
    const next = v ?? defaultFor(id);
    setModel(next.model);
    setEffort(next.effort);
    setUltracode(next.ultracode);
  };

  /** A level fills what the card shows; nothing is sent: Battuta resolves it and its reserves. */
  const takeLevel = (id: import('../../../../src/shared/levels.ts').LevelId, v: import('../../../../src/shared/levels.ts').LevelVariant | null) => {
    setLevel(id);
    setLevelPicked(true);
    setTouched(false);
    setModel(v?.model ?? null);
    setEffort(v?.effort ?? null);
    setUltracode(v?.ultracode ?? false);
    if (v?.permissionMode) setMode(v.permissionMode);
  };

  useEffect(() => {
    if ((!picked.current || gone) && first !== assistant) {
      picked.current = false;
      takeAssistant(first);
    }
  }, [first, gone]);

  useEffect(() => {
    if (!touched) {
      const v = level === 'normal' ? null : levelVariant(level, assistant);
      const next = v ?? defaultFor(assistant);
      setMode(d.permissionMode);
      setModel(next.model);
      setEffort(next.effort);
      setUltracode(next.ultracode);
    }
  }, [d]);

  const [parent, setParent] = useState('');
  const replyRef = useRef<HTMLSpanElement>(null);
  const [topMenu, setTopMenu] = useState<OpenTopMenu>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  /** A project's limits refused the launch: said in its words, with the models it allows. */
  const [refusedByLimits, setRefusedByLimits] = useState<string | null>(null);
  // Why a new worktree could not be made, with the way out when it is the Git panel.
  const [refusal, setRefusal] = useState<WorktreeRefusal | null>(null);
  const [place, setPlace] = useState<{ busyBy: string | null; existing: { path: string; branch: string | null }[]; git?: boolean } | null>(null);
  const [where, setWhere] = useState('auto');
  const [tail] = useState(() => Math.random().toString(36).slice(2, 6));
  const [files, setFiles] = useState<File[]>(kept?.peek().files ?? []);
  useLayoutEffect(() => { if (kept) kept.value = { text, files }; }, [text, files]);
  const saved = useRef(new Map<File, string>());

  useEffect(() => {
    setWhere('auto');
    setError(null);
    setRefusal(null);
    setRefusedByLimits(null);
    setModelPicked(false);
    if (project) void api.placement(project.id).then(setPlace, () => setPlace(null));
    else setPlace(null);
  }, [project?.id, repoCreated.value]);

  const worktreesModuleOn = isOn('worktrees');
  // The same choice of place for every assistant: Battuta makes the new worktree before any of them starts.
  const showWorktree = !!project && !!place && place.git !== false && worktreesModuleOn;
  const target = !showWorktree ? 'main' : where === 'auto' ? (place?.busyBy ? 'new' : 'main') : where;
  const wtName = slug(text, tail);

  const choice = choiceOf(model, assistant);
  // An app's project with the person's default untouched: Battuta takes the first model its limits allow.
  const limitsDefault = !!project?.app && !modelPicked;
  const effortOk = effortToSend(choice, effort, assistant);

  const input = useComposerInput(
    {
      key: project ? `${project.id}:${assistant}` : null,
      version: `${libraryTick.value}:${commandsTick.value}`,
      commands: () => (project ? api.launchCommands(project.id, assistant) : Promise.resolve([])),
      mentions: (q, signal) => (project ? api.find(project.id, q, signal).then((r) => r.files) : Promise.resolve([])),
    },
    {
      text,
      setText,
      onEnter: () => void start(),
      onShiftTab: () => {
        setTouched(true);
        setMode(nextMode(mode, !!choice?.auto, defaults.value.allowBypass));
      },
    },
  );

  const caretToEnd = () =>
    requestAnimationFrame(() => {
      const el = input.area.current;
      if (el && document.activeElement === el) el.setSelectionRange(el.value.length, el.value.length);
    });

  useEffect(() => {
    const draft = launchDraft.value;
    if (!draft || !project || (draft.projectId !== null && draft.projectId !== project.id)) return;
    launchDraft.value = null;
    setText((was) => (was.trim() ? `${was.trimEnd()}\n\n${draft.text}` : draft.text));
    input.area.current?.focus();
    caretToEnd();
  }, [launchDraft.value, project?.id]);

  useEffect(() => {
    if (!preset || presetsUsed.has(preset)) return;
    presetsUsed.add(preset);
    setText(preset.text);
    setError(null);
    setRefusal(null);
    input.area.current?.focus();
    caretToEnd();
  }, [preset?.seq]);

  useEffect(() => {
    if (autoFocus) input.area.current?.focus();
  }, [autoFocus]);

  // A session launched with a recipe's `/battuta:` line keeps which one: its page lists its deliveries.
  useEffect(() => {
    if (isOn('recipes') && !recipesView.value) void loadRecipes().catch(() => {});
  }, []);

  const offered = sessions.value.filter((x) => canCoordinate(x));
  const coordinators = project ? offered : [];
  const coordinatorGroups = project ? groupsByProject(project.path, coordinators) : [];
  const namedGroups =
    coordinatorGroups.length > 1 || (coordinatorGroups[0] !== undefined && coordinatorGroups[0].path !== project?.path);
  const parentOk = coordinators.some((m) => m.id === parent) ? parent : '';
  const parentName = coordinators.find((m) => m.id === parentOk)?.name;

  const dropParent = () => {
    setParent('');
    requestAnimationFrame(() => (replyRef.current?.querySelector('button') as HTMLButtonElement | null)?.focus());
  };

  const start = async () => {
    if (busy) return;
    if (!project) {
      setError('launch.mustChoose');
      // The field to fix takes the focus, with the reason read with it.
      requestAnimationFrame(() => input.area.current?.closest('.bt-composer-wrap')?.querySelector<HTMLButtonElement>('.bt-launch-project')?.focus());
      return;
    }
    if (!text.trim()) {
      setError('newSession.errorEmpty');
      input.area.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setRefusal(null);
    setRefusedByLimits(null);
    try {
      const cwd = target !== 'main' && target !== 'new' ? target : project.path;
      const recipe = launchedRecipe(text, recipesView.value?.recipes);
      const paths: string[] = [];
      for (const f of files) {
        if (!saved.current.has(f)) saved.current.set(f, (await api.attachNew(f)).path);
        paths.push(saved.current.get(f)!);
      }
      const made = await launchWithTrust((folderTrust) =>
        api.createSession({
          cwd,
          text: withAttachedPaths(text, paths),
          ...(paths.length ? { name: nameFrom(text), attachments: paths } : {}),
          permissionMode: mode,
          ...(levelPicked ? { level } : {}),
          ...(claude && !opencodeOn ? {} : { assistant }),
          ...((!levelPicked || touched) && !limitsDefault ? { ...(model ? { model } : {}), ...(effortOk ? { effort: effortOk } : {}) } : {}),
          ...(claude && ultracode && choice?.ultracode ? { ultracode: true } : {}),
          ...(parentOk ? { parentId: parentOk } : {}),
          ...(target === 'new' ? { worktree: wtName } : {}),
          ...(folderTrust ? { folderTrust } : {}),
          // «✦ Nueva …»: the server says what it will create and makes its draft before the first turn.
          ...(automate ? { automate } : {}),
          // A recipe's line from «/»: the session keeps it for its page's deliveries.
          ...(recipe && !automate ? { recipe } : {}),
        }),
      );
      if (!made) return;
      const { id } = made;
      setFiles([]);
      setText('');
      input.reset();
      await api.session(id).then((r) => upsert(r.summary), () => {});
      if (onCreated) onCreated(id);
      else openSession(id, { tab: automate ? 'automate' : undefined });
    } catch (e) {
      const why = worktreeRefusal(e);
      if (why) { setRefusal(why); return; }
      const refused = limitsRefusal(e);
      if (refused) { setRefusedByLimits(refused); return; }
      setError(launchFailure(e));
    } finally {
      setBusy(false);
    }
  };

  const visibleProjects = projects.value.filter((p) => !p.hidden && p.exists);
  const placeLabel =
    target === 'main'
      ? tr('launch.placeMain')
      : target === 'new'
        ? tr('launch.placeNew')
        : tr('worktree.optExisting', { branch: place?.existing.find((w) => w.path === target)?.branch ?? target });
  const placeWhy =
    !showWorktree || !project || !place
      ? null
      : target === 'new' && place.busyBy
        ? tr('launch.whyNew', { by: place.busyBy, project: project.name })
        : target === 'main' && !place.busyBy
          ? tr('launch.whyMain', { project: project.name })
          : target === 'main'
            ? tr('launch.chosenMain', { by: place.busyBy ?? '', project: project.name })
            : target === 'new'
              ? tr('launch.chosenNew')
              : tr('launch.chosenExisting');
  const emptyWords = emptyText ?? tr('newSession.errorEmpty');
  // What is missing for «Crear»: the button is off and says it, instead of a mute disabled state.
  const whyOff = !project ? tr('launch.mustChoose') : !text.trim() ? emptyWords : null;

  const toggle = (m: Exclude<OpenTopMenu, null>) => setTopMenu(topMenu === m ? null : m);
  const radio = (checked: boolean, label: VNode | string, onPick: () => void, key?: string) => (
    <button key={key} type="button" role="menuitemradio" aria-checked={checked} class="menu-item" onClick={onPick}>
      {label}
      {checked ? <DesignIcon name="check" size={13} class="tick" /> : null}
    </button>
  );

  const context = (
    <>
      {isFixed && project ? (
        <span class="bt-project-chip">
          <DesignIcon name="folder" size={14} />
          <span>{project.name}</span>
        </span>
      ) : (
        <PopoverMenu
          open={topMenu === 'project'}
          onClose={() => setTopMenu(null)}
          role="menu"
          label={tr('composer.projectLabel')}
          class="bt-popover bt-pick-popover"
          trigger={
            <Button
              /* Red only once Crear was pressed without a project: a first visit is not an error. */
              variant={!project && error === 'launch.mustChoose' ? 'danger' : 'secondary'}
              class="bt-launch-project"
              size="sm"
              icon="folder"
              iconRight="chevron-down"
              active={topMenu === 'project'}
              ariaExpanded={topMenu === 'project'}
              ariaHaspopup="menu"
              ariaDescribedby={!project && error === 'launch.mustChoose' ? 'launch-card-error' : undefined}
              onClick={() => toggle('project')}
            >
              {project?.name ?? tr('launch.chooseProject')}
            </Button>
          }
        >
          {visibleProjects.map((p) => {
            const activeCount = projectCounts(p.path).active;
            return (
              <button
                key={p.id}
                type="button"
                role="menuitem"
                class={`menu-item${project?.id === p.id ? ' on' : ''}`}
                onClick={() => {
                  onProjectChange?.(p.id);
                  setTopMenu(null);
                  setError(null);
                  setRefusal(null);
                }}
              >
                <span class="grow">{p.name}</span>
                {activeCount > 0 ? (
                  <span class="ds-meta">{tr(activeCount === 1 ? 'rail.activeOne' : 'rail.activeN', { n: activeCount })}</span>
                ) : null}
              </button>
            );
          })}
          <button
            type="button"
            role="menuitem"
            class="menu-item add"
            onClick={() => {
              setTopMenu(null);
              go('projects', 'add');
            }}
          >
            {tr('launch.addProject')}
          </button>
        </PopoverMenu>
      )}

      {showEngine ? (
        <PopoverMenu
          open={topMenu === 'assistant'}
          onClose={() => setTopMenu(null)}
          role="menu"
          label={tr('composer.engine')}
          class="bt-popover"
          trigger={
            <Button
              variant="ghost"
              size="sm"
              icon="sparkles"
              iconRight="chevron-down"
              active={topMenu === 'assistant'}
              class="bt-engine-btn"
              ariaExpanded={topMenu === 'assistant'}
              ariaHaspopup="menu"
              onClick={() => toggle('assistant')}
            >
              {ASSISTANT_NAMES[assistant] ?? assistant}
            </Button>
          }
        >
          {(ready ?? []).map((id) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === assistant}
              class={`menu-item${id === assistant ? ' on' : ''}`}
              onClick={() => {
                picked.current = true;
                takeAssistant(id);
                setTouched(true);
                setTopMenu(null);
              }}
            >
              <span class="grow">{ASSISTANT_NAMES[id] ?? id}</span>
              {id === assistant ? <DesignIcon name="check" size={13} class="tick" /> : null}
            </button>
          ))}
        </PopoverMenu>
      ) : null}

      {showWorktree && place ? (
        <PopoverMenu
          open={topMenu === 'place'}
          onClose={() => setTopMenu(null)}
          role="menu"
          label={tr('composer.worktreeMode')}
          class="bt-popover bt-pick-popover"
          trigger={
            <Button
              variant="ghost"
              size="sm"
              icon="git-branch"
              iconRight="chevron-down"
              active={topMenu === 'place'}
              class="bt-worktree-btn"
              title={target === 'new' ? tr('launch.newName', { name: wtName }) : undefined}
              ariaExpanded={topMenu === 'place'}
              ariaHaspopup="menu"
              onClick={() => toggle('place')}
            >
              {placeLabel}
            </Button>
          }
        >
          {radio(target === 'main', <span class="grow">{tr('worktree.optMain')}</span>, () => {
            setWhere('main');
            setRefusal(null);
            setTopMenu(null);
          })}
          {radio(target === 'new', <span class="grow">{tr('worktree.optNew')}</span>, () => {
            setWhere('new');
            setRefusal(null);
            setTopMenu(null);
          })}
          {place.existing.map((w) =>
            radio(
              target === w.path,
              <span class="grow ds-mono">{w.branch ?? w.path}</span>,
              () => {
                setWhere(w.path);
                setRefusal(null);
                setTopMenu(null);
              },
              w.path,
            ),
          )}
        </PopoverMenu>
      ) : null}

      {!offered.length ? null : !project ? (
        <Button variant="ghost" size="sm" disabled title={tr('launch.replyFirstProject')} tip={tr('launch.replyFirstProject')}>
          {tr('newSession.replyToNobody')}
        </Button>
      ) : (
        <span class="bt-reply-wrap" ref={replyRef}>
          <PopoverMenu
            open={topMenu === 'parent'}
            onClose={() => setTopMenu(null)}
            role="menu"
            label={tr('composer.replyToLabel')}
            class="bt-popover bt-pick-popover"
            trigger={
              <Button
                variant={parentName ? 'secondary' : 'ghost'}
                size="sm"
                iconRight="chevron-down"
                active={topMenu === 'parent'}
                ariaExpanded={topMenu === 'parent'}
                ariaHaspopup="menu"
                onClick={() => toggle('parent')}
              >
                {parentName ? tr('newSession.replyToX', { name: parentName.slice(0, 40) }) : tr('newSession.replyToNobody')}
              </Button>
            }
          >
            {radio(!parentOk, <span class="grow">{tr('launch.nobody')}</span>, () => {
              setParent('');
              setTopMenu(null);
            })}
            {coordinatorGroups.flatMap((g) => [
              ...(namedGroups ? [<span key={`g-${g.path}`} class="menu-info">{projectName(g.path)}</span>] : []),
              ...g.items.map((m) =>
                radio(
                  parentOk === m.id,
                  <span class="grow">{m.name}</span>,
                  () => {
                    setParent(m.id);
                    setTopMenu(null);
                  },
                  m.id,
                ),
              ),
            ])}
            <span class="menu-info">{tr('launch.replyHint')}</span>
          </PopoverMenu>
          {parentName ? (
            <Button
              variant="ghost"
              size="sm"
              icon="close"
              ariaLabel={tr('newSession.replyRemove', { name: parentName })}
              title={tr('newSession.replyRemove', { name: parentName })}
              onClick={dropParent}
            />
          ) : null}
        </span>
      )}
    </>
  );

  return (
    <ComposerFrame
      input={input}
      text={text}
      placeholder={placeholder ?? (project ? tr('launch.placeholderIn', { name: project.name }) : tr('launch.placeholder'))}
      rows={4}
      autoFocus={autoFocus}
      errorId="launch-card-error"
      files={files}
      setFiles={setFiles}
      cardClass="bt-launch-card"
      compact={compact}
      context={context}
      why={placeWhy}
      foot={tr('launch.keys')}
      selectors={
        <>
        <LevelPicker value={level} assistant={assistant} onPick={takeLevel} />
        <EngineSelectors
          assistant={assistant}
          model={model}
          effort={effortOk}
          ultracode={ultracode}
          permissionMode={mode}
          allowAssistantChooses
          popoverDir="up"
          onModel={(ref) => {
            setTouched(true);
            setModelPicked(true);
            setModel(ref);
          }}
          onEffort={(nextEffort) => {
            setTouched(true);
            setEffort(nextEffort);
          }}
          onUltracode={(nextUltra) => {
            setTouched(true);
            setUltracode(nextUltra);
          }}
          onPermission={(nextPerm) => {
            setTouched(true);
            setMode(nextPerm);
          }}
        />
        </>
      }
      right={
        <Button variant="primary" size="sm" ai iconRight="arrow-right" class="bt-create-btn" disabled={busy} offReason={!busy && whyOff ? whyOff : undefined} onClick={() => void start()} onOff={() => void start()}>
          {/* Where the project can be changed, the button names it: Enter never starts in a folder nobody read. */}
          {busy ? tr('composer.creating') : project && !isFixed ? <span class="bt-create-where">{tr('composer.createIn', { name: project.name })}</span> : tr('composer.create')}
        </Button>
      }
      error={
        refusedByLimits ? (
          <p class="bt-composer-error" id="launch-card-error" role="alert">{refusedByLimits}</p>
        ) : error || whyOff ? (
          <p class={error ? 'bt-composer-error' : 'bt-composer-why'} id="launch-card-error" role={error ? 'alert' : undefined}>
            {error === 'newSession.errorEmpty' ? emptyWords : error ? tr(error) : whyOff}
            {error === 'newSession.errorGeneric' ? (
              <>
                {' '}
                <Button variant="ghost" size="sm" onClick={() => void start()}>
                  {tr('newSession.retry')}
                </Button>
              </>
            ) : null}
          </p>
        ) : refusal ? (
          <p class="bt-composer-error" id="launch-card-error" role="alert">
            {tr(refusal.key, refusal.vars)}
            {refusal.git && project ? (
              <>
                {' '}
                <Button variant="ghost" size="sm" onClick={() => go('project', project.id, 'git')}>
                  {tr('launch.wtOpenGit')}
                </Button>
              </>
            ) : null}
          </p>
        ) : null
      }
    />
  );
}
