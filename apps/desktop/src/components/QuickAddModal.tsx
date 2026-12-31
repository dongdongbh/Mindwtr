import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, ClipboardEvent, SyntheticEvent } from 'react';
import {
    executeCaptureTransaction,
    CaptureSessionCoordinator,
    prepareCaptureTask,
    isSomedayProjectDefault,
    canStarNewCapture,
    shallow,
    useTaskStore,
    buildTaskUpdatesFromSpeechResult,
    flushPendingSave,
    getBareHttpUrl,
    getProjectSectionsForView,
    runStoreCommand,
    saveTaskDraftOntoLatest,
    isSandboxMode,
    getQuickAddProjectInitialProps,
    buildQuickAddParseOptions,
    buildQuickAddPreviewEntries,
    getRetainedTaskContexts,
    getSavedTaxonomyTokens,
    keepQuickAddDateText,
    parseQuickAdd,
    normalizeFocusTaskLimit,
    getDefaultTaskAreaMode,
    resolveDefaultNewTaskAreaId,
    resolveCaptureDestination,
    isCaptureDestinationAvailable,
    type CaptureDestination,
    AREA_FILTER_ALL,
    AREA_FILTER_NONE,
    areaFilterSelectionToValue,
    resolveAreaFilterSelection,
    safeFormatDate,
    generateUUID,
    planQuickAddOneTask,
    splitQuickAddBulkLines,
    DEFAULT_PROJECT_COLOR,
    formatFocusTaskLimitText,
    tFallback,
    type Area,
    type Attachment,
    type CaptureSessionId,
    type DerivedState,
    type Project,
    type QuickAddResult,
    type Task,
    updateTaskFromLatest,
} from '@mindwtr/core';
import { ChevronDown } from 'lucide-react';
import { mkdir, remove, writeFile } from '@tauri-apps/plugin-fs';
import { join } from '@tauri-apps/api/path';
import { getManagedPath } from '../lib/managed-paths';
import { isImeComposing } from '../lib/ime';
import { useLanguage } from '../contexts/language-context';
import { cn } from '../lib/utils';
import { isMacRuntime, isTauriRuntime } from '../lib/runtime';
import { reportError } from '../lib/report-error';
import { logWarn } from '../lib/app-log';
import { getClipboardImageFiles, getImageExtension, isEmptyPasteEvent, readAsyncClipboardImageFiles } from '../lib/clipboard-images';
import { createWebAttachmentDraft, getWebAttachmentUploadTarget, webAttachmentUploadMessage } from '../lib/web-attachment-upload';
import { createDesktopRecoverySnapshot } from '../lib/data-transfer';
import { MAX_AUDIO_RECORDING_SECONDS } from '../lib/audio-capture-buffer';
import { AudioCaptureError, startAudioCapture, type AudioCaptureSession } from '../lib/audio-capture';
import { processAudioCapture, resolveSpeechCapture, type SpeechToTextResult } from '../lib/speech-to-text';
import { openCreatedTaskForEditing } from '../lib/created-task-follow';
import { Dialog, DialogBody } from './ui/Dialog';
import { useUiStore } from '../store/ui-store';
import {
    QUICK_ADD_NATIVE_TARGET_MAIN,
    QUICK_ADD_NATIVE_TARGET_WINDOW,
    shouldHandleQuickAddNativeEvent,
} from '../lib/quick-add-native-event';
import { QUICK_ADD_MAIN_WINDOW_LABEL, QUICK_ADD_SAVED_EVENT, type QuickAddSavedEvent } from '../lib/quick-add-saved-event';
import { enrichDesktopCapturedLinkTitle, getLinkTitleCapture, type LinkTitleCapture } from '../lib/link-title';
import { consumeQuickAddPending, hideQuickAddWindow } from '../lib/quick-add-window';
import { useQuickAddWindowFit } from '../lib/quick-add-window-fit';
import { AddFieldShortcuts } from './Task/AddFieldShortcuts';
import { TaskInput } from './Task/TaskInput';
import { DestinationSelector } from './ui/DestinationSelector';
import { QuickAddSyntaxHint } from './ui/QuickAddSyntaxHint';
import { QuickAddPreview } from './QuickAddPreview';
import { useKeptDateText } from '../hooks/useKeptDateText';
import { FocusStarIcon } from './FocusStarIcon';
import { isAppLocked, logLockGuard } from '../lib/app-lock';


const QUICK_ADD_IMAGE_CAPTURE_DIR = 'quick-add-images';

type PastedImageAttachment = {
    attachment: Attachment;
    path: string;
};

type QuickAddModalProps = {
    standaloneWindow?: boolean;
};

let recordingDeviceQueue: Promise<void> = Promise.resolve();

const queueRecordingDeviceOperation = <T,>(operation: () => Promise<T>): Promise<T> => {
    const result = recordingDeviceQueue.catch(() => undefined).then(operation);
    recordingDeviceQueue = result.then(() => undefined, () => undefined);
    return result;
};

type QuickAddOpenDetail = {
    initialProps?: Partial<Task>;
    statusIsProjectDefault?: boolean;
    initialValue?: string;
    captureMode?: 'text' | 'audio';
};

type ParsedQuickAddTask = {
    input: string;
    parsed: QuickAddResult;
};

const withOneTaskNote = (parsed: QuickAddResult, note: string): QuickAddResult =>
    note ? { ...parsed, props: { ...parsed.props, description: note } } : parsed;

function mergeQuickAddAttachments(...groups: Array<Attachment[] | undefined>): Attachment[] | undefined {
    const attachments = groups.flatMap((group) => group ?? []);
    return attachments.length > 0 ? attachments : undefined;
}

async function readClipboardFileBytes(file: File): Promise<Uint8Array> {
    if (typeof file.arrayBuffer === 'function') {
        return new Uint8Array(await file.arrayBuffer());
    }
    return new Uint8Array(await new Response(file).arrayBuffer());
}

async function readTextFile(file: File): Promise<string> {
    if (typeof file.text === 'function') {
        return file.text();
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error ?? new Error('File read failed'));
        reader.readAsText(file);
    });
}


const EMPTY_QUICK_ADD_DERIVED: Pick<DerivedState, 'allContexts' | 'allTags' | 'focusedCount'> = Object.freeze({
    allContexts: [],
    allTags: [],
    focusedCount: 0,
});

