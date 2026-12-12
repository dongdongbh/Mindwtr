import { useId, useMemo, useState } from 'react';
import {
    createSectionMoveToProjectPreviewer,
    formatI18nTemplate,
    prepareSectionMoveToProject,
    tFallback,
    useTaskStore,
    type Project,
    type Section,
} from '@mindwtr/core';
import { Dialog, DialogBody, DialogFooter, DialogHeader } from '../../ui/Dialog';

type Prepared = Extract<ReturnType<typeof prepareSectionMoveToProject>, { ok: true }>;
type Success = Extract<Awaited<ReturnType<ReturnType<typeof useTaskStore.getState>['moveSectionToProject']>>, { success: true }>;

export function MoveSectionToProjectDialog({ section, projects, onCancel, onSuccess, t }: {
    section: Section;
    projects: Project[];
    onCancel: () => void;
    onSuccess: (result: Success) => void;
    t: (key: string) => string;
}) {
    const titleId = useId();
    const [destinationId, setDestinationId] = useState('');
    const [prepared, setPrepared] = useState<Prepared | null>(null);
    const [busy, setBusy] = useState(false);
    const [retryOnly, setRetryOnly] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const _allProjects = useTaskStore((state) => state._allProjects);
    const _allSections = useTaskStore((state) => state._allSections);
    const _allTasks = useTaskStore((state) => state._allTasks);
    const previewDestination = useMemo(
        () => createSectionMoveToProjectPreviewer({ _allProjects, _allSections, _allTasks }, section.id),
        [_allProjects, _allSections, _allTasks, section.id],
    );
    const destinations = useMemo(
        () => projects.filter((project) => previewDestination(project.id).ok),
        [projects, previewDestination],
    );
    const preview = destinationId ? previewDestination(destinationId) : null;
    const shownPreview = prepared?.preview ?? (preview?.ok ? preview : null);
    const titleLabel = tFallback(t, 'projects.moveSectionTitle', 'Move section to project');
    const actionLabel = tFallback(t, 'projects.moveSectionToProject', 'Move to project…');

    const save = async () => {
        if (busy) return;
        const plan = prepared ?? prepareSectionMoveToProject(useTaskStore.getState(), section.id, destinationId);
        if (!plan.ok) {
            setError(tFallback(t, 'projects.moveSectionFailed', 'Could not move section.'));
            return;
        }
        setPrepared(plan);
        setBusy(true);
        setError(null);
        try {
            const result = await useTaskStore.getState().moveSectionToProject(plan.command);
            if (result.success) {
                onSuccess(result);
                return;
            }
            setError(tFallback(t, 'projects.moveSectionFailed', 'Could not move section.'));
            if (result.reason === 'save-failed') setRetryOnly(true);
            else setPrepared(null);
        } catch {
            setError(tFallback(t, 'projects.moveSectionFailed', 'Could not move section.'));
            setRetryOnly(true);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog
            labelledBy={titleId}
            onClose={() => { if (!busy && !retryOnly) onCancel(); }}
            closeOnBackdrop={!busy && !retryOnly}
            overlayClassName="p-4"
        >
            <DialogHeader className="px-5 pt-5 pb-4">
                <h3 id={titleId} className="text-lg font-semibold">{titleLabel}</h3>
            </DialogHeader>
            <DialogBody className="space-y-4 px-5 pb-5">
                {destinations.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                        {tFallback(t, 'projects.moveSectionNoDestinations', 'No other projects available.')}
                    </p>
                ) : (
                    <label className="block text-sm font-medium">
                        {tFallback(t, 'projects.convertDestination', 'Destination project')}
                        <select
                            value={destinationId}
                            onChange={(event) => {
                                setDestinationId(event.target.value);
                                setPrepared(null);
                                setError(null);
                            }}
                            disabled={busy || retryOnly}
                            className="mt-1 w-full rounded-lg border border-border bg-card px-3 py-2"
                        >
                            <option value="">{tFallback(t, 'projects.convertChooseDestination', 'Choose a project')}</option>
                            {destinations.map((project) => (
                                <option key={project.id} value={project.id}>{project.title}</option>
                            ))}
                        </select>
                    </label>
                )}
                {shownPreview && (
                    <p className="text-sm text-muted-foreground">
                        {formatI18nTemplate(
                            shownPreview.taskCount === 1
                                ? tFallback(t, 'projects.moveSectionSummarySingular', 'Move "{{section}}" ({{count}} task) to {{destination}}.')
                                : tFallback(t, 'projects.moveSectionSummary', 'Move "{{section}}" ({{count}} tasks) to {{destination}}.'),
                            {
                                section: shownPreview.sectionTitle,
                                count: shownPreview.taskCount,
                                destination: shownPreview.destinationTitle,
                            },
                        )}
                    </p>
                )}
                {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            </DialogBody>
            <DialogFooter className="flex justify-end gap-2 border-t border-border px-5 py-4">
                <button
                    type="button"
                    disabled={busy || retryOnly}
                    onClick={onCancel}
                    className="rounded-lg border border-border px-4 py-2 disabled:opacity-50"
                >
                    {t('common.cancel')}
                </button>
                <button
                    type="button"
                    disabled={busy || !shownPreview}
                    aria-busy={busy}
                    onClick={() => { void save(); }}
                    className="rounded-lg bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50"
                >
                    {retryOnly ? tFallback(t, 'common.retry', 'Retry') : actionLabel}
                </button>
            </DialogFooter>
        </Dialog>
    );
}
