import { useCallback, useEffect, useRef, useState } from 'react';
import {
    buildQuickAddParseOptions,
    flushPendingSave,
    getProjectNextActionPromptData,
    parseProjectNextActionInput,
    useTaskStore,
} from '@mindwtr/core';
import { useLanguage } from '../../contexts/language-context';
import { dispatchNavigateEvent } from '../../lib/navigation-events';
import { reportError } from '../../lib/report-error';
import { useUiStore, type ProjectNextActionPromptState } from '../../store/ui-store';
import { ProjectNextActionPrompt } from './ProjectNextActionPrompt';
import { runAfterTaskEditExit } from './task-edit-session';

type TaskStoreState = ReturnType<typeof useTaskStore.getState>;

const findTask = (state: TaskStoreState, taskId: string) =>
    state._tasksById.get(taskId) ?? state._allTasks.find((candidate) => candidate.id === taskId);

const isPromptStillValid = (state: TaskStoreState, prompt: ProjectNextActionPromptState): boolean => {
    const completedTask = findTask(state, prompt.completedTaskId);
    if (
        !completedTask
        || completedTask.deletedAt
        || completedTask.status !== 'done'
        || completedTask.projectId !== prompt.projectId
    ) {
        return false;
    }
    const project = state._projectsById.get(prompt.projectId)
        ?? state._allProjects.find((candidate) => candidate.id === prompt.projectId);
    return Boolean(project && !project.deletedAt && project.status === 'active');
};

const isCurrentPrompt = (prompt: ProjectNextActionPromptState) =>
    useUiStore.getState().projectNextActionPrompt === prompt
    && isPromptStillValid(useTaskStore.getState(), prompt);

const closePrompt = (prompt: ProjectNextActionPromptState) => {
    if (useUiStore.getState().projectNextActionPrompt === prompt) {
        useUiStore.getState().setProjectNextActionPrompt(null);
    }
};

export function openProjectNextActionPrompt(completedTaskId: string): void {
    const state = useTaskStore.getState();
    const completedTask = findTask(state, completedTaskId);
    if (!completedTask) return;
    const promptData = getProjectNextActionPromptData(
        completedTask,
        state._allTasks,
        state._allProjects,
        state._allSections,
    );
    if (!promptData) return;
    useUiStore.getState().setProjectNextActionPrompt({
        completedTaskId,
        candidates: promptData.candidates,
        projectId: promptData.project.id,
        projectTitle: promptData.project.title,
        sectionId: completedTask.sectionId,
        scope: promptData.scope,
        sectionTitle: promptData.scope === 'section' && completedTask.sectionId
            ? state.sections.find((section) => section.id === completedTask.sectionId)?.title
            : undefined,
    });
}

