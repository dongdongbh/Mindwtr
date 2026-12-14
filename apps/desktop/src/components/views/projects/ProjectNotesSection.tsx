import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Folder, FolderOpen, Link2, Maximize2, Paperclip } from 'lucide-react';
import {
    applyMarkdownKeyboardShortcut,
    applyMarkdownToolbarAction,
    continueMarkdownOnEnter,
    isMarkdownEditorAssistEnabled,
    isNeverUploadedAttachmentRefusedHere,
    resolveAutoTextDirection,
    useTaskStore,
    type Attachment,
    type MarkdownSelection,
    type MarkdownToolbarActionId,
    type MarkdownToolbarResult,
    type Project,
} from '@mindwtr/core';

import { ExpandedMarkdownEditor } from '../../ExpandedMarkdownEditor';
import { MarkdownFormatToolbar } from '../../MarkdownFormatToolbar';
import { RichMarkdown } from '../../RichMarkdown';
import { MarkdownReferenceAutocompleteMenu, useMarkdownReferenceAutocomplete } from '../../MarkdownReferenceAutocomplete';
import { AttachmentProgressIndicator } from '../../AttachmentProgressIndicator';
import { isFolderLinkAttachment, useBareFileReferenceCheck } from '../../../lib/attachment-reference';
import { getAttachmentDisplayTitle } from '../../../lib/attachment-utils';
import { isImeComposing } from '../../../lib/ime';
import { pasteRichNote, type PastedImageImporter } from '../../../lib/rich-paste';

type ProjectNotesSectionProps = {
    project: Project;
    showNotesPreview: boolean;
    onTogglePreview: () => void;
    onAddFile: () => void;
    onAddLink: () => void;

    onLinkFolder?: () => void;
    attachmentsBusy?: boolean;
    visibleAttachments: Attachment[];
    attachmentError: string | null;
    onOpenAttachment: (attachment: Attachment) => void;
    onRemoveAttachment: (attachmentId: string) => void;
    onUpdateNotes: (notes: string) => void;
    onImportPastedImage?: PastedImageImporter;
    t: (key: string) => string;
    language: string;
    readOnly?: boolean;
    readOnlyHint?: string;
    showHeading?: boolean;
};

