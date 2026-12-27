import { logInfo } from '../../../lib/app-log';
import { useState, useCallback, useRef } from 'react';
import { DndContext, type DragEndEvent, closestCenter, useSensor, useSensors, PointerSensor, KeyboardSensor } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Trash2, ChevronDown, ChevronRight, Pencil, Check, X, ExternalLink } from 'lucide-react';
import { setTaxonomyNote, DEFAULT_AREA_COLOR, formatI18nTemplate, getPersonNameKey, getPersonTaskCounts, sortViewSectionDefinitions, translateWithFallback, useTaskStore, type Area, type Person, type ViewSectionDefinition,
    baseTextCollator, buildSomedaySectionsSettingsUpdate, isManageAreaNameTaken, isSafePersonReferenceLink, orderSomedaySections, removeSomedaySection, renameSomedaySection, updateSettingsFromLatest,
} from '@mindwtr/core';
import { AreaColorPicker } from '../projects/AreaColorPicker';
import { sortAreasByColor, sortAreasByName } from '../projects/projects-utils';
import { reportError } from '../../../lib/report-error';
import { dispatchNavigateEvent, personViewId } from '../../../lib/navigation-events';
import { isImeComposing } from '../../../lib/ime';
import { isTauriRuntime } from '../../../lib/runtime';
import type { ConfirmationRequestOptions } from '../../../hooks/useConfirmDialog';

type Labels = {
    manage: string;
};

type SettingsManagePageProps = {
    t: Labels;
    translate: (key: string) => string;
    requestConfirmation: (options: ConfirmationRequestOptions) => Promise<boolean>;
};


function SortableAreaRow({
    area,
    onDelete,
    onUpdateName,
    onUpdateColor,
    translate,
}: {
    area: Area;
    onDelete: (id: string) => void;
    onUpdateName: (id: string, name: string) => Promise<boolean>;
    onUpdateColor: (id: string, color: string | undefined) => void;
    translate: (key: string) => string;
}) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: area.id });
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : 1,
    };
    const skipBlurCommitRef = useRef(false);
    const committingRef = useRef(false);
    const blurWithoutCommit = (input: HTMLInputElement) => {
        if (document.activeElement === input) {
            skipBlurCommitRef.current = true;
            input.blur();
            skipBlurCommitRef.current = false;
        }
    };
    const commitName = (input: HTMLInputElement) => {
        if (committingRef.current) return;
        const name = input.value.trim();
        if (!name || name === area.name) {
            input.value = area.name;
            return;
        }
        committingRef.current = true;
        void onUpdateName(area.id, name)
            .then((saved) => {
                if (!saved) input.value = area.name;
            })
            .finally(() => {
                committingRef.current = false;
            });
    };
    const commitColor = (color: string | undefined) => {
        if (color === area.color) return;
        onUpdateColor(area.id, color);
    };

    return (
        <div ref={setNodeRef} style={style} className="flex items-center gap-2">
            <button
                type="button"
                {...attributes}
                {...listeners}
                className="h-8 w-8 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted flex items-center justify-center shrink-0"
                title={translate('projects.sortAreas')}
            >
                <GripVertical className="w-4 h-4" />
            </button>
            <AreaColorPicker
                value={area.color}
                onChange={commitColor}
                title={translate('projects.color')}
                noneLabel={translate('projects.colorNone')}
                customLabel={translate('projects.colorCustom')}
                applyLabel={translate('common.ok')}
                cancelLabel={translate('common.cancel')}
            />
            <input
                key={`${area.id}-${area.updatedAt}`}
                defaultValue={area.name}
                aria-label={translateWithFallback(translate, 'areas.namePlaceholder', 'Area name')}
                onBlur={(e) => {
                    if (skipBlurCommitRef.current) {
                        skipBlurCommitRef.current = false;
                        return;
                    }
                    commitName(e.currentTarget);
                }}
                onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.value = area.name;
                        blurWithoutCommit(e.currentTarget);
                        return;
                    }
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        commitName(e.currentTarget);
                        blurWithoutCommit(e.currentTarget);
                    }
                }}
                className="flex-1 bg-muted/50 border border-border rounded px-2 py-1 text-sm min-w-0"
            />
            <button
                type="button"
                onClick={() => onDelete(area.id)}
                className="text-destructive hover:bg-destructive/10 h-8 w-8 rounded-md transition-colors flex items-center justify-center shrink-0"
                title={translate('common.delete')}
            >
                <Trash2 className="w-4 h-4" />
            </button>
        </div>
    );
}

