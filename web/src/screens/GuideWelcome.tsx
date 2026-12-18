import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ProjectView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api, ApiError } from '../api.ts';
import { Composer } from '../components/composer/Composer.tsx';
import { DesignIcon, type IconName } from '../design/Icon.tsx';
import { Button, StatusBadge } from '../design/primitives.tsx';
import { projects, projectsLoaded } from '../sessions.ts';
import { appState, go, t } from '../store.ts';
import { showToast } from '../toast.ts';
import './workspace.css';

interface QuickCard {
  id: string;
  icon: IconName;
  title: Key;
  line: Key;
  prompt?: Key;
  action?: () => void;
}

/**
 * Lightweight welcome screen (`✦ Asistente`, `⌘J`) that launches a regular new session from the
 * standard box. Mi Espacio is chosen in the box if it exists; otherwise the box waits for a project
 * and, around it, Battuta offers to create Mi Espacio in one click (`api.firstTimeStart()`).
 */
export function GuideWelcome({
  onSessionCreated,
}: {
  onSessionCreated: (id: string) => void;
}): VNode {
  const tr = t.value;
  const mySpace = projects.value.find((p) => p.space && p.exists && !p.hidden) ?? null;
  const removedSpace = projects.value.find((p) => p.space && p.exists && p.hidden) ?? null;
  const visibleProjects = projects.value.filter((p) => !p.hidden && p.exists);

  const [selectedProjectId, setSelectedProjectId] = useState<string>(() => mySpace?.id ?? '');
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [preset, setPreset] = useState<{ text: string; seq: number } | undefined>(undefined);

  useEffect(() => {
    if (selectedProjectId && visibleProjects.some((p) => p.id === selectedProjectId)) return;
    if (mySpace) setSelectedProjectId(mySpace.id);
    else if (selectedProjectId) setSelectedProjectId('');
  }, [mySpace?.id, visibleProjects.length]);

  const targetProject: ProjectView | null = selectedProjectId
    ? visibleProjects.find((p) => p.id === selectedProjectId) ?? null
    : mySpace;

  const upsertProject = (p: ProjectView) => {
    const rest = projects.value.filter((x) => x.id !== p.id);
    projects.value = [p, ...rest];
    projectsLoaded.value = true;
  };

  // The button pressed goes away with Mi Espacio made: the focus goes on to the box, not to the page.
  const section = useRef<HTMLElement>(null);
  const toTheBox = () =>
    requestAnimationFrame(() => {
      const area = section.current?.querySelector('.bt-composer-textarea');
      if (area instanceof HTMLTextAreaElement) area.focus();
    });

  const handleCreateSpace = async () => {
    if (creatingSpace) return;
    setCreatingSpace(true);
    try {
      let created: ProjectView;
      if (removedSpace) {
        await api.updateProject(removedSpace.id, { hidden: false });
        created = { ...removedSpace, hidden: false };
      } else {
        created = await api.firstTimeStart();
      }
      upsertProject(created);
      setSelectedProjectId(created.id);
      toTheBox();
      void api.projects().then(
        (list) => {
          if (list.some((x) => x.id === created.id)) {
            projects.value = list;
            projectsLoaded.value = true;
          }
        },
        () => {},
      );
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { error?: string; project?: ProjectView } | null) : null;
      if (body?.error === 'space-removed' && body.project) {
        try {
          await api.updateProject(body.project.id, { hidden: false });
          const restored = { ...body.project, hidden: false };
          upsertProject(restored);
          setSelectedProjectId(restored.id);
          toTheBox();
          return;
        } catch {
          showToast(tr('firstTime.error'));
        }
      } else {
        const code = e instanceof ApiError ? e.message : '';
        const key: Key =
          code === 'forbidden'
            ? 'firstTime.forbidden'
            : code === 'exists'
              ? 'firstTime.spaceTaken'
              : code === 'bad-parent'
                ? 'firstTime.badParent'
                : 'firstTime.error';
        showToast(tr(key, { folder: appState.value?.firstTime?.parent ?? '' }));
      }
    } finally {
      setCreatingSpace(false);
    }
  };

  const quickCards: QuickCard[] = [
    { id: 'doc', icon: 'deliverables', title: 'guide.cardDocTitle', line: 'guide.cardDocLine', prompt: 'guide.cardDocPrompt' },
    { id: 'write', icon: 'file-text', title: 'guide.cardWriteTitle', line: 'guide.cardWriteLine', prompt: 'guide.cardWritePrompt' },
    { id: 'routine', icon: 'automate', title: 'guide.cardRoutineTitle', line: 'guide.cardRoutineLine', prompt: 'guide.cardRoutinePrompt' },
    { id: 'folder', icon: 'folder', title: 'guide.cardFolderTitle', line: 'guide.cardFolderLine', action: () => go('projects', 'add') },
  ];

  const onQuickCard = (card: QuickCard) => {
    if (card.action) card.action();
    else if (card.prompt) setPreset({ text: tr(card.prompt), seq: (preset?.seq ?? 0) + 1 });
  };

  const noAssistant = appState.value?.ready?.length === 0;

  return (
    <section ref={section} class="bt-guide-welcome" aria-label={tr('guide.title')}>
      <div class="bt-guide-inner">
        <header class="bt-guide-head">
          <div class="bt-guide-title-row">
            <span class="bt-guide-mark" aria-hidden="true">
              <DesignIcon name="sparkles" size={18} />
            </span>
            <h1 class="ds-title">{tr('guide.title')}</h1>
          </div>
          <p class="bt-guide-sub">{tr('guide.subtitle')}</p>
        </header>

        {noAssistant ? null : (
          <div class="bt-guide-cards">
            {quickCards.map((card) => (
              <button key={card.id} type="button" class="bt-guide-card" onClick={() => onQuickCard(card)}>
                <span class="bt-guide-card-icon" aria-hidden="true">
                  <DesignIcon name={card.icon} size={16} />
                </span>
                <span class="bt-guide-card-text">
                  <span class="bt-guide-card-title">{tr(card.title)}</span>
                  <span class="ds-meta">{tr(card.line)}</span>
                </span>
              </button>
            ))}
          </div>
        )}

        {!mySpace && !noAssistant ? (
          <div class="bt-guide-dest">
            <div class="bt-guide-dest-row">
              <StatusBadge tone="amber" icon="folder">
                {tr('guide.missingSpaceTitle')}
              </StatusBadge>
            </div>
            <span class="ds-meta">{tr('guide.missingSpaceHint')}</span>
            <div class="bt-guide-dest-row">
              {visibleProjects.length === 0 ? (
                <Button variant="ghost" size="sm" icon="plus" onClick={() => go('projects', 'add')}>
                  {tr('launch.addProject')}
                </Button>
              ) : null}
              <Button variant="primary" size="sm" icon="home" disabled={creatingSpace} onClick={() => void handleCreateSpace()}>
                {tr(creatingSpace ? 'guide.creatingSpace' : 'guide.createMySpace')}
              </Button>
            </div>
          </div>
        ) : null}

        <Composer
          mode="launch"
          project={targetProject}
          onProjectChange={setSelectedProjectId}
          onCreated={onSessionCreated}
          placeholder={tr('guide.placeholder')}
          preset={preset}
        />
      </div>
    </section>
  );
}