export function ProjectNotesSection({
    project,
    showNotesPreview,
    onTogglePreview,
    onAddFile,
    onAddLink,
    onLinkFolder,
    attachmentsBusy = false,
    visibleAttachments,
    attachmentError,
    onOpenAttachment,
    onRemoveAttachment,
    onUpdateNotes,
    onImportPastedImage,
    t,
    language,
    readOnly = false,
    readOnlyHint,
    showHeading = true,
}: ProjectNotesSectionProps) {
    const projectRef = useRef(project);
    projectRef.current = project;
    const readOnlyRef = useRef(readOnly);
    readOnlyRef.current = readOnly;
    const isProjectReadOnly = () => {
        const current = projectRef.current;
        if (readOnlyRef.current || current.status === 'archived') return true;
        return useTaskStore.getState()._allProjects?.find((item) => item.id === current.id)?.status === 'archived';
    };
    const markdownEditorAssist = useTaskStore((state) => isMarkdownEditorAssistEnabled(state.settings));
    const isBareFileReference = useBareFileReferenceCheck();
    const [draftNotes, setDraftNotes] = useState(project.supportNotes || '');
    const [notesExpanded, setNotesExpanded] = useState(false);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const draftNotesRef = useRef(project.supportNotes || '');
    const notesSelectionRef = useRef<MarkdownSelection>({
        start: draftNotes.length,
        end: draftNotes.length,
    });
    const notesUndoRef = useRef<Array<{ value: string; selection: MarkdownSelection }>>([]);
    const [notesUndoDepth, setNotesUndoDepth] = useState(0);
    const resolvedDirection = resolveAutoTextDirection([project.title, draftNotes].filter(Boolean).join(' '), language);
    const isRtl = resolvedDirection === 'rtl';

    useEffect(() => {
        draftNotesRef.current = project.supportNotes || '';
        setDraftNotes(project.supportNotes || '');
        setNotesExpanded(false);
        notesSelectionRef.current = {
            start: (project.supportNotes || '').length,
            end: (project.supportNotes || '').length,
        };
        notesUndoRef.current = [];
        setNotesUndoDepth(0);
        if (textareaRef.current) {
            textareaRef.current.scrollTop = 0;
        }
    }, [project.id, project.supportNotes, readOnly]);

    const pushNotesUndoEntry = (value: string, selection: MarkdownSelection) => {
        const previousEntry = notesUndoRef.current[notesUndoRef.current.length - 1];
        if (
            previousEntry
            && previousEntry.value === value
            && previousEntry.selection.start === selection.start
            && previousEntry.selection.end === selection.end
        ) {
            return;
        }
        const nextUndoEntries = [...notesUndoRef.current, { value, selection }];
        notesUndoRef.current = nextUndoEntries.length > 100
            ? nextUndoEntries.slice(nextUndoEntries.length - 100)
            : nextUndoEntries;
        setNotesUndoDepth(notesUndoRef.current.length);
    };

    const applyNotesValue = (
        value: string,
        options?: {
            nextSelection?: MarkdownSelection;
            recordUndo?: boolean;
            baseSelection?: MarkdownSelection;
        },
    ) => {
        if (isProjectReadOnly()) return;
        if ((options?.recordUndo ?? true) && value !== draftNotesRef.current) {
            pushNotesUndoEntry(draftNotesRef.current, options?.baseSelection ?? notesSelectionRef.current);
        }
        draftNotesRef.current = value;
        setDraftNotes(value);
        if (options?.nextSelection) {
            notesSelectionRef.current = options.nextSelection;
        }
    };

    const handleNotesChange = (value: string) => {
        applyNotesValue(value);
    };

    const handleNotesUndo = () => {
        if (isProjectReadOnly()) return undefined;
        const previousEntry = notesUndoRef.current[notesUndoRef.current.length - 1];
        if (!previousEntry) return undefined;
        notesUndoRef.current = notesUndoRef.current.slice(0, -1);
        setNotesUndoDepth(notesUndoRef.current.length);
        applyNotesValue(previousEntry.value, {
            nextSelection: previousEntry.selection,
            recordUndo: false,
        });
        return previousEntry.selection;
    };

    const handleNotesApplyAction = (actionId: MarkdownToolbarActionId, selection: MarkdownSelection): MarkdownToolbarResult => {
        if (isProjectReadOnly()) {
            return { value: draftNotesRef.current, selection };
        }
        const next = applyMarkdownToolbarAction(draftNotesRef.current, selection, actionId);
        applyNotesValue(next.value, {
            baseSelection: selection,
            nextSelection: next.selection,
        });
        return next;
    };
    const notesAutocomplete = useMarkdownReferenceAutocomplete({
        value: draftNotes,
        selection: notesSelectionRef.current,
        textareaRef,
        onApplyResult: (next) => {
            applyNotesValue(next.value, {
                baseSelection: notesSelectionRef.current,
                nextSelection: next.selection,
            });
            notesSelectionRef.current = next.selection;
        },
    });

    const handleNotesKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (isImeComposing(event)) return;
        if (notesAutocomplete.handleKeyDown(event)) {
            return;
        }
        if ((event.metaKey || event.ctrlKey) && !event.altKey) {
            if (event.key.toLowerCase() !== 'z') return;
            if (notesUndoRef.current.length === 0) return;
            event.preventDefault();
            handleNotesUndo();
            return;
        }

        const isTab = event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey;
        if (!isTab && (event.key !== 'Enter' || event.shiftKey || event.altKey)) return;
        const textarea = event.currentTarget;
        const currentValue = textarea.value;
        const selection = {
            start: textarea.selectionStart ?? currentValue.length,
            end: textarea.selectionEnd ?? currentValue.length,
        };


        const next = isTab
            ? applyMarkdownKeyboardShortcut(currentValue, selection, { key: 'Tab', shiftKey: event.shiftKey })
            : continueMarkdownOnEnter(currentValue, selection, { assist: markdownEditorAssist });
        if (!next) return;

        event.preventDefault();
        applyNotesValue(next.value, {
            baseSelection: selection,
            nextSelection: next.selection,
        });
        notesSelectionRef.current = next.selection;
        requestAnimationFrame(() => {
            textarea.focus();
            textarea.setSelectionRange(next.selection.start, next.selection.end);
        });
    };

    return (
        <section className="border-b border-border/50 py-4">
            {showHeading && (
                <div className="text-sm font-medium">
                    {t('project.notes')}
                </div>
            )}
            <div className={showHeading ? 'space-y-3 pt-4' : 'space-y-3'}>
                {readOnly ? (
                    <p className="text-xs text-muted-foreground" role="note">
                        {readOnlyHint}
                    </p>
                ) : null}
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={onTogglePreview}
                            className="h-7 text-xs px-2.5 rounded-md border border-border bg-background hover:bg-muted/40 transition-colors text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
                            disabled={readOnly}
                            title={readOnly ? readOnlyHint : undefined}
                        >
                            {(showNotesPreview || readOnly) ? t('markdown.edit') : t('markdown.preview')}
                        </button>
                        <button
                            type="button"
                            onClick={() => setNotesExpanded(true)}
                            className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
                            aria-label={t('markdown.expand')}
                            disabled={readOnly}
                            title={readOnly ? readOnlyHint : undefined}
                        >
                            <Maximize2 className="h-4 w-4" />
                        </button>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={onAddFile}
                            className="h-7 text-xs px-2.5 rounded-md border border-border bg-background hover:bg-muted/40 transition-colors flex items-center gap-1 disabled:opacity-60 disabled:cursor-not-allowed"
                            disabled={attachmentsBusy || readOnly}
                            aria-busy={attachmentsBusy}
                            title={readOnly ? readOnlyHint : undefined}
                        >
                            <Paperclip className="w-3 h-3" />
                            {t('attachments.addFile')}
                        </button>
                        <button
                            type="button"
                            onClick={onAddLink}
                            className="h-7 text-xs px-2.5 rounded-md border border-border bg-background hover:bg-muted/40 transition-colors flex items-center gap-1 disabled:opacity-60 disabled:cursor-not-allowed"
                            disabled={attachmentsBusy || readOnly}
                            aria-busy={attachmentsBusy}
                            title={readOnly ? readOnlyHint : undefined}
                        >
                            <Link2 className="w-3 h-3" />
                            {t('attachments.addLink')}
                        </button>
                        {onLinkFolder && (
                            <button
                                type="button"
                                onClick={onLinkFolder}
                                className="h-7 text-xs px-2.5 rounded-md border border-border bg-background hover:bg-muted/40 transition-colors flex items-center gap-1 disabled:opacity-60 disabled:cursor-not-allowed"
                                disabled={attachmentsBusy || readOnly}
                                aria-busy={attachmentsBusy}
                                title={readOnly ? readOnlyHint : undefined}
                            >
                                <FolderOpen className="w-3 h-3" />
                                {t('attachments.linkFolder')}
                            </button>
                        )}
                    </div>
                </div>

                {(showNotesPreview || readOnly) ? (
                    <div className={`text-xs border border-border rounded-md px-2.5 py-2.5 ${isRtl ? 'text-right' : ''}`} dir={resolvedDirection}>
                        <RichMarkdown markdown={draftNotes} attachments={visibleAttachments} />
                    </div>
                ) : (
                    <div className="relative flex flex-col gap-2">
                        <MarkdownFormatToolbar
                            textareaRef={textareaRef}
                            t={t}
                            canUndo={notesUndoDepth > 0}
                            onUndo={handleNotesUndo}
                            onApplyAction={handleNotesApplyAction}
                        />
                        <textarea
                            ref={textareaRef}
                            className={`w-full min-h-[120px] p-3 text-sm bg-background border border-border rounded-md resize-y focus:outline-none focus:bg-accent/5 ${isRtl ? 'text-right' : ''}`}
                            placeholder={t('projects.notesPlaceholder')}
                            value={draftNotes}
                            dir={resolvedDirection}
                            onChange={(event) => {
                                applyNotesValue(event.target.value);
                                notesSelectionRef.current = {
                                    start: event.currentTarget.selectionStart ?? event.currentTarget.value.length,
                                    end: event.currentTarget.selectionEnd ?? event.currentTarget.value.length,
                                };
                            }}
                            onSelect={(event) => {
                                notesSelectionRef.current = {
                                    start: event.currentTarget.selectionStart ?? event.currentTarget.value.length,
                                    end: event.currentTarget.selectionEnd ?? event.currentTarget.value.length,
                                };
                            }}
                            onKeyDown={handleNotesKeyDown}
                            onPaste={(event) => pasteRichNote(event, onImportPastedImage)}
                            onBlur={(event) => {
                                if (!isProjectReadOnly()) onUpdateNotes(event.target.value);
                                event.currentTarget.scrollTop = 0;
                            }}
                        />
                        <MarkdownReferenceAutocompleteMenu
                            isOpen={notesAutocomplete.isOpen}
                            suggestions={notesAutocomplete.suggestions}
                            selectedIndex={notesAutocomplete.selectedIndex}
                            setSelectedIndex={notesAutocomplete.setSelectedIndex}
                            applySuggestion={notesAutocomplete.applySuggestion}
                            menuRef={notesAutocomplete.menuRef}
                            position={notesAutocomplete.position}
                            t={t}
                        />
                    </div>
                )}

                <div className="pt-2 border-t border-border/50 space-y-1.5">
                    <div className="text-xs text-muted-foreground font-medium">{t('attachments.title')}</div>
                    {attachmentError && (
                        <div className="text-xs text-destructive">{attachmentError}</div>
                    )}
                    {visibleAttachments.length === 0 ? (
                        <div className="text-xs text-muted-foreground">{t('common.none')}</div>
                    ) : (
                        <div className="space-y-1.5">
                            {visibleAttachments.map((attachment) => {
                                const displayTitle = getAttachmentDisplayTitle(attachment);
                                const isPointer = attachment.kind === 'link' || isBareFileReference(attachment);
                                const fullTitle = isPointer ? attachment.uri : attachment.title;
                                return (
                                    <div key={attachment.id} className="flex items-center justify-between gap-2 text-xs rounded-md border border-border/60 px-2 py-1.5 transition-colors hover:bg-muted/40">
                                        <div className="min-w-0 flex-1">
                                            <div className="flex min-w-0 items-center gap-1.5">
                                                {isFolderLinkAttachment(attachment)
                                                    ? <Folder className="w-3 h-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                                                    : isPointer
                                                    ? <Link2 className="w-3 h-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                                                    : <Paperclip className="w-3 h-3 shrink-0 text-muted-foreground" aria-hidden="true" />}
                                                <button
                                                    type="button"
                                                    onClick={() => onOpenAttachment(attachment)}
                                                    className="truncate text-primary hover:underline"
                                                    title={fullTitle || displayTitle}
                                                >
                                                    {displayTitle}
                                                </button>
                                            </div>
                                            {isNeverUploadedAttachmentRefusedHere(attachment) ? (
                                                <div className="text-[11px] text-muted-foreground">{t('attachments.serverRefused')}</div>
                                            ) : null}
                                            <AttachmentProgressIndicator attachmentId={attachment.id} className="mt-1" />
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => onRemoveAttachment(attachment.id)}
                                            className="text-muted-foreground hover:text-foreground text-[11px] disabled:cursor-not-allowed disabled:opacity-60"
                                            disabled={readOnly}
                                            title={readOnly ? readOnlyHint : undefined}
                                        >
                                            {t('attachments.remove')}
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
                <ExpandedMarkdownEditor
                    isOpen={!readOnly && notesExpanded}
                    onClose={() => setNotesExpanded(false)}
                    value={draftNotes}
                    onChange={handleNotesChange}
                    onCommit={() => {
                        if (!isProjectReadOnly()) onUpdateNotes(draftNotesRef.current);
                    }}
                    title={t('project.notes')}
                    headerTitle={project.title || t('project.notes')}
                    placeholder={t('projects.notesPlaceholder')}
                    t={t}
                    initialMode="edit"
                    direction={resolvedDirection}
                    selection={notesSelectionRef.current}
                    canUndo={notesUndoDepth > 0}
                    onUndo={handleNotesUndo}
                    onApplyAction={handleNotesApplyAction}
                    onSelectionChange={(selection) => {
                        notesSelectionRef.current = selection;
                    }}
                    onEditorKeyDown={handleNotesKeyDown}
                    onEditorPaste={(event) => pasteRichNote(event, onImportPastedImage)}
                    attachments={visibleAttachments}
                />
            </div>
        </section>
    );
}