export function QuickAddModal({ standaloneWindow = false }: QuickAddModalProps) {
    const titleId = useId();
    const shortcutsId = useId();
    const titleInputRef = useRef<HTMLInputElement>(null);
    const getDerivedState = useTaskStore((state) => state.getDerivedState);
    const { addTask, addTasks, addProject, projects, areas, sections, settings, setHighlightTask } = useTaskStore(
        (state) => ({
            addTask: state.addTask,
            addTasks: state.addTasks,
            addProject: state.addProject,
            projects: state.projects,
            areas: state.areas,
            sections: state.sections,
            settings: state.settings,
            setHighlightTask: state.setHighlightTask,
        }),
        shallow
    );
    const showToast = useUiStore((state) => state.showToast);
    const [isOpen, setIsOpen] = useState(false);
    const retainedTasks = useTaskStore((state) => isOpen ? state._allTasks : null);
    const derivedState = isOpen ? getDerivedState() : EMPTY_QUICK_ADD_DERIVED;
    const { allContexts, allTags } = derivedState;
    const suggestionTokens = useMemo(
        () => Array.from(new Set([...allContexts, ...allTags])).sort(),
        [allContexts, allTags]
    );
    const contextHistory = useMemo(
        () => retainedTasks ? Array.from(new Set([...getRetainedTaskContexts(retainedTasks), ...getSavedTaxonomyTokens(settings, 'context')])) : [],
        [retainedTasks, settings],
    );
    const { t } = useLanguage();
    const [value, setValue] = useState('');
    const [selectedAreaId, setSelectedAreaId] = useState('');
    const [destinationOverride, setDestinationOverride] = useState<CaptureDestination>();
    const [initialProps, setInitialProps] = useState<Partial<Task> | null>(null);
    const [statusIsProjectDefault, setStatusIsProjectDefault] = useState(false);
    const [focusNewTask, setFocusNewTask] = useState(false);
    const [forcedCaptureMode, setForcedCaptureMode] = useState<'text' | 'audio' | null>(null);
    const [captureMode, setCaptureMode] = useState<'text' | 'audio'>(
        settings?.gtd?.defaultCaptureMethod === 'audio' ? 'audio' : 'text'
    );
    const [isRecording, setIsRecording] = useState(false);
    const [recordingBusy, setRecordingBusy] = useState(false);
    const [recordingError, setRecordingError] = useState<string | null>(null);
    const [audioRecoveryPending, setAudioRecoveryPending] = useState(false);
    const [pastedImageAttachments, setPastedImageAttachments] = useState<PastedImageAttachment[]>([]);

    const [canPasteImages, setCanPasteImages] = useState(isTauriRuntime);
    const [pastedImageError, setPastedImageError] = useState<string | null>(null);
    const webDraftRef = useRef(createWebAttachmentDraft());
    const admittedTaskRef = useRef<{ id: string; baseline: Task; attachments: Attachment[] } | null>(null);
    const latestValueRef = useRef(value);
    latestValueRef.current = value;
    const [pastingImageCount, setPastingImageCount] = useState(0);
    const [bulkQuickAddLines, setBulkQuickAddLines] = useState<string[] | null>(null);
    const [bulkQuickAddText, setBulkQuickAddText] = useState('');
    const [bulkQuickAddError, setBulkQuickAddError] = useState<string | null>(null);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const lastActiveElementRef = useRef<HTMLElement | null>(null);
    const modalRef = useRef<HTMLDivElement | null>(null);
    const headerRef = useRef<HTMLDivElement | null>(null);
    const bodyRef = useRef<HTMLDivElement | null>(null);
    const bodyContentRef = useRef<HTMLDivElement | null>(null);
    const footerRef = useRef<HTMLDivElement | null>(null);
    const { scheduleFit } = useQuickAddWindowFit({
        enabled: standaloneWindow && isOpen && isTauriRuntime(),
        panelRef: modalRef,
        headerRef,
        bodyRef,
        bodyContentRef,
        footerRef,
        rebindKey: captureMode,
    });
    const handleSyntaxHelpToggle = useCallback((event: SyntheticEvent<HTMLDetailsElement>) => {
        scheduleFit();
        if (isTauriRuntime() || !event.currentTarget.open) return;
        void getWebAttachmentUploadTarget().then(() => setCanPasteImages(true), () => setCanPasteImages(false));
    }, [scheduleFit]);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const captureSessionRef = useRef<AudioCaptureSession | null>(null);
    const submissionCoordinatorRef = useRef(new CaptureSessionCoordinator());
    const activeSubmissionSessionRef = useRef<CaptureSessionId | null>(null);
    const recordingStartOwnerRef = useRef<{ id: number; session: CaptureSessionId } | null>(null);
    const recordingStartSequenceRef = useRef(0);
    const isOpenRef = useRef(false);
    const openRequestInFlightRef = useRef(false);
    const standaloneDataRefreshRef = useRef<Promise<void> | null>(null);
    const pastedImageAttachmentsRef = useRef<PastedImageAttachment[]>([]);

    useEffect(() => () => {
        recordingStartOwnerRef.current = null;
        const audioSession = captureSessionRef.current;
        captureSessionRef.current = null;
        if (audioSession) {
            void queueRecordingDeviceOperation(() => audioSession.cancel())
                .catch((error) => reportError('Failed to cancel audio recording during teardown', error));
        }
        const session = activeSubmissionSessionRef.current;
        if (session !== null) submissionCoordinatorRef.current.invalidateSession(session);
        activeSubmissionSessionRef.current = null;
    }, []);
    const sortedAreas = useMemo(() => [...areas].filter((area) => !area.deletedAt).sort((a, b) => a.order - b.order), [areas]);
    const defaultAreaMode = getDefaultTaskAreaMode(settings);
    const resolvedAreaFilter = useMemo(
        () => resolveAreaFilterSelection(settings?.filters, sortedAreas),
        [settings?.filters, sortedAreas],
    );
    const activeAreaFilterValue = areaFilterSelectionToValue(resolvedAreaFilter);
    const activeAreaId = activeAreaFilterValue !== AREA_FILTER_ALL && activeAreaFilterValue !== AREA_FILTER_NONE
        ? activeAreaFilterValue
        : undefined;
    const defaultAreaId = defaultAreaMode === 'active'
        ? activeAreaId ?? ''
        : resolveDefaultNewTaskAreaId(settings, sortedAreas) ?? '';

    const quickAddParseOptions = useMemo(
        () => buildQuickAddParseOptions(settings, isOpen ? useTaskStore.getState() : {}),
        [isOpen, retainedTasks, settings],
    );
    const detectedInput = useMemo(
        () => parseQuickAdd(value, projects, new Date(), areas, quickAddParseOptions),
        [value, projects, areas, quickAddParseOptions],
    );
    const { keptDateText, keepDateText } = useKeptDateText(detectedInput.detectedDate?.matchedText);
    const parsedInput = useMemo(() => keepQuickAddDateText(detectedInput, keptDateText), [detectedInput, keptDateText]);

    const previewEntries = useMemo(
        () => buildQuickAddPreviewEntries(parsedInput, { t, projects, areas, rawInput: value })
            .filter((entry) => entry.kind !== 'project' && entry.kind !== 'area'),
        [areas, parsedInput, projects, t, value],
    );
    const resolvedDestination = resolveCaptureDestination({ parsed: parsedInput, projects, areas, sections,
        initialProps: initialProps ?? undefined, selectedAreaId, destination: destinationOverride });
    const effectiveDestination = resolvedDestination.destination;
    const destinationProject = effectiveDestination.kind === 'project'
        ? projects.find((project) => project.id === effectiveDestination.id) : undefined;
    const destinationSections = getProjectSectionsForView(destinationProject, sections);
    const isPastingImage = pastingImageCount > 0;
    const pastedAttachments = useMemo(
        () => pastedImageAttachments.map((item) => item.attachment),
        [pastedImageAttachments],
    );
    const focusTaskLimit = normalizeFocusTaskLimit(settings?.gtd?.focusTaskLimit);
    const canFocusNewTask = focusNewTask || canStarNewCapture({ focusedCount: derivedState.focusedCount, focusTaskLimit });
    const focusDisabled = !focusNewTask && !canFocusNewTask;
    const addFocusLabel = tFallback(t, 'agenda.addToFocus', "Add to today's focus");
    const removeFocusLabel = tFallback(t, 'agenda.removeFromFocus', 'Remove from focus');
    const focusLimitLabel = formatFocusTaskLimitText(
        tFallback(t, 'agenda.maxFocusItems', 'Max {{count}} focus item(s)'),
        focusTaskLimit,
    );
    const focusLabel = focusNewTask
        ? removeFocusLabel
        : (focusDisabled ? focusLimitLabel : addFocusLabel);

    useEffect(() => {
        pastedImageAttachmentsRef.current = pastedImageAttachments;
    }, [pastedImageAttachments]);

    const cleanupPastedImageAttachments = useCallback((attachments: PastedImageAttachment[]) => {
        if (isSandboxMode()) return;
        attachments.forEach(({ path, attachment }) => {
            if (!path) { webDraftRef.current.remove(attachment.id); return; }
            remove(path).catch((error) => {
                void logWarn('Pasted image cleanup failed', {
                    scope: 'attachment',
                    extra: { error: error instanceof Error ? error.message : String(error) },
                });
            });
        });
    }, []);

    const resetPastedImageAttachments = useCallback((cleanup: boolean) => {
        const current = pastedImageAttachmentsRef.current;
        if (cleanup && current.length > 0) {
            cleanupPastedImageAttachments(current);
        }
        webDraftRef.current.discard();
        webDraftRef.current = createWebAttachmentDraft();
        admittedTaskRef.current = null;
        pastedImageAttachmentsRef.current = [];
        setPastedImageAttachments([]);
        setPastedImageError(null);
        setPastingImageCount(0);
    }, [cleanupPastedImageAttachments]);

    useEffect(() => () => {
        cleanupPastedImageAttachments(pastedImageAttachmentsRef.current);
        webDraftRef.current.discard();
        pastedImageAttachmentsRef.current = [];
    }, [cleanupPastedImageAttachments]);

    const refreshStandaloneData = useCallback(async () => {
        if (!standaloneWindow) return;
        if (!standaloneDataRefreshRef.current) {
            standaloneDataRefreshRef.current = useTaskStore.getState()
                .fetchData({ silent: true })
                .finally(() => {
                    standaloneDataRefreshRef.current = null;
                });
        }
        await standaloneDataRefreshRef.current;
    }, [standaloneWindow]);

    useEffect(() => {
        isOpenRef.current = isOpen;
        if (!isOpen) {
            openRequestInFlightRef.current = false;
        }
    }, [isOpen]);

    const openQuickAdd = useCallback(async (detail?: QuickAddOpenDetail) => {
        if (isOpenRef.current || openRequestInFlightRef.current) return false;
        if (isAppLocked()) {
            logLockGuard('App lock refused Quick Add', 'quick-add');
            return false;
        }
        openRequestInFlightRef.current = true;
        try {
            activeSubmissionSessionRef.current = submissionCoordinatorRef.current.beginSession();
            recordingStartOwnerRef.current = null;
            setIsSubmitting(false);
            setRecordingBusy(false);
            setIsRecording(false);
            setInitialProps(detail?.initialProps ?? null);
            setStatusIsProjectDefault(detail?.statusIsProjectDefault === true);
            setSelectedAreaId(detail?.initialProps?.areaId ?? (detail?.initialProps?.projectId ? '' : defaultAreaId));
            setDestinationOverride(undefined);
            setAudioRecoveryPending(false);
            setFocusNewTask(Boolean(detail?.initialProps?.isFocusedToday));
            setValue(detail?.initialValue ?? '');
            setForcedCaptureMode(detail?.captureMode ?? null);
            setBulkQuickAddLines(null);
            setBulkQuickAddError(null);
            resetPastedImageAttachments(true);
            isOpenRef.current = true;
            setIsOpen(true);
            if (standaloneWindow) {
                void refreshStandaloneData().catch((error) => reportError('Failed to refresh quick add data', error));
            }
            return true;
        } catch (error) {
            const session = activeSubmissionSessionRef.current;
            if (session !== null) submissionCoordinatorRef.current.invalidateSession(session);
            activeSubmissionSessionRef.current = null;
            openRequestInFlightRef.current = false;
            throw error;
        }
    }, [defaultAreaId, refreshStandaloneData]);

    useEffect(() => {
        if (isSandboxMode() || !isTauriRuntime()) return;

        let unlisten: (() => void) | undefined;
        const nativeTarget = standaloneWindow ? QUICK_ADD_NATIVE_TARGET_WINDOW : QUICK_ADD_NATIVE_TARGET_MAIN;
        const openFromTauri = async () => {
            await openQuickAdd();
            try {
                await consumeQuickAddPending(nativeTarget);
            } catch (e) {
                reportError('Failed to open quick add', e);
            }
        };

        const setup = async () => {
            const { listen } = await import('@tauri-apps/api/event');

            unlisten = await listen('quick-add', (event) => {
                if (!shouldHandleQuickAddNativeEvent(event.payload, nativeTarget)) return;
                openFromTauri().catch((error) => reportError('Failed to open quick add', error));
            });

            const pending = await consumeQuickAddPending(nativeTarget);
            if (pending) {
                await openQuickAdd();
            }
        };

        setup().catch((error) => reportError('Failed to initialize quick add', error));

        return () => {
            if (unlisten) unlisten();
        };
    }, [openQuickAdd, standaloneWindow]);

    useEffect(() => {
        const handler: EventListener = (event) => {
            const detail = (event as CustomEvent<QuickAddOpenDetail>).detail;
            openQuickAdd(detail).catch((error) => reportError('Failed to open quick add', error));
        };
        window.addEventListener('mindwtr:quick-add', handler);
        return () => window.removeEventListener('mindwtr:quick-add', handler);
    }, [openQuickAdd]);

    useEffect(() => {
        if (!isOpen) return;
        lastActiveElementRef.current = document.activeElement as HTMLElement | null;
        if (!value) setValue('');
    }, [isOpen, value]);

    useEffect(() => {
        if (!isOpen) return;
        const nextMode = isSandboxMode() ? 'text' : forcedCaptureMode ?? (settings?.gtd?.defaultCaptureMethod === 'audio' ? 'audio' : 'text');
        setCaptureMode(nextMode);
        setRecordingError(null);
    }, [forcedCaptureMode, isOpen, settings?.gtd?.defaultCaptureMethod]);


    const applySpeechResult = useCallback(async (taskId: string, result: SpeechToTextResult, somedayIsProjectDefault: boolean): Promise<boolean> => {
        const {
            tasks: currentTasks,
            projects: currentProjects,
            updateTask: updateTaskNow,
            settings: currentSettings,
        } = useTaskStore.getState();
        const existing = currentTasks.find((task) => task.id === taskId);
        if (!existing) return false;

        const { updates } = buildTaskUpdatesFromSpeechResult(existing, result, currentSettings,
            { projects: currentProjects, keepDestination: true, somedayIsProjectDefault });
        if (!Object.keys(updates).length) return false;
        const applied = await updateTaskNow(taskId, updates);
        return applied?.success !== false;
    }, []);

    const hideStandaloneWindow = useCallback(() => {
        if (!standaloneWindow || !isTauriRuntime()) return;
        hideQuickAddWindow()
            .catch((error) => reportError('Failed to hide quick add window', error));
    }, [standaloneWindow]);

    const notifyStandaloneTaskSaved = useCallback(async (linkCapture?: LinkTitleCapture) => {
        if (!standaloneWindow || !isTauriRuntime()) return;
        try {
            const { emitTo } = await import('@tauri-apps/api/event');
            await emitTo<QuickAddSavedEvent>(QUICK_ADD_MAIN_WINDOW_LABEL, QUICK_ADD_SAVED_EVENT, {
                savedAt: new Date().toISOString(),
                ...(linkCapture && { linkCapture }),
            });
        } catch (error) {
            reportError('Failed to notify main window after quick add save', error);
        }
    }, [standaloneWindow]);

    const close = useCallback((options?: { keepPastedImages?: boolean }) => {
        recordingStartOwnerRef.current = null;
        const session = activeSubmissionSessionRef.current;
        if (session !== null) submissionCoordinatorRef.current.invalidateSession(session);
        activeSubmissionSessionRef.current = null;
        setIsSubmitting(false);
        setRecordingBusy(false);
        setIsRecording(false);
        isOpenRef.current = false;
        openRequestInFlightRef.current = false;
        setIsOpen(false);
        setInitialProps(null);
        setFocusNewTask(false);
        setValue('');
        setSelectedAreaId('');
        setDestinationOverride(undefined);
        setAudioRecoveryPending(false);
        setForcedCaptureMode(null);
        setBulkQuickAddLines(null);
        setBulkQuickAddError(null);
        resetPastedImageAttachments(!options?.keepPastedImages);
        lastActiveElementRef.current?.focus();
        hideStandaloneWindow();
    }, [hideStandaloneWindow, resetPastedImageAttachments]);

    const createPastedImageAttachment = useCallback(async (file: File): Promise<PastedImageAttachment> => {
        if (isSandboxMode()) throw new Error(t('sandbox.unavailable'));
        const now = new Date();
        const nowIso = now.toISOString();
        const displayTitle = `${tFallback(t, 'quickAdd.pastedImageTitle', 'Screenshot')} ${safeFormatDate(now, 'Pp')}`;
        if (!isTauriRuntime()) {
            return { path: '', attachment: webDraftRef.current.stage(file, `${displayTitle}.${getImageExtension(file)}`) };
        }
        const fileName = `mindwtr-paste-${safeFormatDate(now, 'yyyyMMdd-HHmmss')}-${generateUUID().slice(0, 8)}.${getImageExtension(file)}`;
        const captureDir = await getManagedPath(QUICK_ADD_IMAGE_CAPTURE_DIR);
        await mkdir(captureDir, { recursive: true });
        const bytes = await readClipboardFileBytes(file);
        const absolutePath = await join(captureDir, fileName);
        await writeFile(absolutePath, bytes);
        return {
            path: absolutePath,
            attachment: {
                id: generateUUID(),
                kind: 'file',
                title: displayTitle,
                uri: absolutePath,
                mimeType: file.type || `image/${getImageExtension(file)}`,
                size: file.size,
                createdAt: nowIso,
                updatedAt: nowIso,
            },
        };
    }, [t]);

    const attachPastedImageFiles = useCallback((imageFiles: File[]) => {
        if (isSandboxMode()) {
            setPastedImageError(t('sandbox.unavailable'));
            return;
        }
        setPastedImageError(null);
        const session = activeSubmissionSessionRef.current;
        imageFiles.forEach((file) => {
            setPastingImageCount((count) => count + 1);
            void createPastedImageAttachment(file)
                .then((pastedAttachment) => {
                    if (!isOpenRef.current || activeSubmissionSessionRef.current !== session) {
                        cleanupPastedImageAttachments([pastedAttachment]);
                        return;
                    }
                    setPastedImageAttachments((current) => {
                        const next = [...current, pastedAttachment];
                        pastedImageAttachmentsRef.current = next;
                        return next;
                    });
                })
                .catch((error) => {
                    if (activeSubmissionSessionRef.current !== session) return;
                    reportError('Failed to attach pasted image', error);
                    setPastedImageError(tFallback(t, 'quickAdd.pastedImageError', 'Could not attach pasted image.'));
                })
                .finally(() => {
                    if (activeSubmissionSessionRef.current === session) setPastingImageCount((count) => Math.max(0, count - 1));
                });
        });
        if (!isTauriRuntime()) void getWebAttachmentUploadTarget().catch((error) => {
            if (activeSubmissionSessionRef.current === session) setPastedImageError(webAttachmentUploadMessage(error, t));
        });
    }, [cleanupPastedImageAttachments, createPastedImageAttachment, t]);


    const attachImagesFromAsyncClipboard = useCallback(async () => {
        if (isSandboxMode()) return;
        const session = activeSubmissionSessionRef.current;
        const clipboardFiles = await readAsyncClipboardImageFiles();
        if (clipboardFiles.length > 0 && isOpenRef.current && activeSubmissionSessionRef.current === session) {
            attachPastedImageFiles(clipboardFiles);
        }
    }, [attachPastedImageFiles]);

    const handleQuickAddPaste = useCallback((event: ClipboardEvent<HTMLInputElement>) => {
        const imageFiles = getClipboardImageFiles(event.clipboardData);
        if (imageFiles.length > 0) {
            event.preventDefault();
            attachPastedImageFiles(imageFiles);
            const text = !isTauriRuntime() ? event.clipboardData?.getData?.('text/plain') : '';
            if (!isTauriRuntime() && text) {
                const input = event.currentTarget;
                const start = input.selectionStart ?? input.value.length;
                const end = input.selectionEnd ?? start;
                setValue(`${input.value.slice(0, start)}${text}${input.value.slice(end)}`);
            }
            return;
        }

        const pastedText = event.clipboardData?.getData('text/plain') ?? '';
        if (isEmptyPasteEvent(event.clipboardData)) {
            void attachImagesFromAsyncClipboard();
            return;
        }
        const lines = splitQuickAddBulkLines(pastedText);
        if (lines.length <= 1) {
            if (lines.length === 1 && /[\r\n]/.test(pastedText)) {
                event.preventDefault();
                const input = event.currentTarget;
                const start = input.selectionStart ?? input.value.length;
                const end = input.selectionEnd ?? start;
                setValue(`${input.value.slice(0, start)}${lines[0]}${input.value.slice(end)}`);
            }
            return;
        }
        event.preventDefault();
        const input = event.currentTarget;
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? start;
        setBulkQuickAddText(`${input.value.slice(0, start)}${pastedText}${input.value.slice(end)}`);
        setBulkQuickAddLines(lines);
        setBulkQuickAddError(null);
    }, [attachImagesFromAsyncClipboard, attachPastedImageFiles]);

    const applyImportedText = useCallback((text: string) => {
        const lines = splitQuickAddBulkLines(text);
        setBulkQuickAddError(null);
        if (lines.length > 1) {
            setBulkQuickAddText(text);
            setBulkQuickAddLines(lines);
        } else if (lines.length === 1) {
            setValue(lines[0]);
        }
    }, []);

    const reportTextFileImportError = useCallback((error: unknown) => {
        reportError('Failed to import quick add text file', error);
        setBulkQuickAddError(tFallback(t, 'quickAdd.bulkImportError', 'Could not read that text file.'));
    }, [t]);

    const handleTextFileImport = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
        if (isSandboxMode()) return;
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        try {
            applyImportedText(await readTextFile(file));
        } catch (error) {
            reportTextFileImportError(error);
        }
    }, [applyImportedText, reportTextFileImportError]);


    const importTextFileNative = useCallback(async () => {
        if (isSandboxMode()) return;
        try {
            const { open } = await import('../lib/native-dialog');
            const selected = await open({
                multiple: false,
                filters: [{ name: 'Text', extensions: ['txt'] }],
            });
            if (!selected || typeof selected !== 'string') return;
            const { readTextFile: readTextFileAtPath } = await import('@tauri-apps/plugin-fs');
            applyImportedText(await readTextFileAtPath(selected));
        } catch (error) {
            reportTextFileImportError(error);
        }
    }, [applyImportedText, reportTextFileImportError]);

    const startRecording = useCallback((): Promise<void> => {
        if (isSandboxMode()) return Promise.resolve();
        if (recordingBusy || isRecording || recordingStartOwnerRef.current !== null) return Promise.resolve();
        const session = activeSubmissionSessionRef.current;
        if (session === null || !submissionCoordinatorRef.current.isCurrent(session)) return Promise.resolve();
        const owner = { id: recordingStartSequenceRef.current + 1, session };
        recordingStartSequenceRef.current = owner.id;
        recordingStartOwnerRef.current = owner;
        setRecordingBusy(true);
        setRecordingError(null);
        const isStartCurrent = () => (
            recordingStartOwnerRef.current === owner
            && activeSubmissionSessionRef.current === session
            && submissionCoordinatorRef.current.isCurrent(session)
        );
        const runStart = async () => {
            try {


                const { ready: speechConfigured } = await resolveSpeechCapture(settings.ai);
                if (!isStartCurrent()) return;
                if (!speechConfigured) {
                    showToast(
                        tFallback(t, 'quickAdd.speechNotConfigured', 'Enable a speech-to-text model in Settings to use voice input.'),
                        'info',
                        5000,
                    );
                    return;
                }
                const audioSession = await queueRecordingDeviceOperation(async () => {
                    if (!isStartCurrent()) return null;
                    const acquired = await startAudioCapture({
                        isCurrent: isStartCurrent,
                    });
                    if (!isStartCurrent()) {
                        await acquired.cancel();
                        return null;
                    }
                    return acquired;
                });
                if (!audioSession) return;
                if (!isStartCurrent()) {
                    await queueRecordingDeviceOperation(() => audioSession.cancel());
                    return;
                }
                captureSessionRef.current = audioSession;
                setIsRecording(true);
            } catch (error) {
                if (!isStartCurrent()) return;
                if (error instanceof AudioCaptureError && error.reason === 'unsupported') {
                    setRecordingError(t('quickAdd.audioErrorBody'));
                    return;
                }
                if (error instanceof AudioCaptureError && error.reason === 'no-microphone') {
                    setRecordingError(`${t('quickAdd.audioErrorBody')} (${error.message})`);
                    return;
                }
                reportError('Audio recording failed', error);
                const message = error instanceof Error ? error.message : String(error);
                setRecordingError(`${t('quickAdd.audioErrorBody')} (${message})`);
            } finally {
                if (recordingStartOwnerRef.current === owner) {
                    const ownsCurrentSurface = activeSubmissionSessionRef.current === session
                        && submissionCoordinatorRef.current.isCurrent(session);
                    recordingStartOwnerRef.current = null;
                    if (ownsCurrentSurface) setRecordingBusy(false);
                }
            }
        };
        return runStart();
    }, [isRecording, recordingBusy, settings.ai, showToast, t]);

    const stopRecording = useCallback(async ({ saveTask }: { saveTask: boolean }) => {
        if (recordingBusy) return;
        if (!isRecording) return;
        if (saveTask && !resolvedDestination.available) {
            setRecordingError(tFallback(t, 'quickAdd.destinationUnavailable', 'Destination unavailable. Choose another destination.'));
            return;
        }
        const admittedDestination = effectiveDestination;
        let recoveryDestination = resolvedDestination.projectToCreate ? destinationOverride : admittedDestination;
        const captureSurfaceSession = activeSubmissionSessionRef.current;
        const submissionSession = saveTask ? captureSurfaceSession : null;
        if (saveTask) {
            if (submissionSession === null || !submissionCoordinatorRef.current.tryBeginSubmission(submissionSession)) return;
            setIsSubmitting(true);
        }
        const isSubmissionCurrent = () => (
            captureSurfaceSession === null || submissionCoordinatorRef.current.isCurrent(captureSurfaceSession)
        );
        let stoppedCapturePath: string | null = null;
        let stoppedCaptureAdopted = false;
        let retainAudioOnFailure: (() => void) | undefined;
        setRecordingBusy(true);
        setIsRecording(false);
        const audioSession = captureSessionRef.current;
        captureSessionRef.current = null;
        try {
            if (!audioSession) return;
            const now = new Date();
            if (!saveTask) {
                await queueRecordingDeviceOperation(() => audioSession.cancel());
                return;
            }

            const capture = await queueRecordingDeviceOperation(() => audioSession.stop());
            stoppedCapturePath = capture.path;
            if (!isSubmissionCurrent()) return;
            const fileName = capture.name;
            const absolutePath = capture.path;
            const audioByteSize = capture.size;

            const nowIso = now.toISOString();
            const displayTitle = `${t('quickAdd.audioNoteTitle')} ${safeFormatDate(now, 'Pp')}`;
            const audioAttachment: Attachment = {
                id: generateUUID(),
                kind: 'file',
                title: displayTitle,
                uri: absolutePath,
                mimeType: 'audio/wav',
                size: audioByteSize,
                createdAt: nowIso,
                updatedAt: nowIso,
            };

            const retainAudio = () => {
                stoppedCaptureAdopted = true;
                setDestinationOverride(recoveryDestination);
                setInitialProps((current) => ({ ...current, attachments: [...(current?.attachments ?? []), audioAttachment] }));
                setValue((current) => current.trim() ? current : t('quickAdd.audioNoteTitle'));
                setAudioRecoveryPending(true);
                setCaptureMode('text');
            };
            retainAudioOnFailure = retainAudio;
            const { ready: speechReady, config: speechConfig } = await resolveSpeechCapture(settings.ai);
            if (!isSubmissionCurrent()) return;
            const saveAudioAttachments = settings.gtd?.saveAudioAttachments !== false || !speechReady;

            const attachments = [...(initialProps?.attachments ?? [])];
            if (saveAudioAttachments) attachments.push(audioAttachment);
            if (standaloneWindow) {
                await refreshStandaloneData().catch((error) => reportError('Failed to refresh quick add data', error));
            }
            if (!isSubmissionCurrent()) return;
            const current = useTaskStore.getState();
            const captureInput = {
                parsed: { ...parsedInput, title: displayTitle }, rawInput: value, projects: current.projects,
                areas: current.areas, sections: current.sections, initialProps: initialProps ?? undefined,
                statusIsProjectDefault, extraProps: { attachments }, selectedAreaId,
                destination: resolvedDestination.projectToCreate && isCaptureDestinationAvailable(admittedDestination, current)
                    ? undefined : admittedDestination,
            };
            const prepared = await prepareCaptureTask(captureInput, { addProject });
            if (!prepared.success) {
                retainAudio();
                showToast(tFallback(t, 'task.addFailed', 'Failed to add task'), 'error');
                return;
            }
            const somedayIsProjectDefault = isSomedayProjectDefault(captureInput, prepared.props.status);
            recoveryDestination = prepared.props.projectId
                ? { kind: 'project', id: prepared.props.projectId, ...(prepared.props.sectionId ? { sectionId: prepared.props.sectionId } : {}) }
                : prepared.props.areaId ? { kind: 'area', id: prepared.props.areaId } : { kind: 'none' };
            const addTaskResult = await addTask(prepared.title, prepared.props);
            if (addTaskResult.success && addTaskResult.id) stoppedCaptureAdopted = true;
            if (!isSubmissionCurrent()) return;
            if (!addTaskResult.success) {
                retainAudio();
                showToast(tFallback(t, 'task.addFailed', 'Failed to add task'), 'error');
                return;
            }
            if (standaloneWindow) {
                await flushPendingSave().catch((error) => reportError('Failed to save quick add task', error));
                if (!isSubmissionCurrent()) return;
                await notifyStandaloneTaskSaved();
                if (!isSubmissionCurrent()) return;
            }
            close();

            if (!addTaskResult.id) return;
            const taskId = addTaskResult.id;

            const discardCapture = () => {
                if (saveAudioAttachments) return;
                remove(absolutePath).catch((error) => {
                    void logWarn('Audio cleanup failed', {
                        scope: 'audio',
                        extra: { error: error instanceof Error ? error.message : String(error) },
                    });
                });
            };


            const keepCaptureAsAttachment = async () => {
                if (saveAudioAttachments) return;

                await updateTaskFromLatest(taskId, (existing) => (existing.attachments?.some((item) => item.id === audioAttachment.id)
                    ? null
                    : { attachments: [...(existing.attachments ?? []), audioAttachment] }));
            };

            const keepCaptureAfterFailure = (message: string, error?: unknown) => {
                void logWarn(message, {
                    scope: 'audio',
                    extra: error === undefined
                        ? {}
                        : { error: error instanceof Error ? error.message : String(error) },
                });
                keepCaptureAsAttachment().catch((attachError) => {
                    void logWarn('Failed to keep the audio capture', {
                        scope: 'audio',
                        extra: { error: attachError instanceof Error ? attachError.message : String(attachError) },
                    });
                });
            };

            const runSpeech = async (bytes: Uint8Array) => {
                const timeZone = typeof Intl === 'object' && typeof Intl.DateTimeFormat === 'function'
                    ? Intl.DateTimeFormat().resolvedOptions().timeZone
                    : undefined;
                void processAudioCapture(
                    { bytes, mimeType: 'audio/wav', name: fileName, path: absolutePath },
                    {
                        ...speechConfig,
                        now: new Date(),
                        timeZone,
                    }
                )
                    .then(async (result) => {
                        if (await applySpeechResult(taskId, result, somedayIsProjectDefault)) {
                            discardCapture();
                            return;
                        }


                        keepCaptureAfterFailure('Speech-to-text saved nothing to the task');
                    })
                    .catch((error) => keepCaptureAfterFailure('Speech-to-text failed', error));
            };

            if (speechReady) {
                void capture.bytes()
                    .then((bytes) => runSpeech(bytes))
                    .catch((error) => keepCaptureAfterFailure('Failed to load audio for transcription', error));
            } else if (!saveAudioAttachments) {
                remove(absolutePath).catch((error) => {
                    void logWarn('Audio cleanup failed', {
                        scope: 'audio',
                        extra: { error: error instanceof Error ? error.message : String(error) },
                    });
                });
            }
        } catch (error) {
            if (!stoppedCaptureAdopted && isSubmissionCurrent()) retainAudioOnFailure?.();
            if (!isSubmissionCurrent()) return;
            reportError('Failed to save recording', error);
            const message = error instanceof Error ? error.message : String(error);
            setRecordingError(`${t('quickAdd.audioErrorBody')} (${message})`);
        } finally {
            if (stoppedCapturePath && !stoppedCaptureAdopted && !isSubmissionCurrent()) {
                await remove(stoppedCapturePath).catch((error) => {
                    void logWarn('Stale audio cleanup failed', {
                        scope: 'audio',
                        extra: { error: error instanceof Error ? error.message : String(error) },
                    });
                });
            }
            if (submissionSession === null) {
                if (captureSurfaceSession === null || submissionCoordinatorRef.current.isCurrent(captureSurfaceSession)) {
                    setRecordingBusy(false);
                }
            } else if (submissionCoordinatorRef.current.finishSubmission(submissionSession)) {
                setRecordingBusy(false);
                setIsSubmitting(false);
            }
        }
    }, [
        addTask,
        addProject,
        parsedInput,
        selectedAreaId,
        resolvedDestination.projectToCreate,
        destinationOverride,
        value,
        applySpeechResult,
        close,
        effectiveDestination,
        resolvedDestination.available,
        initialProps,
        isRecording,
        recordingBusy,
        refreshStandaloneData,
        notifyStandaloneTaskSaved,
        showToast,
        standaloneWindow,
        statusIsProjectDefault,
        settings.ai,
        settings.gtd?.saveAudioAttachments,
        t,
    ]);

    useEffect(() => {
        if (!isRecording) return undefined;
        const timeout = window.setTimeout(() => {
            void stopRecording({ saveTask: true });
        }, MAX_AUDIO_RECORDING_SECONDS * 1000);
        return () => window.clearTimeout(timeout);
    }, [isRecording, stopRecording]);

    const handleClose = () => {
        const session = activeSubmissionSessionRef.current;
        if (session !== null && submissionCoordinatorRef.current.isSubmitting(session)) return;
        if (isRecording && !recordingBusy) {
            void stopRecording({ saveTask: false });
        }
        close();
    };

    const buildQuickAddCaptureInput = useCallback(({
        currentProjects,
        extraAttachments,
        input,
        parsed,
    }: {
        currentProjects: Project[];
        extraAttachments?: Attachment[];
        input: string;
        parsed: QuickAddResult;
    }) => {
        const destination = resolveCaptureDestination({ parsed, projects, areas, sections,
            initialProps: initialProps ?? undefined, selectedAreaId, destination: destinationOverride });
        const mergedAttachments = mergeQuickAddAttachments(
            initialProps?.attachments,
            parsed.props.attachments,
            extraAttachments,
        );
        return {
            parsed,
            rawInput: input,
            fallbackTitle: extraAttachments?.[0]?.title || tFallback(t, 'quickAdd.pastedImageTitle', 'Screenshot'),
            projects: currentProjects,
            areas: useTaskStore.getState().areas,
            sections: useTaskStore.getState().sections,
            destination: destination.projectToCreate && destination.available ? undefined : destination.destination,
            initialProps: initialProps ?? undefined,
            statusIsProjectDefault,
            extraProps: mergedAttachments ? { attachments: mergedAttachments } : undefined,
            selectedAreaId,
            starNewTask: focusNewTask && canFocusNewTask,
        };
    }, [areas, canFocusNewTask, destinationOverride, focusNewTask, initialProps, projects, sections, selectedAreaId, statusIsProjectDefault, t]);

    const createTaskFromParsedQuickAdd = useCallback(async ({
        currentAreas,
        currentProjects,
        extraAttachments,
        input,
        parsed,
        beforeTaskWrite,
    }: {
        currentAreas: Area[];
        currentProjects: Project[];
        extraAttachments?: Attachment[];
        input: string;
        parsed: QuickAddResult;
        beforeTaskWrite?: () => void;
    }) => {
        let baseline: Task | undefined;
        const transaction = await executeCaptureTransaction(
            buildQuickAddCaptureInput({ currentProjects, extraAttachments, input, parsed }),
            { addProject, addTask: (title, props) => runStoreCommand(async () => {
                beforeTaskWrite?.();
                const result = await addTask(title, props);
                if (result.success && result.id) baseline = useTaskStore.getState()._tasksById.get(result.id);
                return result;
            }) },
        );
        const createdProject = 'createdProject' in transaction
            ? transaction.createdProject
            : undefined;
        const nextProjects = createdProject
            ? [...currentProjects, createdProject]
            : currentProjects;
        if (!transaction.success) {
            return { success: false, currentProjects: nextProjects, currentAreas };
        }
        return {
            success: true,
            createdTaskId: transaction.createdTaskId,
            baseline,
            props: transaction.props,
            currentAreas,
            currentProjects: nextProjects,
        };
    }, [addProject, addTask, buildQuickAddCaptureInput]);

    useEffect(() => {
        if (!isOpen) return;
        const handler = (event: KeyboardEvent) => {
            if (isImeComposing(event) || event.key !== 'Escape') return;
            event.preventDefault();
            handleClose();
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [handleClose, isOpen]);

    const saveTask = async ({ openAfterSave = false, addAnother = false }: { openAfterSave?: boolean; addAnother?: boolean } = {}) => {
        if (isPastingImage) return;
        const hasPastedAttachments = pastedAttachments.length > 0;
        if (!value.trim() && !hasPastedAttachments) return;
        const session = activeSubmissionSessionRef.current;
        if (session === null || !submissionCoordinatorRef.current.tryBeginSubmission(session)) return;
        setIsSubmitting(true);
        try {
            let currentProjects = projects;
            let currentAreas = areas;
            const priorAdmission = admittedTaskRef.current;
            if (standaloneWindow && !priorAdmission) {


                await refreshStandaloneData().catch((error) => reportError('Failed to refresh quick add data', error));
                if (!submissionCoordinatorRef.current.isCurrent(session)) return;
                const currentState = useTaskStore.getState();
                currentProjects = currentState.projects;
                currentAreas = currentState.areas;
            }
            const webDraft = webDraftRef.current;
            const hasBrowserFiles = !isTauriRuntime() && webDraft.has(pastedAttachments);
            let preparedAttachments = pastedAttachments;
            const hasNewFiles = hasBrowserFiles && (!priorAdmission
                || pastedAttachments.some((attachment) => !priorAdmission.attachments.some((saved) => saved.id === attachment.id)));
            if (hasNewFiles) {
                try {
                    preparedAttachments = await webDraft.prepareSave(pastedAttachments,
                        () => submissionCoordinatorRef.current.isCurrent(session));
                } catch (error) {
                    if (submissionCoordinatorRef.current.isCurrent(session)) setPastedImageError(webAttachmentUploadMessage(error, t));
                    return;
                }
            } else if (priorAdmission) {
                preparedAttachments = pastedAttachments.map((attachment) => priorAdmission.attachments.find((saved) => saved.id === attachment.id) ?? attachment);
            }
            if (!submissionCoordinatorRef.current.isCurrent(session)) return;
            const savedInput = latestValueRef.current;
            const sourceUrl = getBareHttpUrl(savedInput);
            const parsed = keepQuickAddDateText(parseQuickAdd(savedInput, currentProjects, new Date(), currentAreas, quickAddParseOptions), keptDateText);
            if (parsed.invalidDateCommands && parsed.invalidDateCommands.length > 0) {
                showToast(`${t('quickAdd.invalidDateCommand')}: ${parsed.invalidDateCommands.join(', ')}`, 'error');
                return;
            }
            const beforeTaskWrite = () => {
                if (!submissionCoordinatorRef.current.isCurrent(session)) throw new Error('attachments.webUploadChanged');
                try { webDraft.retainBeforeStore(preparedAttachments); }
                catch (error) { setPastedImageError(webAttachmentUploadMessage(error, t)); throw error; }
            };
            let submittedBaseline: Task | undefined;
            let admittedAttachments = preparedAttachments;
            let result: { success: boolean; createdTaskId?: string; props?: Partial<Task>; baseline?: Task };
            if (priorAdmission) {
                const retainedSource = priorAdmission.attachments.find((attachment) =>
                    attachment.kind === 'link' && !attachment.deletedAt && attachment.uri === sourceUrl);
                const captureAttachments = retainedSource ? [...preparedAttachments, retainedSource] : preparedAttachments;
                const prepared = await prepareCaptureTask(buildQuickAddCaptureInput({ currentProjects,
                    extraAttachments: captureAttachments, input: savedInput, parsed }), { addProject });
                if (!submissionCoordinatorRef.current.isCurrent(session)) return;
                if (!prepared.success) { showToast(t('task.addFailed'), 'error'); return; }
                const removed = priorAdmission.attachments.filter((saved) => !captureAttachments.some((item) => item.id === saved.id))
                    .map((saved) => saved.deletedAt ? saved : ({ ...saved, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }));
                const props = { ...prepared.props, attachments: [...(prepared.props.attachments ?? []), ...removed] };
                webDraft.retainBeforeStore(preparedAttachments);
                const updated = await saveTaskDraftOntoLatest(priorAdmission.id, priorAdmission.baseline, { ...props, title: prepared.title }, {
                    write: (taskId, updates) => {
                        beforeTaskWrite();
                        return Object.keys(updates).length > 0 ? useTaskStore.getState().updateTask(taskId, updates) : { success: true, id: taskId };
                    },
                });

                submittedBaseline = { ...priorAdmission.baseline, ...props, title: prepared.title };
                admittedAttachments = [...preparedAttachments, ...removed];
                result = { success: updated.success, createdTaskId: priorAdmission.id, props };
            } else {
                webDraft.retainBeforeStore(preparedAttachments);
                result = await createTaskFromParsedQuickAdd({ currentAreas, currentProjects,
                    extraAttachments: preparedAttachments, input: savedInput, parsed,
                    beforeTaskWrite });
            }
            const canRetryAdmission = hasBrowserFiles || priorAdmission !== null || (standaloneWindow && sourceUrl !== null);
            if (submissionCoordinatorRef.current.isCurrent(session) && canRetryAdmission && result.success && result.createdTaskId) {
                const baseline = submittedBaseline ?? result.baseline;
                if (baseline) {
                    const capturedSource = result.props?.attachments?.find((attachment) => attachment.kind === 'link'
                        && !attachment.deletedAt && attachment.uri === sourceUrl
                        && !initialProps?.attachments?.some((initial) => initial.id === attachment.id));
                    admittedTaskRef.current = {
                        id: result.createdTaskId,
                        baseline,
                        attachments: capturedSource ? [...admittedAttachments, capturedSource] : admittedAttachments,
                    };
                }
            }
            if (!submissionCoordinatorRef.current.isCurrent(session)) return;
            if (!result.success) { showToast(tFallback(t, 'task.addFailed', 'Failed to add task'), 'error'); return; }
            const linkCapture = getLinkTitleCapture(result.createdTaskId, savedInput);
            if (standaloneWindow || hasBrowserFiles || priorAdmission) {
                try {
                    const state = useTaskStore.getState();
                    if (priorAdmission && state.persistenceFailure) await state.retryPersistence();
                    else await flushPendingSave();
                } catch (error) {
                    if (submissionCoordinatorRef.current.isCurrent(session)) setPastedImageError(webAttachmentUploadMessage(error, t));
                    return;
                }
                if (!submissionCoordinatorRef.current.isCurrent(session)) return;
                await notifyStandaloneTaskSaved(linkCapture);
                if (!submissionCoordinatorRef.current.isCurrent(session)) return;
            }
            if (!standaloneWindow && linkCapture) enrichDesktopCapturedLinkTitle(linkCapture);
            if (latestValueRef.current !== savedInput || pastedImageAttachmentsRef.current.some((item) =>
                !preparedAttachments.some((saved) => saved.id === item.attachment.id))) return;
            if (addAnother) {


                setValue('');
                setFocusNewTask(false);
                setPastedImageError(null);
                resetPastedImageAttachments(false);
                return;
            }
            close({ keepPastedImages: true });
            if (openAfterSave && result.createdTaskId && result.props && !standaloneWindow) {
                openCreatedTaskForEditing(result.createdTaskId, result.props, t, { returnAfterEdit: true });
            } else if (initialProps?.projectId && result.createdTaskId) {


                setHighlightTask(result.createdTaskId);
            }
        } catch (error) {
            if (submissionCoordinatorRef.current.isCurrent(session)) setPastedImageError(webAttachmentUploadMessage(error, t));
        } finally {
            if (submissionCoordinatorRef.current.finishSubmission(session)) {
                setIsSubmitting(false);
            }
        }
    };

    const confirmBulkQuickAdd = async ({ asOneTask = false }: { asOneTask?: boolean } = {}) => {
        if (!bulkQuickAddLines || bulkQuickAddLines.length === 0 || isPastingImage) return;
        const session = activeSubmissionSessionRef.current;
        if (session === null || !submissionCoordinatorRef.current.tryBeginSubmission(session)) return;
        setIsSubmitting(true);
        try {
            try {
                if (!asOneTask && !isSandboxMode()) await createDesktopRecoverySnapshot();
            } catch (error) {
                reportError('Failed to create a recovery snapshot before bulk quick add', error);
                setBulkQuickAddError(tFallback(t, 'quickAdd.bulkCreateError', 'Could not create all tasks.'));
                return;
            }
            if (!submissionCoordinatorRef.current.isCurrent(session)) return;
            let currentProjects = projects;
            let currentAreas = areas;
            if (standaloneWindow) {
                await refreshStandaloneData().catch((error) => reportError('Failed to refresh quick add data', error));
                if (!submissionCoordinatorRef.current.isCurrent(session)) return;
                const currentState = useTaskStore.getState();
                currentProjects = currentState.projects;
                currentAreas = currentState.areas;
            }
            const parseLine = (line: string) => parseQuickAdd(line, currentProjects, new Date(), currentAreas, quickAddParseOptions);
            const oneTask = asOneTask ? planQuickAddOneTask(bulkQuickAddText) : null;
            const parsedItems: ParsedQuickAddTask[] = oneTask
                ? [{ input: oneTask.text, parsed: withOneTaskNote(parseLine(oneTask.text), oneTask.note) }]
                : bulkQuickAddLines.map((line) => ({ input: line, parsed: parseLine(line) }));
            const invalid = parsedItems.find((item) => item.parsed.invalidDateCommands?.length);
            if (invalid?.parsed.invalidDateCommands?.length) {
                setBulkQuickAddError(
                    `${tFallback(t, 'quickAdd.invalidDateCommand', 'Invalid date command')}: ${invalid.parsed.invalidDateCommands.join(', ')}`
                );
                return;
            }


            const bulkFailed = (detail?: string) => {
                const message = tFallback(t, 'quickAdd.bulkCreateError', 'Could not create all tasks.');
                setBulkQuickAddError(detail ? `${message} (${detail})` : message);
            };
            const taskInputs: Array<{ title: string; initialProps: Partial<Task> }> = [];
            for (const item of parsedItems) {
                const prepared = await prepareCaptureTask(
                    buildQuickAddCaptureInput({ currentProjects, input: item.input, parsed: item.parsed }),
                    { addProject },
                );
                if (!submissionCoordinatorRef.current.isCurrent(session)) return;
                if (!prepared.success) {
                    reportError('Failed to prepare a bulk quick add task', prepared.reason);
                    bulkFailed(prepared.reason);
                    return;
                }
                taskInputs.push({ title: prepared.title, initialProps: prepared.props });
                if (prepared.createdProject) currentProjects = [...currentProjects, prepared.createdProject];
            }
            const bulkResult = await addTasks(taskInputs);
            if (!submissionCoordinatorRef.current.isCurrent(session)) return;
            if (!bulkResult.success) {
                reportError('Failed to create bulk quick add tasks', bulkResult.error);
                bulkFailed(bulkResult.error);
                return;
            }

            if (standaloneWindow) {
                await flushPendingSave().catch((error) => reportError('Failed to save quick add tasks', error));
                if (!submissionCoordinatorRef.current.isCurrent(session)) return;
                await notifyStandaloneTaskSaved();
                if (!submissionCoordinatorRef.current.isCurrent(session)) return;
            }
            setBulkQuickAddLines(null);
            setBulkQuickAddError(null);
            close({ keepPastedImages: true });
        } finally {
            if (submissionCoordinatorRef.current.finishSubmission(session)) {
                setIsSubmitting(false);
            }
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        await saveTask();
    };

    const scheduledLabel = initialProps?.startTime
        ? safeFormatDate(initialProps.startTime, 'Pp')
        : null;
    const loadingLabel = tFallback(t, 'common.loading', 'Loading...');
    const audioButtonLabel = recordingBusy
        ? loadingLabel
        : isRecording
            ? t('quickAdd.audioStop')
            : t('quickAdd.audioRecord');
    const audioStatusLabel = recordingBusy
        ? tFallback(t, 'quickAdd.audioProcessing', 'Processing audio capture...')
        : isRecording
            ? t('quickAdd.audioRecording')
            : t('quickAdd.audioCaptureLabel');
    const pastedImageLabel = pastedImageAttachments.length === 1
        ? tFallback(t, 'quickAdd.pastedImageAttached', '1 image attached')
        : tFallback(t, 'quickAdd.pastedImagesAttached', '{{count}} images attached').replace('{{count}}', String(pastedImageAttachments.length));
    const saveDisabled = isSubmitting || isPastingImage || (!value.trim() && pastedImageAttachments.length === 0);
    const captureModeLocked = isRecording || recordingBusy || isSubmitting;
    const bulkTaskCount = bulkQuickAddLines?.length ?? 0;
    const bulkConfirmTitle = tFallback(t, 'quickAdd.bulkConfirmTitle', 'Create {{count}} tasks?')
        .replace('{{count}}', String(bulkTaskCount));
    const bulkPreviewLines = bulkQuickAddLines?.slice(0, 8) ?? [];
    const bulkMoreCount = Math.max(0, bulkTaskCount - bulkPreviewLines.length);

    if (!isOpen) return null;

    const sharedCaptureControls = (
        <>
            <div className="px-4 pt-3 space-y-1">
                <span className="text-xs text-muted-foreground">{t('task.destination')}</span>
                <DestinationSelector projects={projects} areas={areas} value={effectiveDestination}
                    onChange={setDestinationOverride} disabled={isSubmitting || recordingBusy}
                    destinationLabel={t('task.destination')} projectsLabel={t('nav.projects')}
                    areasLabel={t('taskEdit.areaLabel')} deferredLabel={t('projects.deferredSection')}
                    noneLabel={t('common.none')} searchPlaceholder={t('common.search')}
                    noMatchesLabel={t('common.noMatches')} createProjectLabel={t('projects.new')} createAreaLabel={t('areas.new')} />
                {resolvedDestination.projectToCreate ? <p className="text-xs">{t('projects.new')}: {resolvedDestination.projectToCreate.title}</p> : null}
                {effectiveDestination.kind === 'project' && destinationSections.length > 0 ? (
                    <label className="block space-y-1 pt-1">
                        <span className="text-xs text-muted-foreground">{t('taskEdit.sectionLabel')}</span>
                        <span className="relative block">
                            <select
                                value={effectiveDestination.sectionId ?? ''}
                                onChange={(event) => {
                                    const sectionId = event.currentTarget.value;
                                    setDestinationOverride({ kind: 'project', id: effectiveDestination.id, ...(sectionId ? { sectionId } : {}) });
                                }}
                                disabled={isSubmitting || recordingBusy}
                                className="w-full appearance-none rounded border border-border bg-muted/50 py-1 pl-2 pr-7 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                <option value="">{t('taskEdit.noSectionOption')}</option>
                                {destinationSections.map((section) => (
                                    <option key={section.id} value={section.id}>{section.title}</option>
                                ))}
                            </select>
                            <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 opacity-70" aria-hidden="true" />
                        </span>
                    </label>
                ) : null}
                {!resolvedDestination.available ? <p role="alert" className="text-xs text-destructive">{tFallback(t, 'quickAdd.destinationUnavailable', 'Destination unavailable. Choose another destination.')}</p> : null}
            </div>
            <div className="px-4 pt-4">
                <div className="inline-flex rounded-lg border border-border bg-muted/40 p-1">
                    <button
                        type="button"
                        onClick={() => setCaptureMode('text')}
                        disabled={captureModeLocked}
                        className={cn(
                            'min-h-6 px-3 py-1 text-xs rounded-md transition-colors',
                            captureMode === 'text' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                            captureModeLocked && 'cursor-not-allowed opacity-50',
                        )}
                    >
                        {t('settings.captureDefaultText')}
                    </button>
                    <button
                        type="button"
                        onClick={() => setCaptureMode('audio')}
                        disabled={isSandboxMode() || captureModeLocked}
                        title={isSandboxMode() ? t('sandbox.unavailable') : undefined}
                        className={cn(
                            'min-h-6 px-3 py-1 text-xs rounded-md transition-colors',
                            captureMode === 'audio' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                            captureModeLocked && 'cursor-not-allowed opacity-50',
                        )}
                    >
                        {t('settings.captureDefaultAudio')}
                    </button>
                </div>
            </div>
        </>
    );

    return (
        <>
        <Dialog
            onClose={handleClose}
            labelledBy={titleId}


            closeOnEscape={false}
            placement="top"
            overlayClassName={cn(standaloneWindow ? 'bg-popover' : 'pt-[20vh] pb-6')}


            panelClassName={cn(
                standaloneWindow
                    ? 'h-full max-h-none max-w-none rounded-none border-0 shadow-none'
                    : 'max-w-lg max-h-[calc(100vh-20vh-1.5rem)]',
            )}
            panelRef={modalRef}
        >
                <div
                    ref={headerRef}
                    data-testid="quick-add-header"
                    className="shrink-0 px-4 py-3 border-b flex items-center justify-between"
                >
                    <h3 id={titleId} className="font-semibold">{t('nav.addTask')}</h3>
                    <button
                        onClick={handleClose}
                        disabled={isSubmitting}
                        tabIndex={-1}
                        aria-label={t('common.close')}
                        className="hit-area text-sm text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        Esc
                    </button>
                </div>
                {captureMode === 'text' ? (
                    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col" aria-busy={isSubmitting}>
                        <div ref={bodyRef} data-testid="quick-add-body" className="min-h-0 flex-1 overflow-y-auto">
                            <div ref={bodyContentRef} data-testid="quick-add-body-content" className="flow-root">
                                {sharedCaptureControls}
                                <div className="px-4 pt-4 pb-2 space-y-2">
                                    <div className="relative">
                                        <TaskInput
                                            inputRef={titleInputRef}
                                            ariaDescribedBy={shortcutsId}
                                            value={value}
                                            autoFocus={captureMode === 'text'}
                                            projects={projects}
                                            contexts={suggestionTokens}
                                            contextHistory={contextHistory}
                                            areas={areas}
                                            people={quickAddParseOptions.knownPeople}
                                            onCreateProject={async (title) => {
                                                const created = await addProject(
                                                    title,
                                                    DEFAULT_PROJECT_COLOR,
                                                    getQuickAddProjectInitialProps({}, effectiveDestination.kind === 'area' ? effectiveDestination.id : undefined)
                                                );
                                                return created?.id ?? null;
                                            }}
                                            onAcceptSuggestion={(suggestion) => {
                                                if (suggestion.kind === 'command') return 'insert';
                                                if (suggestion.kind === 'project' || suggestion.kind === 'createProject') {
                                                    if (!suggestion.projectId) return false;
                                                    setDestinationOverride({ kind: 'project', id: suggestion.projectId });
                                                    return true;
                                                }
                                                if (suggestion.kind === 'area') {
                                                    setDestinationOverride({ kind: 'area', id: suggestion.areaId });
                                                    return true;
                                                }
                                                return false;
                                            }}
                                            onChange={(next) => setValue(next)}
                                            onPaste={handleQuickAddPaste}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Escape') {
                                                    e.preventDefault();
                                                    handleClose();
                                                    return;
                                                }
                                                if (e.key !== 'Enter' || e.altKey) return;
                                                if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
                                                    e.preventDefault();
                                                    if (!standaloneWindow) void saveTask({ openAfterSave: true });
                                                    return;
                                                }
                                                if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
                                                    e.preventDefault();
                                                    void saveTask({ addAnother: true });
                                                }
                                            }}
                                            placeholder={t('nav.addTask')}
                                            className={cn(
                                                "w-full rounded-lg border border-border bg-card py-3 pl-4 pr-12 shadow-sm transition-colors focus:border-transparent focus:ring-2 focus:ring-primary",
                                            )}
                                        />
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (focusDisabled) {
                                                    showToast(focusLimitLabel, 'info');
                                                    return;
                                                }
                                                setFocusNewTask((current) => !current);
                                            }}
                                            className={cn(
                                                'absolute right-2 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                                focusNewTask
                                                    ? 'text-warning hover:bg-warning/15'
                                                    : 'text-muted-foreground/70 hover:text-warning hover:bg-muted/60',
                                            )}
                                            aria-label={focusLabel}
                                            aria-pressed={focusNewTask}
                                            title={focusLabel}
                                        >
                                            <FocusStarIcon filled={focusNewTask} className="h-[18px] w-[18px]" />
                                        </button>
                                    </div>
                                    <AddFieldShortcuts
                                        id={shortcutsId}
                                        inputRef={titleInputRef}
                                        className="block"
                                        shortcuts={[
                                            { keys: 'enter', label: t('common.save') },
                                            { keys: 'shiftEnter', label: t('quickAdd.addAnother') },
                                            ...(standaloneWindow ? [] : [{ keys: 'primaryEnter' as const, label: t('quickAdd.saveAndEdit') }]),
                                        ]}
                                    />
                                    <QuickAddPreview
                                        entries={previewEntries}
                                        onKeepDateText={(text) => {
                                            keepDateText(text);
                                            titleInputRef.current?.focus();
                                        }}
                                    />
                                    {audioRecoveryPending ? <p role="status" className="text-xs text-muted-foreground">
                                        {t('quickAdd.audioReady')}
                                    </p> : null}
                                    {isPastingImage ? (
                                        <p className="text-xs text-muted-foreground">
                                            {tFallback(t, 'quickAdd.pastedImageSaving', 'Attaching image...')}
                                        </p>
                                    ) : null}
                                    {pastedImageAttachments.length > 0 ? (
                                        <div className="space-y-1 text-xs text-muted-foreground">
                                            <p>{pastedImageLabel}</p>
                                            {pastedImageAttachments.map((item) => (
                                                <div key={item.attachment.id} className="flex items-center justify-between gap-2">
                                                    <span className="truncate">{item.attachment.title}</span>
                                                    <button type="button" disabled={isSubmitting} onClick={() => {
                                                        cleanupPastedImageAttachments([item]);
                                                        const next = pastedImageAttachmentsRef.current.filter((candidate) => candidate !== item);
                                                        pastedImageAttachmentsRef.current = next;
                                                        setPastedImageAttachments(next);
                                                        setPastedImageError(null);
                                                    }} className="text-primary underline">{t('attachments.remove')}</button>
                                                </div>
                                            ))}
                                        </div>
                                    ) : null}
                                    {pastedImageError ? (
                                        <p className="text-xs text-destructive">{pastedImageError}</p>
                                    ) : null}
                                    {bulkQuickAddError && !bulkQuickAddLines ? (
                                        <p className="text-xs text-destructive">{bulkQuickAddError}</p>
                                    ) : null}
                                    <p className="text-xs text-muted-foreground">{t('quickAdd.example')}</p>
                                    <details className="text-xs text-muted-foreground" onToggle={handleSyntaxHelpToggle}>
                                        <summary className="w-fit cursor-pointer whitespace-nowrap rounded-sm font-medium text-foreground/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
                                            {t('quickAdd.syntaxHelp')}
                                        </summary>
                                        <p className="mt-2 leading-5">
                                            <QuickAddSyntaxHint text={t('quickAdd.help')} matrixHelp={t('quickAdd.matrixHelp')} />
                                        </p>
                                        {canPasteImages && (
                                            <p className="mt-1 leading-5">
                                                {t('quickAdd.pasteImagesHint').replace('{{shortcut}}', isMacRuntime() ? '⌘V' : 'Ctrl+V')}
                                            </p>
                                        )}
                                    </details>
                                    {scheduledLabel && (
                                        <p className="text-xs text-muted-foreground">
                                            {t('calendar.scheduleAction')}: {scheduledLabel}
                                        </p>
                                    )}
                                </div>
                            </div>
                        </div>
                        <div ref={footerRef} data-testid="quick-add-footer" className="shrink-0 flex justify-end gap-2 px-4 pt-2 pb-4">
                            <input
                                ref={fileInputRef}
                                aria-label={tFallback(t, 'quickAdd.bulkImportTextFileLabel', 'Import text file')}
                                className="sr-only"
                                tabIndex={-1}
                                type="file"
                                disabled={isSandboxMode()}
                                accept=".txt,text/plain"
                                onChange={(event) => {
                                    void handleTextFileImport(event);
                                }}
                            />
                            <button
                                type="button"
                                onClick={() => {
                                    if (isTauriRuntime()) void importTextFileNative();
                                    else fileInputRef.current?.click();
                                }}
                                disabled={isSandboxMode() || isSubmitting}
                                title={isSandboxMode() ? t('sandbox.unavailable') : undefined}
                                className="px-3 py-1.5 rounded-md text-sm border border-border bg-background hover:bg-muted/60"
                            >
                                {tFallback(t, 'quickAdd.bulkImportTextFile', 'Import .txt')}
                            </button>
                            <button
                                type="button"
                                onClick={handleClose}
                                disabled={isSubmitting}
                                className={cn(
                                    'px-3 py-1.5 rounded-md text-sm bg-muted hover:bg-muted/80',
                                    isSubmitting && 'opacity-50 cursor-not-allowed',
                                )}
                            >
                                {t('common.cancel')}
                            </button>
                            {!standaloneWindow && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        void saveTask({ openAfterSave: true });
                                    }}
                                    disabled={saveDisabled}
                                    aria-busy={isSubmitting}
                                    className={cn(
                                        'px-3 py-1.5 rounded-md text-sm border border-border bg-background hover:bg-muted/60',
                                        saveDisabled && 'opacity-50 cursor-not-allowed hover:bg-background',
                                    )}
                                >
                                    {t('quickAdd.saveAndEdit')}
                                </button>
                            )}
                            <button
                                type="submit"
                                disabled={saveDisabled}
                                aria-busy={isSubmitting}
                                className={cn(
                                    'px-3 py-1.5 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90',
                                    saveDisabled && 'opacity-50 cursor-not-allowed hover:bg-primary',
                                )}
                            >
                                {t('common.save')}
                            </button>
                        </div>
                    </form>
                ) : (
                    <div className="flex min-h-0 flex-1 flex-col">
                        <div ref={bodyRef} data-testid="quick-add-body" className="min-h-0 flex-1 overflow-y-auto">
                            <div ref={bodyContentRef} data-testid="quick-add-body-content" className="flow-root">
                                {sharedCaptureControls}
                                <div className="px-4 py-4 space-y-4">
                                    <div className="flex flex-col items-center justify-center gap-3">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (recordingBusy) return;
                                                if (isRecording) {
                                                    void stopRecording({ saveTask: true });
                                                } else {
                                                    void startRecording();
                                                }
                                            }}
                                            className={cn(
                                                'h-16 w-16 rounded-full flex items-center justify-center text-sm font-medium transition-colors',
                                                isRecording ? 'bg-destructive text-destructive-foreground' : 'bg-primary text-primary-foreground',
                                                recordingBusy ? 'opacity-70 cursor-not-allowed' : 'hover:opacity-90'
                                            )}
                                            aria-label={audioButtonLabel}
                                            autoFocus
                                            aria-disabled={recordingBusy}
                                        >
                                            {audioButtonLabel}
                                        </button>
                                        <div className="text-xs text-muted-foreground" aria-live="polite">
                                            {audioStatusLabel}
                                        </div>
                                        {recordingBusy ? (
                                            <div className="text-xs text-muted-foreground text-center" aria-live="polite">
                                                {tFallback(t, 'quickAdd.audioSavingSpeechToText', 'Saving the recording and applying speech-to-text.')}
                                            </div>
                                        ) : null}
                                        {recordingError ? (
                                            <div className="text-xs text-destructive text-center">{recordingError}</div>
                                        ) : null}
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div ref={footerRef} data-testid="quick-add-footer" className="shrink-0 flex justify-end gap-2 px-4 pt-1 pb-4">
                            <button
                                type="button"
                                onClick={handleClose}
                                disabled={recordingBusy || isSubmitting}
                                aria-busy={recordingBusy || isSubmitting}
                                className={cn(
                                    'px-3 py-1.5 rounded-md text-sm bg-muted hover:bg-muted/80',
                                    (recordingBusy || isSubmitting) && 'opacity-50 cursor-not-allowed',
                                )}
                            >
                                {t('common.cancel')}
                            </button>
                        </div>
                    </div>
                )}
        </Dialog>
        {bulkQuickAddLines ? (
            <Dialog
                onClose={() => {
                    if (isSubmitting) return;
                    setBulkQuickAddLines(null);
                    setBulkQuickAddError(null);
                }}
                labelledBy="quick-add-bulk-title"
                placement="top"
                overlayClassName="z-[60] pt-[22vh]"
                panelClassName="max-h-[70vh]"
            >
                <DialogBody className="p-4">
                    <h4 id="quick-add-bulk-title" className="text-sm font-semibold">
                        {bulkConfirmTitle}
                    </h4>
                    <p className="mt-1 text-xs text-muted-foreground">
                        {tFallback(t, 'quickAdd.bulkConfirmBody', 'Blank lines will be skipped. Each line uses Quick Add syntax.')}
                    </p>
                    <div className="mt-3 max-h-48 overflow-auto rounded-md border border-border bg-card text-sm">
                        {bulkPreviewLines.map((line, index) => (
                            <div key={`${index}:${line}`} className="border-b border-border px-3 py-2 last:border-b-0">
                                {line}
                            </div>
                        ))}
                        {bulkMoreCount > 0 ? (
                            <div className="px-3 py-2 text-xs text-muted-foreground">
                                {tFallback(t, 'quickAdd.bulkMoreLines', '+{{count}} more')
                                    .replace('{{count}}', String(bulkMoreCount))}
                            </div>
                        ) : null}
                    </div>
                    {bulkQuickAddError ? (
                        <p className="mt-2 text-xs text-destructive">{bulkQuickAddError}</p>
                    ) : null}
                    <div className="mt-4 flex justify-end gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                setBulkQuickAddLines(null);
                                setBulkQuickAddError(null);
                            }}
                            disabled={isSubmitting}
                            className={cn(
                                'px-3 py-1.5 rounded-md text-sm bg-muted hover:bg-muted/80',
                                isSubmitting && 'opacity-50 cursor-not-allowed',
                            )}
                        >
                            {t('common.cancel')}
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                void confirmBulkQuickAdd({ asOneTask: true });
                            }}
                            disabled={isSubmitting}
                            className={cn(
                                'px-3 py-1.5 rounded-md text-sm bg-muted hover:bg-muted/80',
                                isSubmitting && 'opacity-50 cursor-not-allowed',
                            )}
                        >
                            {tFallback(t, 'quickAdd.bulkConfirmOneTask', 'Create as one task')}
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                void confirmBulkQuickAdd();
                            }}
                            disabled={isSubmitting}
                            aria-busy={isSubmitting}
                            className={cn(
                                'px-3 py-1.5 rounded-md text-sm bg-primary text-primary-foreground hover:bg-primary/90',
                                isSubmitting && 'opacity-50 cursor-not-allowed hover:bg-primary',
                            )}
                        >
                            {tFallback(t, 'quickAdd.bulkConfirmCreate', 'Create tasks')}
                        </button>
                    </div>
                </DialogBody>
            </Dialog>
        ) : null}
        </>
    );
}