function SortableViewSectionRow({
    section,
    onDelete,
    onUpdateTitle,
    translate,
}: {
    section: ViewSectionDefinition;
    onDelete: (id: string) => void;
    onUpdateTitle: (id: string, title: string) => void;
    translate: (key: string) => string;
}) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: section.id });
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : 1,
    };
    const commitTitle = (raw: string) => {
        const title = raw.trim();
        if (!title || title === section.title) return;
        onUpdateTitle(section.id, title);
    };

    return (
        <div ref={setNodeRef} style={style} className="flex items-center gap-2">
            <button
                type="button"
                {...attributes}
                {...listeners}
                className="h-8 w-8 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted flex items-center justify-center shrink-0"
                title={translate('projects.reorderSections')}
            >
                <GripVertical className="w-4 h-4" />
            </button>
            <input
                key={`${section.id}-${section.title}`}
                defaultValue={section.title}
                aria-label={translateWithFallback(translate, 'viewSections.nameHint', 'Section name')}
                onBlur={(event) => commitTitle(event.currentTarget.value)}
                onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        commitTitle(event.currentTarget.value);
                        event.currentTarget.blur();
                    }
                }}
                className="flex-1 bg-muted/50 border border-border rounded px-2 py-1 text-sm min-w-0"
            />
            <button
                type="button"
                onClick={() => onDelete(section.id)}
                className="text-destructive hover:bg-destructive/10 h-8 w-8 rounded-md transition-colors flex items-center justify-center shrink-0"
                title={translate('common.delete')}
            >
                <Trash2 className="w-4 h-4" />
            </button>
        </div>
    );
}


function NewTokenRow({ kind, onCreate, translate, disabled = false }: {
    kind: 'context' | 'tag';
    onCreate: (name: string) => Promise<void>;
    disabled?: boolean;
    translate: (key: string) => string;
}) {
    const [name, setName] = useState('');
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState(false);
    const label = translate(kind === 'context' ? 'contexts.new' : 'tags.new');
    const save = async () => {
        if (saving || disabled || !name.trim()) return;
        setSaving(true);
        setFailed(false);
        try {
            await onCreate(name.trim());
            void logInfo('Saved context or tag created', { scope: 'settings', force: true, extra: { releaseCheck: 'v1.3.7/saved-taxonomy', taxonomyKind: kind, outcome: 'persisted' } });
            setName('');
        } catch (error) {
            setFailed(true);
            reportError('Failed to create saved task token', error);
        } finally {
            setSaving(false);
        }
    };
    return (
        <div className="border-t border-border/50 pt-3 space-y-2">
            <label htmlFor={`manage-new-${kind}`} className="text-xs text-muted-foreground font-medium">{label}</label>
            <div className="flex items-center gap-2">
                <input
                    id={`manage-new-${kind}`}
                    value={name}
                    onChange={(event) => { if (!saving && !failed) setName(event.target.value); }}
                    onKeyDown={(event) => {
                        if (isImeComposing(event)) return;
                        if (event.key === 'Enter') { event.preventDefault(); void save(); }
                        if (event.key === 'Escape' && !saving && !failed) { setName(''); setFailed(false); }
                    }}
                    placeholder={translate(kind === 'context' ? 'taskEdit.contextsPlaceholder' : 'taskEdit.tagsPlaceholder')}
                    disabled={saving || disabled || failed}
                    aria-invalid={failed}
                    aria-describedby={failed ? `manage-new-${kind}-error` : undefined}
                    className="min-h-11 min-w-0 flex-1 bg-muted/50 border border-border rounded px-2 py-1 text-sm"
                />
                <button type="button" onClick={() => void save()} disabled={saving || disabled || !name.trim()}
                    className="min-h-11 px-3 py-1.5 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
                    {translate(saving ? 'common.loading' : 'common.add')}
                </button>
            </div>
            {failed && <p id={`manage-new-${kind}-error`} role="alert" className="text-sm text-destructive">{translate('settings.feedback.saveFailed')}</p>}
            {failed && <button type="button" onClick={() => { setName(''); setFailed(false); }} disabled={saving} className="text-sm text-muted-foreground hover:text-foreground">{translate('common.close')}</button>}
        </div>
    );
}

type TokenEditorState = {
    kind: 'context' | 'tag';
    from: string;
    values: string[];
    draft: string;
    editing: boolean;
    saving: boolean;
    failed: boolean;
};

