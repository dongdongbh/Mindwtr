import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore, type AppData, type Project, type Section, type Task } from '@mindwtr/core';
import { useUiStore } from '../../../store/ui-store';
import { useProjectSectionActions } from './useProjectSectionActions';

const baseSection: Section = {
    id: 'section-1',
    projectId: 'project-1',
    title: 'Section 1',
    order: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
};

const baseProject: Project = {
    id: 'project-1',
    title: 'Project 1',
    status: 'active',
    color: '#94a3b8',
    order: 0,
    tagIds: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('useProjectSectionActions', () => {
    beforeEach(() => {
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const setup = (overrides?: Partial<Parameters<typeof useProjectSectionActions>[0]>) => {
        const params: Parameters<typeof useProjectSectionActions>[0] = {
            t: (key) => key,
            selectedProject: baseProject,
            setEditingSectionId: vi.fn(),
            setSectionDraft: vi.fn(),
            setShowSectionPrompt: vi.fn(),
            deleteSection: vi.fn(),
            updateSection: vi.fn(),
            setSectionNotesOpen: vi.fn(),
            requestConfirmation: vi.fn(async () => true),
            ...overrides,
        };

        const hook = renderHook(() => useProjectSectionActions(params));
        return { hook, params };
    };

    it('does not delete section when confirmation is cancelled', async () => {
        const requestConfirmation = vi.fn(async () => false);
        const { hook, params } = setup({ requestConfirmation });

        await act(async () => {
            await hook.result.current.handleDeleteSection(baseSection);
        });

        expect(requestConfirmation).toHaveBeenCalledWith({
            title: 'projects.sectionsLabel',
            description: 'projects.deleteSectionConfirm',
            confirmLabel: 'Delete',
            destructive: true,
            cancelLabel: 'Cancel',
        });
        expect(params.deleteSection).not.toHaveBeenCalled();
    });

    it('deletes section when confirmation is accepted', async () => {
        const { hook, params } = setup();

        await act(async () => {
            await hook.result.current.handleDeleteSection(baseSection);
        });

        expect(params.deleteSection).toHaveBeenCalledWith(baseSection.id);
    });

    it('opens add section prompt only when a project is selected', () => {
        const withoutProject = setup({ selectedProject: undefined });
        act(() => {
            withoutProject.hook.result.current.handleAddSection();
        });
        expect(withoutProject.params.setShowSectionPrompt).not.toHaveBeenCalled();

        const withProject = setup({ selectedProject: baseProject });
        act(() => {
            withProject.hook.result.current.handleAddSection();
        });
        expect(withProject.params.setEditingSectionId).toHaveBeenCalledWith(null);
        expect(withProject.params.setSectionDraft).toHaveBeenCalledWith('');
        expect(withProject.params.setShowSectionPrompt).toHaveBeenCalledWith(true);
    });

    it('does not settle a pending delete after the project becomes read-only', async () => {
        let resolveConfirmation!: (confirmed: boolean) => void;
        const requestConfirmation = vi.fn(() => new Promise<boolean>((resolve) => {
            resolveConfirmation = resolve;
        }));
        const deleteSection = vi.fn();
        const baseParams: Parameters<typeof useProjectSectionActions>[0] = {
            t: (key) => key,
            selectedProject: baseProject,
            setEditingSectionId: vi.fn(),
            setSectionDraft: vi.fn(),
            setShowSectionPrompt: vi.fn(),
            deleteSection,
            updateSection: vi.fn(),
            setSectionNotesOpen: vi.fn(),
            requestConfirmation,
        };
        const { result, rerender } = renderHook(
            ({ readOnly }: { readOnly: boolean }) => useProjectSectionActions({ ...baseParams, readOnly }),
            { initialProps: { readOnly: false } },
        );

        let deleteRun!: Promise<void>;
        act(() => {
            deleteRun = result.current.handleDeleteSection(baseSection);
        });
        rerender({ readOnly: true });
        await act(async () => {
            resolveConfirmation(true);
            await deleteRun;
        });

        expect(deleteSection).not.toHaveBeenCalled();
    });

    it('converts a section into a project with an Undo toast that puts it back (#1288)', async () => {
        const at = '2026-01-01T00:00:00.000Z';
        const tasks: Task[] = [2, 1].map((n) => ({
            id: `t${n}`, title: `Task ${n}`, status: 'next', projectId: 'project-1', sectionId: 'section-1',
            order: n, orderNum: n, tags: [], contexts: [], createdAt: at, updatedAt: at,
        }));
        let saved: AppData = { tasks, projects: [baseProject], sections: [baseSection], areas: [], settings: { deviceId: 'dev' } };
        setStorageAdapter({ getData: async () => saved, saveData: async (data) => { saved = structuredClone(data); } });
        useTaskStore.setState({ _allTasks: tasks, _allProjects: [baseProject], _allSections: [baseSection], _allAreas: [],
            settings: { deviceId: 'dev' }, persistenceFailure: null });
        useUiStore.setState({ toasts: [] });
        const { hook } = setup({ t: (key) => (key === 'projects.convertSectionSuccess' ? 'Made "{{section}}" a project ({{count}} tasks)' : key) });

        await act(async () => {
            await hook.result.current.handleConvertSectionToProject(baseSection);
        });

        const created = useTaskStore.getState()._allProjects.find((project) => project.title === 'Section 1');
        expect(created?.deletedAt).toBeUndefined();
        expect(useTaskStore.getState()._allSections[0].deletedAt).toBeTruthy();
        expect(useTaskStore.getState()._allTasks.map((task) => [task.id, task.projectId, task.order]))
            .toEqual([['t2', created?.id, 1], ['t1', created?.id, 0]]);
        const toasts = useUiStore.getState().toasts;
        const toast = toasts[toasts.length - 1];
        expect(toast.message).toBe('Made "Section 1" a project (2 tasks)');

        await act(async () => {
            toast.action!.onClick();
            await new Promise((resolve) => setTimeout(resolve, 0));
            await flushPendingSave();
        });
        expect(useTaskStore.getState()._allSections[0].deletedAt).toBeUndefined();
        expect(useTaskStore.getState()._allTasks.every((task) => task.projectId === 'project-1' && task.sectionId === 'section-1')).toBe(true);
        expect(useTaskStore.getState()._allProjects.find((project) => project.id === created?.id)?.deletedAt).toBeTruthy();
        resetForTests();
    });
});
