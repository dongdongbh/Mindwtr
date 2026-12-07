import { useCallback, useRef } from 'react';
import { flushPendingSave, formatI18nTemplate, prepareSectionToProject, tFallback, useTaskStore, type Project, type Section, type SectionToProjectReceipt } from '@mindwtr/core';
import type { ConfirmationRequestOptions } from '../../../hooks/useConfirmDialog';
import { showUndoToast } from '../../../lib/undo-registry';
import { useUiStore } from '../../../store/ui-store';

type UseProjectSectionActionsParams = {
    t: (key: string) => string;
    selectedProject: Project | undefined;
    readOnly?: boolean;
    setEditingSectionId: (id: string | null) => void;
    setSectionDraft: (value: string) => void;
    setShowSectionPrompt: (value: boolean) => void;
    deleteSection: (id: string) => void;
    updateSection: (id: string, updates: Partial<Section>) => void;
    setSectionNotesOpen: (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
    requestConfirmation: (options: ConfirmationRequestOptions) => Promise<boolean>;
};

export function useProjectSectionActions({
    t,
    selectedProject,
    readOnly = false,
    setEditingSectionId,
    setSectionDraft,
    setShowSectionPrompt,
    deleteSection,
    updateSection,
    setSectionNotesOpen,
    requestConfirmation,
}: UseProjectSectionActionsParams) {
    const selectedProjectRef = useRef(selectedProject);
    selectedProjectRef.current = selectedProject;
    const readOnlyRef = useRef(readOnly);
    readOnlyRef.current = readOnly;
    const isReadOnly = useCallback(() => {
        const current = selectedProjectRef.current;
        if (!current || readOnlyRef.current || current.status === 'archived') return true;
        return useTaskStore.getState()._allProjects?.find((project) => project.id === current.id)?.status === 'archived';
    }, []);

    const handleAddSection = useCallback(() => {
        if (isReadOnly()) return;
        setEditingSectionId(null);
        setSectionDraft('');
        setShowSectionPrompt(true);
    }, [isReadOnly, setEditingSectionId, setSectionDraft, setShowSectionPrompt]);

    const handleRenameSection = useCallback((section: Section) => {
        if (isReadOnly()) return;
        setEditingSectionId(section.id);
        setSectionDraft(section.title);
        setShowSectionPrompt(true);
    }, [isReadOnly, setEditingSectionId, setSectionDraft, setShowSectionPrompt]);

    const handleDeleteSection = useCallback(async (section: Section) => {
        if (isReadOnly()) return;
        const confirmed = await requestConfirmation({
            title: t('projects.sectionsLabel'),
            description: t('projects.deleteSectionConfirm'),
            confirmLabel: tFallback(t, 'common.delete', 'Delete'),
            destructive: true,
            cancelLabel: tFallback(t, 'common.cancel', 'Cancel'),
        });
        if (confirmed && !isReadOnly()) {
            deleteSection(section.id);
        }
    }, [deleteSection, isReadOnly, requestConfirmation, t]);

    const handleConvertSectionToProject = useCallback(async (section: Section) => {
        if (isReadOnly()) return;
        const failed = (message: string, retry?: () => void) => useUiStore.getState().showToast(
            message,
            'error',
            5000,
            retry ? { label: tFallback(t, 'common.retry', 'Retry'), onClick: retry } : undefined,
        );
        const convertFailed = tFallback(t, 'projects.convertSectionFailed', 'Could not convert section.');
        const undoFailed = tFallback(t, 'projects.convertSectionUndoFailed', 'Could not undo converting section.');
        const prepared = prepareSectionToProject(useTaskStore.getState(), section.id);
        if (!prepared.ok) {
            failed(convertFailed);
            return;
        }
        const converted = await useTaskStore.getState().convertSectionToProject(prepared.command);
        if (!converted.success) {
            failed(convertFailed);
            return;
        }
        const undo = async (receipt: SectionToProjectReceipt) => {
            const retry = () => { void undo(receipt); };
            try {
                await flushPendingSave();
            } catch {
                failed(undoFailed, retry);
                return;
            }
            const outcome = await useTaskStore.getState().undoSectionToProject(receipt);
            if (!outcome.success) failed(undoFailed, outcome.reason === 'save-failed' ? retry : undefined);
        };
        showUndoToast(
            formatI18nTemplate(tFallback(t, 'projects.convertSectionSuccess', 'Made "{{section}}" a project ({{count}} tasks)'), {
                section: converted.receipt.preview.sectionTitle,
                count: converted.receipt.tasks.length,
            }),
            () => { void undo(converted.receipt); },
            t,
        );
    }, [isReadOnly, t]);

    const handleToggleSection = useCallback((section: Section) => {
        if (isReadOnly()) return;
        updateSection(section.id, { isCollapsed: !section.isCollapsed });
    }, [isReadOnly, updateSection]);

    const handleToggleSectionNotes = useCallback((sectionId: string) => {
        setSectionNotesOpen((prev) => ({ ...prev, [sectionId]: !prev[sectionId] }));
    }, [setSectionNotesOpen]);

    return {
        handleAddSection,
        handleRenameSection,
        handleDeleteSection,
        handleConvertSectionToProject,
        handleToggleSection,
        handleToggleSectionNotes,
    };
}