function TokenDescription({ value, disabled, translate }: {
    value: string;
    disabled: boolean;
    translate: (key: string) => string;
}) {
    const note = useTaskStore(s => s.settings.taxonomyNotes?.[value.toLowerCase()]?.text ?? '');
    const [draft, setDraft] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState(false);
    const label = translate('taskEdit.descriptionLabel');
    const save = async () => {
        if (draft === null) return;
        setSaving(true);
        setFailed(false);
        try {
            await updateSettingsFromLatest(current => ({
                taxonomyNotes: setTaxonomyNote(current.taxonomyNotes, value, draft),
            }));
            setDraft(null);
        } catch {
            setFailed(true);
        } finally {
            setSaving(false);
        }
    };
    return draft === null ? (
        <button type="button" className="mx-2 mb-2 block text-left text-xs text-muted-foreground whitespace-pre-wrap break-words hover:underline"
            disabled={disabled} aria-label={label + ' ' + value} onClick={() => setDraft(note)}>
            {note || '+ ' + label}
        </button>
    ) : (
        <div className="mx-2 mb-2 space-y-1 text-sm">
            <textarea aria-label={label + ' ' + value} value={draft} disabled={saving || disabled}
                className="block w-full rounded border bg-background p-2"
                onChange={event => setDraft(event.target.value)} />
            {failed && <p role="alert">{translate('settings.feedback.saveFailed')}</p>}
            <button type="button" className="mr-3 font-medium" disabled={saving || disabled}
                onClick={() => void save()}>{translate('common.save')}</button>
            <button type="button" disabled={saving} onClick={() => { setDraft(null); setFailed(false); }}>
                {translate('common.cancel')}
            </button>
        </div>
    );
}

function TokenRow({ value, state, disabled, onEdit, onDraft, onSave, onDelete, onCancel, translate }: {
    value: string;
    state?: TokenEditorState;
    disabled: boolean;
    onEdit: () => void;
    onDraft: (draft: string) => void;
    onSave: () => void;
    onDelete: () => void;
    onCancel: () => void;
    translate: (key: string) => string;
}) {
    const busy = disabled || state?.saving;
    return (
        <>
            {state?.editing ? (
                <div className="flex items-center gap-2">
                    <input
                        type="text"
                        aria-label={translate(state.kind === 'context' ? 'contexts.title' : 'tags.title')}
                        disabled={busy || state.failed}
                        value={state.draft}
                        onChange={(event) => onDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if (isImeComposing(event)) return;
                            if (event.key === 'Enter') { event.preventDefault(); onSave(); }
                            if (event.key === 'Escape' && !busy && !state.failed) onCancel();
                        }}
                        autoFocus
                        className="flex-1 bg-muted/50 border border-border rounded px-2 py-1 text-sm min-w-0"
                    />
                    <button type="button" disabled={busy || !state.draft.trim()} onClick={onSave}
                        className="text-primary hover:bg-primary/10 h-8 w-8 rounded-md transition-colors flex items-center justify-center shrink-0"
                        title={translate('common.save')}><Check className="w-4 h-4" /></button>
                    <button type="button" disabled={busy} onClick={onCancel}
                        className="text-muted-foreground hover:bg-muted h-8 w-8 rounded-md transition-colors flex items-center justify-center shrink-0"
                        title={translate(state.failed ? 'common.close' : 'common.cancel')}><X className="w-4 h-4" /></button>
                </div>
            ) : (
                <div className="flex items-center gap-2 group">
                    <span className="flex-1 px-2 py-1 text-sm min-w-0 truncate">{value}</span>
                    <button type="button" disabled={busy || state?.failed} onClick={onEdit}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-colors hover:bg-muted hover:text-foreground group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                        title={translate('common.edit')}><Pencil className="w-3.5 h-3.5" /></button>
                    <button type="button" disabled={busy} onClick={onDelete}
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-destructive opacity-0 transition-colors hover:bg-destructive/10 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                        title={translate('common.delete')}><Trash2 className="w-4 h-4" /></button>
                </div>
            )}
            {!state?.editing && <TokenDescription value={value} disabled={!!busy} translate={translate} />}
            {state?.failed && <p role="alert" className="text-sm text-destructive">{translate('settings.feedback.saveFailed')}</p>}
            {state?.failed && !state.editing && <button type="button" onClick={onCancel} className="text-sm text-muted-foreground hover:text-foreground">{translate('common.close')}</button>}
        </>
    );
}