export function ProjectNextActionPromptHost() {
    const { t } = useLanguage();
    const prompt = useUiStore((state) => state.projectNextActionPrompt);
    const promptStillValid = useTaskStore((state) => !prompt || isPromptStillValid(state, prompt));
    const [title, setTitle] = useState('');
    const [titleLocked, setTitleLocked] = useState(false);
    const [isAddingTask, setIsAddingTask] = useState(false);
    const createdNextActionRef = useRef<string | null>(null);
    const addInFlightRef = useRef<ProjectNextActionPromptState | null>(null);

    useEffect(() => {
        createdNextActionRef.current = null;
        setTitleLocked(false);
        setTitle('');
    }, [prompt]);

    useEffect(() => {
        if (prompt && !promptStillValid) closePrompt(prompt);
    }, [prompt, promptStillValid]);

    const handleCancel = useCallback(() => {
        if (prompt) closePrompt(prompt);
    }, [prompt]);

    const handleChooseTask = useCallback((nextTaskId: string) => {
        if (!prompt || !isCurrentPrompt(prompt)) return;
        const candidate = findTask(useTaskStore.getState(), nextTaskId);
        if (
            !candidate
            || candidate.deletedAt
            || candidate.projectId !== prompt.projectId
            || candidate.status === 'done'
            || candidate.status === 'archived'
        ) {
            return;
        }
        void useTaskStore.getState().moveTask(nextTaskId, 'next')
            .then((result) => {
                if (!result.success) {
                    throw new Error(result.error || 'Failed to choose next action');
                }
                closePrompt(prompt);
            })
            .catch((error) => reportError('Failed to choose project next action', error));
    }, [prompt]);

    const runAddTask = useCallback((openEditor: boolean) => {
        if (!prompt || !isCurrentPrompt(prompt) || addInFlightRef.current) return;
        const rawTitle = title.trim();
        if (!rawTitle) return;
        const state = useTaskStore.getState();
        const { title: parsedTitle, props } = parseProjectNextActionInput(rawTitle, {
            projectId: prompt.projectId,
            sectionId: prompt.sectionId,
            projects: state.projects,
            areas: state.areas,
            parseOptions: buildQuickAddParseOptions(state.settings, state),
        });
        addInFlightRef.current = prompt;
        setIsAddingTask(true);
        void (async () => {
            if (createdNextActionRef.current) {
                const id = createdNextActionRef.current;
                await useTaskStore.getState().persistSnapshot();
                await flushPendingSave();
                return { success: true as const, id };
            }
            const result = await useTaskStore.getState().addTask(parsedTitle, props);
            if (result.success && openEditor && result.id) {
                if (useUiStore.getState().projectNextActionPrompt === prompt) {
                    createdNextActionRef.current = result.id;
                    setTitleLocked(true);
                }
                await flushPendingSave();
            }
            return result;
        })()
            .then((result) => {
                if (!result.success) {
                    throw new Error(result.error || 'Failed to add next action');
                }
                if (openEditor && !result.id) {
                    throw new Error('The new next action did not return an id');
                }
                if (!isCurrentPrompt(prompt)) return;
                if (openEditor && result.id) {
                    void import('../../lib/app-log').then(({ logInfo }) => logInfo('Project next action saved for editing', {
                        scope: 'project-next-action',
                        extra: { releaseCheck: 'v1.3.1/next-action-save-edit', stage: 'persisted' },
                    })).catch(() => undefined);
                    const createdId = result.id;
                    runAfterTaskEditExit(() => {
                        useTaskStore.getState().setHighlightTask(createdId);
                        const ui = useUiStore.getState();
                        ui.setProjectView({ selectedProjectId: props.projectId || prompt.projectId });
                        ui.setTaskExpanded(createdId, false);
                        ui.setEditingTaskId(createdId);
                        dispatchNavigateEvent('projects');
                    });
                }
                closePrompt(prompt);
            })
            .catch((error) => {
                reportError('Failed to add project next action', error);
                useUiStore.getState().showToast(t('task.addFailed'), 'error');
            })
            .finally(() => {
                if (addInFlightRef.current === prompt) {
                    addInFlightRef.current = null;
                    setIsAddingTask(false);
                }
            });
    }, [prompt, t, title]);

    const handleAddTask = useCallback(() => runAddTask(false), [runAddTask]);
    const handleAddTaskAndEdit = useCallback(() => runAddTask(true), [runAddTask]);

    const handleCompleteProject = useCallback(() => {
        if (!prompt || !isCurrentPrompt(prompt)) return;
        void Promise.resolve(useTaskStore.getState().updateProject(prompt.projectId, { status: 'archived' }, 'complete'))
            .then((result) => {
                if (result && result.success === false) {
                    throw new Error(result.error || 'Failed to complete project');
                }
                closePrompt(prompt);
            })
            .catch((error) => reportError('Failed to complete project from next-action prompt', error, { userMessage: t('projects.archiveFailed') }));
    }, [prompt, t]);

    if (!prompt || !promptStillValid) return null;

    return (
        <ProjectNextActionPrompt
            isOpen
            candidates={prompt.candidates}
            projectTitle={prompt.projectTitle}
            scope={prompt.scope}
            sectionTitle={prompt.sectionTitle}
            newTitle={title}
            isAddingTask={isAddingTask}
            titleLocked={titleLocked}
            onAddTask={handleAddTask}
            onAddTaskAndEdit={handleAddTaskAndEdit}
            onCancel={handleCancel}
            onChooseTask={handleChooseTask}
            onCompleteProject={handleCompleteProject}
            onNewTitleChange={setTitle}
            t={t}
        />
    );
}