function PersonRow({
    person,
    taskCount,
    onDelete,
    onRename,
    onUpdate,
    onOpen,
    resolveText,
    translate,
}: {
    person: Person;
    taskCount: number;
    onDelete: (id: string) => void;
    onRename: (id: string, name: string) => void;
    onUpdate: (id: string, updates: Partial<Person>) => void;
    onOpen: (person: Person) => void;
    resolveText: (key: string, fallback: string) => string;
    translate: (key: string) => string;
}) {
    const commitName = (raw: string) => {
        const name = raw.trim();
        if (!name || name === person.name) return;
        onRename(person.id, name);
    };
    const commitNote = (raw: string) => {
        const note = raw.trim();
        if ((person.note ?? '') === note) return;
        onUpdate(person.id, { note: note || undefined });
    };
    const commitReferenceLink = (raw: string) => {
        const referenceLink = raw.trim();
        if ((person.referenceLink ?? '') === referenceLink) return;
        onUpdate(person.id, { referenceLink: referenceLink || undefined });
    };
    const openReferenceLink = async () => {
        const referenceLink = person.referenceLink?.trim();
        if (!isSafePersonReferenceLink(referenceLink)) return;
        let openError: unknown = null;
        if (isTauriRuntime()) {
            try {
                const { open } = await import('@tauri-apps/plugin-shell');
                await open(referenceLink);
                return;
            } catch (error) {
                openError = error;
            }
        }
        const opened = window.open(referenceLink, '_blank', 'noopener,noreferrer');
        if (!opened) {
            reportError('Failed to open person reference link', openError ?? new Error('Popup blocked'));
        }
    };
    const canOpenReferenceLink = isSafePersonReferenceLink(person.referenceLink);

    return (
        <div className="rounded-md border border-border/70 bg-muted/20 p-3">
            <div className="flex items-center gap-2">
                <input
                    key={`${person.id}-name-${person.updatedAt}`}
                    defaultValue={person.name}
                    onBlur={(e) => commitName(e.target.value)}
                    onKeyDown={(e) => {
                        if (isImeComposing(e)) return;
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            commitName(e.currentTarget.value);
                            e.currentTarget.blur();
                        }
                    }}
                    aria-label={resolveText('people.name', 'Name')}
                    className="min-w-0 flex-1 bg-background border border-border rounded px-2 py-1 text-sm"
                />
                <button
                    type="button"
                    onClick={() => onOpen(person)}
                    aria-label={`${formatI18nTemplate(resolveText('people.page.open', 'Open the page for {{name}}'), { name: person.name })}: ${taskCount} ${translate('common.tasks')}`}
                    className="shrink-0 rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    {taskCount} {translate('common.tasks')}
                </button>
                <button
                    type="button"
                    onClick={() => void openReferenceLink()}
                    disabled={!canOpenReferenceLink}
                    className="text-muted-foreground hover:text-foreground hover:bg-muted h-8 w-8 rounded-md transition-colors flex items-center justify-center shrink-0 disabled:opacity-40 disabled:hover:bg-transparent"
                    title={resolveText('people.openReference', 'Open reference link')}
                >
                    <ExternalLink className="w-3.5 h-3.5" />
                </button>
                <button
                    type="button"
                    onClick={() => onDelete(person.id)}
                    className="text-destructive hover:bg-destructive/10 h-8 w-8 rounded-md transition-colors flex items-center justify-center shrink-0"
                    title={translate('common.delete')}
                >
                    <Trash2 className="w-4 h-4" />
                </button>
            </div>
            <div className="mt-2 grid gap-2 md:grid-cols-2">
                <input
                    key={`${person.id}-note-${person.updatedAt}`}
                    defaultValue={person.note ?? ''}
                    onBlur={(e) => commitNote(e.target.value)}
                    placeholder={resolveText('people.notePlaceholder', 'Note')}
                    aria-label={resolveText('people.note', 'Note')}
                    className="min-w-0 bg-background border border-border rounded px-2 py-1 text-xs"
                />
                <input
                    key={`${person.id}-reference-${person.updatedAt}`}
                    defaultValue={person.referenceLink ?? ''}
                    onBlur={(e) => commitReferenceLink(e.target.value)}
                    placeholder={resolveText('people.referencePlaceholder', 'Reference link, including obsidian://')}
                    aria-label={resolveText('people.referenceLink', 'Reference link')}
                    className="min-w-0 bg-background border border-border rounded px-2 py-1 text-xs"
                />
            </div>
        </div>
    );
}


function ManageSection({
    settingsKey,
    title,
    count,
    defaultOpen = false,
    children,
}: {
    settingsKey?: string;
    title: string;
    count: number;
    defaultOpen?: boolean;
    children: React.ReactNode;
}) {
    const [open, setOpen] = useState(defaultOpen);

    return (
        <div className="rounded-lg border border-border bg-card overflow-visible">
            <button
                type="button"
                data-settings-key={settingsKey}
                aria-expanded={open}
                onClick={() => setOpen((prev) => !prev)}
                className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-muted/50 transition-colors"
            >
                {open ? <ChevronDown className="w-4 h-4 text-muted-foreground" /> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
                <span className="font-medium text-sm">{title}</span>
                <span className="text-xs text-muted-foreground ml-auto">{count}</span>
            </button>
            {open && <div className="px-4 pb-4 space-y-2">{children}</div>}
        </div>
    );
}


export function SettingsManagePage({ t: _t, translate, requestConfirmation }: SettingsManagePageProps) {
    const areas = useTaskStore((s) => s.areas);
    const people = useTaskStore((s) => s.people);
    const allTasks = useTaskStore((s) => s._allTasks);
    const settings = useTaskStore((s) => s.settings);
    const addArea = useTaskStore((s) => s.addArea);
    const addContext = useTaskStore((s) => s.addContext);
    const addTag = useTaskStore((s) => s.addTag);
    const updateArea = useTaskStore((s) => s.updateArea);
    const deleteArea = useTaskStore((s) => s.deleteArea);
    const reorderAreas = useTaskStore((s) => s.reorderAreas);
    const deleteTag = useTaskStore((s) => s.deleteTag);
    const renameTag = useTaskStore((s) => s.renameTag);
    const deleteContext = useTaskStore((s) => s.deleteContext);
    const renameContext = useTaskStore((s) => s.renameContext);
    const addPerson = useTaskStore((s) => s.addPerson);
    const updatePerson = useTaskStore((s) => s.updatePerson);
    const renamePerson = useTaskStore((s) => s.renamePerson);
    const deletePerson = useTaskStore((s) => s.deletePerson);
    const getDerivedState = useTaskStore((s) => s.getDerivedState);

    const { allContexts, allTags } = getDerivedState();


    const [tokenEditor, setTokenEditor] = useState<TokenEditorState | null>(null);
    const contextRows = tokenEditor?.kind === 'context' ? tokenEditor.values : allContexts;
    const tagRows = tokenEditor?.kind === 'tag' ? tokenEditor.values : allTags;
    const editToken = (kind: 'context' | 'tag', from: string) => {
        if (tokenEditor?.failed || tokenEditor?.saving) return;
        setTokenEditor({ kind, from, values: kind === 'context' ? contextRows : tagRows,
            draft: from, editing: true, saving: false, failed: false });
    };
    const cancelTokenEdit = () => {
        if (!tokenEditor?.saving) setTokenEditor(null);
    };
    const changeToken = async (kind: 'context' | 'tag', from: string, mode: 'rename' | 'delete') => {
        if (tokenEditor?.saving) return;
        const current: TokenEditorState = tokenEditor ?? { kind, from,
            values: kind === 'context' ? contextRows : tagRows, draft: from, editing: false, saving: false, failed: false };
        const name = current.draft.trim();
        if (mode === 'rename' && (!name || (name === from && !current.failed))) {
            setTokenEditor(null);
            return;
        }
        const next = { ...current, editing: mode === 'rename', saving: true, failed: false };
        setTokenEditor(next);
        try {
            if (mode === 'rename') await (kind === 'context' ? renameContext(from, name) : renameTag(from, name));
            else await (kind === 'context' ? deleteContext(from) : deleteTag(from));
            setTokenEditor(null);
        } catch (error) {
            setTokenEditor({ ...next, saving: false, failed: true });
            reportError('Failed to update saved task token', error);
        }
    };


    const sortedAreas = [...areas].sort((a, b) => a.order - b.order);
    const sortedPeople = [...people].sort((a, b) => baseTextCollator.compare(a.name, b.name));
    const somedaySections = sortViewSectionDefinitions(settings?.gtd?.viewSections?.someday);
    const personTaskCountByName = getPersonTaskCounts(allTasks);
    const openPerson = (person: Person) => dispatchNavigateEvent(personViewId(person.name));


    const [newAreaName, setNewAreaName] = useState('');
    const [newAreaColor, setNewAreaColor] = useState<string | undefined>(DEFAULT_AREA_COLOR);
    const [isCreatingArea, setIsCreatingArea] = useState(false);
    const [newPersonName, setNewPersonName] = useState('');
    const [isCreatingPerson, setIsCreatingPerson] = useState(false);

    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );


    const persistSomedaySections = useCallback((edit: (stored: ViewSectionDefinition[] | undefined) => ViewSectionDefinition[] | null) => {
        void updateSettingsFromLatest((current) => {
            const next = edit(current?.gtd?.viewSections?.someday);
            return next ? buildSomedaySectionsSettingsUpdate(current, next) : null;
        }).catch((error) => reportError('Failed to update Someday sections from Settings', error));
    }, []);

    const handleViewSectionDragEnd = useCallback((event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || active.id === over.id) return;
        const ids = somedaySections.map((section) => section.id);
        const oldIndex = ids.indexOf(String(active.id));
        const newIndex = ids.indexOf(String(over.id));
        if (oldIndex === -1 || newIndex === -1) return;
        ids.splice(newIndex, 0, ...ids.splice(oldIndex, 1));
        persistSomedaySections((stored) => orderSomedaySections(stored, ids));
    }, [persistSomedaySections, somedaySections]);


    const newAreaNameTaken = isManageAreaNameTaken('newArea', newAreaName, areas);
    const handleCreateArea = useCallback(async () => {
        const name = newAreaName.trim();
        if (!name || isManageAreaNameTaken('newArea', name, useTaskStore.getState().areas)) return;
        setIsCreatingArea(true);
        try {
            await addArea(name, { color: newAreaColor });
            setNewAreaName('');
            setNewAreaColor(DEFAULT_AREA_COLOR);
        } finally {
            setIsCreatingArea(false);
        }
    }, [newAreaName, newAreaColor, addArea]);

    const handleDragEnd = useCallback((event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || active.id === over.id) return;
        const oldIndex = sortedAreas.findIndex((a) => a.id === active.id);
        const newIndex = sortedAreas.findIndex((a) => a.id === over.id);
        if (oldIndex === -1 || newIndex === -1) return;
        const reordered = [...sortedAreas];
        const [moved] = reordered.splice(oldIndex, 1);
        reordered.splice(newIndex, 0, moved);
        void reorderAreas(reordered.map((a) => a.id));
    }, [sortedAreas, reorderAreas]);

    const handleSortAreasByName = useCallback(() => {
        void reorderAreas(sortAreasByName(sortedAreas));
    }, [sortedAreas, reorderAreas]);
    const handleSortAreasByColor = useCallback(() => {
        void reorderAreas(sortAreasByColor(sortedAreas));
    }, [sortedAreas, reorderAreas]);

    const handleCreatePerson = useCallback(async () => {
        const name = newPersonName.trim();
        if (!name) return;
        setIsCreatingPerson(true);
        try {
            await addPerson(name);
            setNewPersonName('');
        } finally {
            setIsCreatingPerson(false);
        }
    }, [addPerson, newPersonName]);

    const resolveText = (key: string, fallback: string) => {
        return translateWithFallback(translate, key, fallback);
    };
    const confirmDelete = useCallback(async (
        messageKey: string,
        fallback: string,
        onConfirm: () => void,
        params: Record<string, string> = {},
    ) => {
        const confirmed = await requestConfirmation({
            title: resolveText('common.delete', 'Delete'),
            description: formatI18nTemplate(resolveText(messageKey, fallback), params),
            confirmLabel: resolveText('common.delete', 'Delete'),
            destructive: true,
            cancelLabel: resolveText('common.cancel', 'Cancel'),
        });
        if (confirmed) onConfirm();
    }, [requestConfirmation, resolveText]);

    const handleUpdateAreaName = useCallback(async (id: string, name: string): Promise<boolean> => {
        const trimmed = name.trim();
        if (!trimmed) return false;
        const colliding = areas.find(
            (candidate) => candidate.id !== id && !candidate.deletedAt && candidate.name.trim().toLowerCase() === trimmed.toLowerCase(),
        );
        if (colliding) {
            const source = areas.find((candidate) => candidate.id === id);
            const confirmed = await requestConfirmation({
                title: resolveText('areas.manage', 'Manage Areas'),
                description: `Merge "${source?.name ?? ''}" into "${colliding.name}"?`,
                confirmLabel: resolveText('common.save', 'Save'),
                cancelLabel: resolveText('common.cancel', 'Cancel'),
            });
            if (!confirmed) return false;
        }
        await updateArea(id, { name: trimmed });
        return true;
    }, [areas, requestConfirmation, resolveText, updateArea]);

    return (
        <div className="space-y-6">
            {           }
            <ManageSection
                settingsKey="manageAreas"
                title={resolveText('areas.manage', 'Manage Areas')}
                count={sortedAreas.length}
            >
                {sortedAreas.length === 0 && (
                    <div className="text-sm text-muted-foreground py-2">
                        {resolveText('projects.noArea', 'No areas')}
                    </div>
                )}
                {sortedAreas.length > 0 && (
                    <>
                        <div className="flex items-center gap-1 mb-2">
                            <button
                                type="button"
                                onClick={handleSortAreasByName}
                                className="text-xs px-2 py-1 rounded border border-border bg-muted/50 hover:bg-muted"
                            >
                                {translate('projects.sortByName')}
                            </button>
                            <button
                                type="button"
                                onClick={handleSortAreasByColor}
                                className="text-xs px-2 py-1 rounded border border-border bg-muted/50 hover:bg-muted"
                            >
                                {translate('projects.sortByColor')}
                            </button>
                        </div>
                        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                            <SortableContext items={sortedAreas.map((a) => a.id)} strategy={verticalListSortingStrategy}>
                                {sortedAreas.map((area) => (
                                    <SortableAreaRow
                                        key={area.id}
                                        area={area}
                                        onDelete={(id) => void confirmDelete('areas.deleteConfirm', 'Delete this area? Projects and tasks in this area will be kept and moved to unassigned.', () => void deleteArea(id))}
                                        onUpdateName={handleUpdateAreaName}
                                        onUpdateColor={(id, color) => void updateArea(id, { color })}
                                        translate={translate}
                                    />
                                ))}
                            </SortableContext>
                        </DndContext>
                    </>
                )}
                <div className="border-t border-border/50 pt-3 space-y-2">
                    <label htmlFor="manage-new-area-name" className="text-xs text-muted-foreground font-medium uppercase tracking-wider">
                        {resolveText('areas.new', 'New Area')}
                    </label>
                    <div className="flex items-center gap-2">
                        <AreaColorPicker
                            value={newAreaColor}
                            onChange={setNewAreaColor}
                            title={translate('projects.color')}
                            noneLabel={translate('projects.colorNone')}
                            customLabel={translate('projects.colorCustom')}
                            applyLabel={translate('common.ok')}
                            cancelLabel={translate('common.cancel')}
                        />
                        <input
                            id="manage-new-area-name"
                            type="text"
                            value={newAreaName}
                            onChange={(e) => setNewAreaName(e.target.value)}
                            onKeyDown={(e) => {
                                if (isImeComposing(e)) return;
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleCreateArea();
                                }
                            }}
                            placeholder={resolveText('areas.namePlaceholder', 'Area name')}
                            className="flex-1 bg-muted/50 border border-border rounded px-2 py-1 text-sm"
                        />
                        <button
                            type="button"
                            onClick={() => void handleCreateArea()}
                            disabled={isCreatingArea || !newAreaName.trim() || newAreaNameTaken}
                            className="px-3 py-1.5 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                        >
                            {isCreatingArea ? resolveText('common.loading', 'Loading...') : resolveText('areas.create', 'Create')}
                        </button>
                    </div>
                    {newAreaNameTaken && (
                        <p className="text-xs text-destructive">
                            {resolveText('areas.nameExists', 'An area with this name already exists.')}
                        </p>
                    )}
                </div>
            </ManageSection>

            {            }
            <ManageSection
                settingsKey="managePeople"
                title={resolveText('people.title', 'People')}
                count={sortedPeople.length}
            >
                {sortedPeople.length === 0 && (
                    <div className="text-sm text-muted-foreground py-2">
                        {resolveText('people.empty', 'No people yet')}
                    </div>
                )}
                {sortedPeople.map((person) => (
                    <PersonRow
                        key={person.id}
                        person={person}
                        taskCount={personTaskCountByName.get(getPersonNameKey(person.name)) ?? 0}
                        onRename={(id, name) => void renamePerson(id, name, { updateTasks: true })}
                        onUpdate={(id, updates) => void updatePerson(id, updates)}
                        onOpen={openPerson}
                        onDelete={(id) => void confirmDelete('settings.deleteNamed', 'Delete "{{name}}"?', () => void deletePerson(id), { name: person.name })}
                        resolveText={resolveText}
                        translate={translate}
                    />
                ))}
                <div className="border-t border-border/50 pt-3 space-y-2">
                    <label htmlFor="manage-new-person-name" className="text-xs text-muted-foreground font-medium uppercase tracking-wider">
                        {resolveText('people.new', 'New Person')}
                    </label>
                    <div className="flex items-center gap-2">
                        <input
                            id="manage-new-person-name"
                            type="text"
                            value={newPersonName}
                            onChange={(e) => setNewPersonName(e.target.value)}
                            onKeyDown={(e) => {
                                if (isImeComposing(e)) return;
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleCreatePerson();
                                }
                            }}
                            placeholder={resolveText('people.namePlaceholder', 'Person name')}
                            className="flex-1 bg-muted/50 border border-border rounded px-2 py-1 text-sm"
                        />
                        <button
                            type="button"
                            onClick={() => void handleCreatePerson()}
                            disabled={isCreatingPerson || !newPersonName.trim()}
                            className="px-3 py-1.5 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                        >
                            {isCreatingPerson ? resolveText('common.loading', 'Loading...') : resolveText('people.create', 'Create')}
                        </button>
                    </div>
                </div>
            </ManageSection>

            {                      }
            <ManageSection
                settingsKey="manageSomedaySections"
                title={resolveText('viewSections.somedaySections', 'Someday sections')}
                count={somedaySections.length}
            >
                {somedaySections.length === 0 && (
                    <div className="text-sm text-muted-foreground py-2">
                        {resolveText('viewSections.manageHint', 'Organize ideas without changing their projects or project sections.')}
                    </div>
                )}
                {somedaySections.length > 0 && (
                    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleViewSectionDragEnd}>
                        <SortableContext items={somedaySections.map((section) => section.id)} strategy={verticalListSortingStrategy}>
                            {somedaySections.map((section) => (
                                <SortableViewSectionRow
                                    key={section.id}
                                    section={section}
                                    onDelete={(id) => {
                                        const section = somedaySections.find((candidate) => candidate.id === id);
                                        if (!section) return;
                                        void confirmDelete(
                                            'settings.deleteNamed',
                                            'Delete "{{name}}"?',
                                            () => persistSomedaySections((stored) => removeSomedaySection(stored, id)),
                                            { name: section.title },
                                        );
                                    }}
                                    onUpdateTitle={(id, title) => persistSomedaySections((stored) => renameSomedaySection(stored, id, title))}
                                    translate={translate}
                                />
                            ))}
                        </SortableContext>
                    </DndContext>
                )}
            </ManageSection>

            {              }
            <ManageSection
                settingsKey="manageContexts"
                title={resolveText('contexts.title', 'Contexts')}
                count={contextRows.length}
            >
                {contextRows.length === 0 && (
                    <div className="text-sm text-muted-foreground py-2">
                        {translate('contexts.empty')}
                    </div>
                )}
                {contextRows.map((ctx) => (
                    <TokenRow
                        key={ctx}
                        value={ctx}
                        state={tokenEditor?.kind === 'context' && tokenEditor.from === ctx ? tokenEditor : undefined}
                        onEdit={() => editToken('context', ctx)}
                        onDraft={(draft) => setTokenEditor((current) => current && !current.saving && !current.failed ? { ...current, draft } : current)}
                        onSave={() => void changeToken('context', ctx, 'rename')}
                        onDelete={() => void changeToken('context', ctx, 'delete')}
                        disabled={tokenEditor !== null && (tokenEditor.kind !== 'context' || tokenEditor.from !== ctx)}
                        onCancel={cancelTokenEdit}
                        translate={translate}
                    />
                ))}
                <NewTokenRow kind="context" onCreate={addContext} translate={translate} disabled={tokenEditor !== null} />
            </ManageSection>

            {          }
            <ManageSection
                settingsKey="manageTags"
                title={resolveText('tags.title', 'Tags')}
                count={tagRows.length}
            >
                {tagRows.length === 0 && (
                    <div className="text-sm text-muted-foreground py-2">
                        {resolveText('projects.noTags', 'No tags')}
                    </div>
                )}
                {tagRows.map((tag) => (
                    <TokenRow
                        key={tag}
                        value={tag}
                        state={tokenEditor?.kind === 'tag' && tokenEditor.from === tag ? tokenEditor : undefined}
                        onEdit={() => editToken('tag', tag)}
                        onDraft={(draft) => setTokenEditor((current) => current && !current.saving && !current.failed ? { ...current, draft } : current)}
                        onSave={() => void changeToken('tag', tag, 'rename')}
                        onDelete={() => void changeToken('tag', tag, 'delete')}
                        disabled={tokenEditor !== null && (tokenEditor.kind !== 'tag' || tokenEditor.from !== tag)}
                        onCancel={cancelTokenEdit}
                        translate={translate}
                    />
                ))}
                <NewTokenRow kind="tag" onCreate={addTag} translate={translate} disabled={tokenEditor !== null} />
            </ManageSection>
        </div>
    );
}
