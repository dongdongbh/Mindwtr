import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import * as core from '@mindwtr/core';
import { useTaskStore, type Attachment, type Task } from '@mindwtr/core';
import { readFile } from '@tauri-apps/plugin-fs';
import { processAudioCapture, resolveSpeechCapture } from '../../lib/speech-to-text';
import { holdSyncSave } from '../../test/hold-sync-save';
import { LanguageProvider } from '../../contexts/language-context';
import { TaskAttachmentOverlays } from './TaskAttachmentOverlays';
import addedFileAttachmentFields from '../../../../../packages/core/src/__fixtures__/added-file-attachment-fields.json';
import { useTaskItemAttachments } from './useTaskItemAttachments';
import { useUiStore } from '../../store/ui-store';
import { openAttachmentTarget } from '../../lib/open-attachment-target';

const openMock = vi.fn();
const invokeMock = vi.fn();
const mkdirMock = vi.fn();
const writeFileMock = vi.fn();
const removeMock = vi.fn();

vi.mock('@tauri-apps/api/path', () => ({
    dataDir: vi.fn(async () => '/data'),
    join: vi.fn(async (...parts: string[]) => parts.join('/')),
}));

vi.mock('@tauri-apps/api/core', () => ({
    invoke: (...args: unknown[]) => invokeMock(...args),
    convertFileSrc: (path: string) => `asset://${path}`,
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
    BaseDirectory: { Data: 1 },
    readFile: vi.fn(),
    readTextFile: vi.fn(),
    exists: vi.fn(async () => true),
    mkdir: (...args: unknown[]) => mkdirMock(...args),
    writeFile: (...args: unknown[]) => writeFileMock(...args),
    remove: (...args: unknown[]) => removeMock(...args),
}));


vi.mock('../../lib/app-lock', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../lib/app-lock')>()),
    withMindwtrDialog: <T,>(run: () => Promise<T>) => run(),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
    open: (...args: unknown[]) => openMock(...args),
}));

vi.mock('../../lib/runtime', () => ({
    isTauriRuntime: () => true,
}));

const logWarnMock = vi.fn();
const logInfoMock = vi.fn();
vi.mock('../../lib/app-log', () => ({
    logInfo: (...args: unknown[]) => logInfoMock(...args),
    logWarn: (...args: unknown[]) => logWarnMock(...args),
}));

vi.mock('../../lib/ai-config', () => ({
    loadAIKey: vi.fn(async () => ''),
}));

vi.mock('../../lib/speech-to-text', () => ({
    processAudioCapture: vi.fn(),
    resolveSpeechCapture: vi.fn(async () => ({ ready: false, reason: 'disabled', config: { provider: 'gemini', model: '' } })),
}));

vi.mock('../../lib/open-attachment-target', () => ({
    openAttachmentTarget: vi.fn(async () => undefined),
}));

const task = {
    id: 'task-1',
    title: 'Task',
    status: 'inbox',
    attachments: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
} as unknown as Task;

const t = (key: string) => key === 'attachments.invalidLinkLine' ? 'Line {{line}}: invalid link.' : key;

describe('useTaskItemAttachments addFileAttachment', () => {
    beforeEach(() => {
        openMock.mockReset();
        invokeMock.mockReset();
        mkdirMock.mockClear();
        writeFileMock.mockClear();
    });

    it('copies the picked file into app storage and attaches the managed copy', async () => {
        openMock.mockResolvedValue('C:\\docs\\notes.txt');
        invokeMock.mockResolvedValue({ uri: '/data/mindwtr/attachments/id-1.txt', size: 1024 });

        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addFileAttachment();
        });

        expect(invokeMock).toHaveBeenCalledWith('import_attachment_file', expect.objectContaining({
            path: 'C:\\docs\\notes.txt',
            fileName: expect.stringMatching(/\.txt$/),
            maxBytes: expect.any(Number),
        }));
        expect(result.current.attachmentError).toBeNull();
        expect(result.current.editAttachments).toHaveLength(1);
        expect(result.current.editAttachments[0]).toMatchObject({
            kind: 'file',
            title: 'notes.txt',
            uri: '/data/mindwtr/attachments/id-1.txt',
            size: 1024,
            localStatus: 'available',
        });
        expect(Object.keys(result.current.editAttachments[0]).sort()).toEqual(addedFileAttachmentFields);
    });

    it('rejects the file and shows an error when the picked file cannot be read', async () => {
        openMock.mockResolvedValue('R:\\notes.txt');
        invokeMock.mockRejectedValue('File does not exist or cannot be accessed.');

        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addFileAttachment();
        });

        expect(result.current.editAttachments).toHaveLength(0);
        expect(result.current.attachmentError).toBe('attachments.fileNotReadable');
    });

    it('shows the size error when the picked file exceeds the limit', async () => {
        openMock.mockResolvedValue('C:\\docs\\huge.iso');
        invokeMock.mockRejectedValue(new Error('file_too_large'));

        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addFileAttachment();
        });

        expect(result.current.editAttachments).toHaveLength(0);
        expect(result.current.attachmentError).toBe('attachments.fileTooLarge');
    });
});

describe('useTaskItemAttachments addFolderLinkAttachment', () => {
    beforeEach(() => {
        openMock.mockReset();
        invokeMock.mockReset();
        vi.mocked(openAttachmentTarget).mockClear();
    });

    it('stores the picked folder as a plain link and asks the native side to remember access', async () => {
        openMock.mockResolvedValue('/Users/dd/Projects/Alpha');
        invokeMock.mockResolvedValue(true);

        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addFolderLinkAttachment();
        });

        expect(openMock).toHaveBeenCalledWith(expect.objectContaining({ directory: true, multiple: false }));
        expect(result.current.editAttachments).toHaveLength(1);
        const [attachment] = result.current.editAttachments;
        expect(attachment).toMatchObject({
            kind: 'link',
            title: 'Alpha',
            uri: '/Users/dd/Projects/Alpha',
            mimeType: 'inode/directory',
        });

        expect(attachment.cloudKey).toBeUndefined();
        expect(attachment.localStatus).toBeUndefined();
        expect(invokeMock).toHaveBeenCalledWith('remember_link_folder_access', {
            attachmentId: attachment.id,
            path: '/Users/dd/Projects/Alpha',
        });
        expect(invokeMock).not.toHaveBeenCalledWith('import_attachment_file', expect.anything());

        act(() => {
            result.current.openAttachment(attachment);
        });


        expect(openAttachmentTarget).toHaveBeenCalledWith('/Users/dd/Projects/Alpha', attachment.id);
    });

    it('keeps the link when the native side cannot remember access', async () => {
        openMock.mockResolvedValue('C:\\Work\\Client');
        invokeMock.mockRejectedValue(new Error('boom'));

        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addFolderLinkAttachment();
        });

        expect(result.current.editAttachments).toHaveLength(1);
        expect(result.current.editAttachments[0]).toMatchObject({ kind: 'link', title: 'Client', uri: 'C:\\Work\\Client' });
        expect(result.current.attachmentError).toBeNull();
    });

    it('adds nothing when the picker is cancelled', async () => {
        openMock.mockResolvedValue(null);

        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addFolderLinkAttachment();
        });

        expect(result.current.editAttachments).toHaveLength(0);
        expect(invokeMock).not.toHaveBeenCalled();
    });
});

describe('useTaskItemAttachments addDroppedFileAttachments', () => {
    beforeEach(() => {
        openMock.mockReset();
        invokeMock.mockReset();
        mkdirMock.mockClear();
        writeFileMock.mockClear();


        invokeMock.mockRejectedValue(new Error('get_managed_data_dir not supported'));
    });

    it('writes a dropped file into the managed attachments dir and appends an attachment', async () => {
        const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });

        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addDroppedFileAttachments([file]);
        });

        expect(mkdirMock).toHaveBeenCalledWith('/data/mindwtr/attachments', { recursive: true });
        expect(writeFileMock).toHaveBeenCalledWith(
            expect.stringMatching(/^\/data\/mindwtr\/attachments\/.+\.txt$/),
            expect.any(Uint8Array),
        );
        expect(result.current.attachmentError).toBeNull();
        expect(result.current.editAttachments).toHaveLength(1);
        expect(result.current.editAttachments[0]).toMatchObject({
            kind: 'file',
            title: 'notes.txt',
            size: file.size,
            localStatus: 'available',
            mimeType: 'text/plain',
        });
    });

    it('rejects an oversized dropped file before reading its bytes', async () => {
        const hugeFile = new File(['x'], 'huge.bin');
        Object.defineProperty(hugeFile, 'size', { value: 50 * 1024 * 1024 + 1 });

        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addDroppedFileAttachments([hugeFile]);
        });

        expect(writeFileMock).not.toHaveBeenCalled();
        expect(result.current.editAttachments).toHaveLength(0);
        expect(result.current.attachmentError).toBe('attachments.fileTooLarge');
    });
});

describe('useTaskItemAttachments audio transcription', () => {
    const initialTaskState = useTaskStore.getState();
    afterEach(() => {
        act(() => useTaskStore.setState(initialTaskState, true));
    });

    it('adds spoken tags to the tags a sync save published while the transcription ran', async () => {
        const stored = { ...task, tags: ['#a'], contexts: [], rev: 1 } as Task;
        act(() => useTaskStore.setState({ _allTasks: [stored], tasks: [stored] }));
        vi.mocked(readFile).mockResolvedValue(new Uint8Array([1]));
        vi.mocked(resolveSpeechCapture).mockResolvedValueOnce({ ready: true, config: { provider: 'gemini', model: '' } } as never);
        let transcribe!: (value: unknown) => void;
        vi.mocked(processAudioCapture).mockReturnValueOnce(new Promise((resolve) => { transcribe = resolve; }) as never);
        const audio = { id: 'audio-1', kind: 'file', title: 'memo.wav', uri: '/data/mindwtr/audio/memo.wav', mimeType: 'audio/wav', createdAt: stored.createdAt, updatedAt: stored.updatedAt } as Attachment;
        const { result } = renderHook(() => useTaskItemAttachments({ task: stored, t }));
        act(() => result.current.openAttachment(audio));

        let retried!: Promise<void>;
        act(() => { retried = result.current.retryAudioTranscription(); });
        await waitFor(() => expect(processAudioCapture).toHaveBeenCalled());
        const finish = holdSyncSave(() => useTaskStore.setState({ _allTasks: [{ ...stored, rev: 3, tags: ['#a', '#remote'] }] }));
        transcribe({ transcript: 'call mom', tags: ['spoken'] });
        await new Promise((resolve) => setTimeout(resolve, 0));
        await act(async () => {
            await finish();
            await retried;
        });

        expect(useTaskStore.getState()._tasksById.get(stored.id)?.tags).toEqual(['#a', '#remote', '#spoken']);
    });

    it.each([
        { spoken: 'Garden', projectId: undefined, description: '+Garden' },
        { spoken: 'house', projectId: 'p-house', description: undefined },
    ])('joins only an existing project and keeps the unknown spoken name "$spoken" as text', async ({ spoken, projectId, description }) => {
        const stored = { ...task, tags: [], contexts: [], rev: 1 } as Task;
        const house = { id: 'p-house', title: 'House', color: '#123456', status: 'active', createdAt: stored.createdAt, updatedAt: stored.updatedAt };
        act(() => useTaskStore.setState({ _allTasks: [stored], tasks: [stored], _allProjects: [house], projects: [house] } as never));
        vi.mocked(readFile).mockResolvedValue(new Uint8Array([1]));
        vi.mocked(resolveSpeechCapture).mockResolvedValueOnce({ ready: true, config: { provider: 'gemini', model: '' } } as never);
        vi.mocked(processAudioCapture).mockResolvedValueOnce({ transcript: 'Paint the fence', title: 'Paint the fence', projectTitle: spoken } as never);
        const audio = { id: 'audio-1', kind: 'file', title: 'memo.wav', uri: '/data/mindwtr/audio/memo.wav', mimeType: 'audio/wav', createdAt: stored.createdAt, updatedAt: stored.updatedAt } as Attachment;
        const { result } = renderHook(() => useTaskItemAttachments({ task: stored, t }));
        act(() => result.current.openAttachment(audio));
        await act(async () => { await result.current.retryAudioTranscription(); });

        const saved = useTaskStore.getState()._tasksById.get(stored.id);
        expect(saved?.title).toBe('Paint the fence');
        expect(saved?.projectId).toBe(projectId);
        expect(saved?.description).toBe(description);
        expect(useTaskStore.getState()._allProjects.map((project) => project.id)).toEqual(['p-house']);
    });
});

describe('useTaskItemAttachments resetAttachmentState orphan cleanup', () => {
    beforeEach(() => {
        openMock.mockReset();
        invokeMock.mockReset();
        mkdirMock.mockClear();
        writeFileMock.mockClear();
        removeMock.mockClear();
        logInfoMock.mockClear();
        invokeMock.mockRejectedValue(new Error('get_managed_data_dir not supported'));
    });

    it('deletes the copied file when cancelling after an import', async () => {
        const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addDroppedFileAttachments([file]);
        });
        expect(result.current.editAttachments).toHaveLength(1);
        const addedUri = result.current.editAttachments[0].uri;

        await act(async () => {
            result.current.resetAttachmentState(task.attachments);
            await Promise.resolve();
        });

        expect(removeMock).toHaveBeenCalledWith(addedUri);
        expect(result.current.editAttachments).toEqual(task.attachments || []);
    });

    it('deletes a copied draft file when the editor component unmounts', async () => {
        const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });
        const { result, unmount } = renderHook(() => useTaskItemAttachments({ task, t }));
        await act(async () => {
            await result.current.addDroppedFileAttachments([file]);
        });
        const addedUri = result.current.editAttachments[0].uri;

        await act(async () => {
            unmount();
            await Promise.resolve();
        });

        expect(removeMock).toHaveBeenCalledWith(addedUri);
    });

    it('keeps a managed file that arrived from the store while retaining dictation audio', async () => {
        const initialAttachment = {
            id: 'initial-file',
            kind: 'file' as const,
            title: 'initial.txt',
            uri: '/data/mindwtr/attachments/initial-file.txt',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const storeAttachment = {
            id: 'store-file',
            kind: 'file' as const,
            title: 'store.txt',
            uri: '/data/mindwtr/attachments/store-file.txt',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const retainedAudio = {
            id: 'audio-file',
            kind: 'file' as const,
            title: 'Audio note',
            uri: '/data/mindwtr/audio/audio-file.wav',
            mimeType: 'audio/wav',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const localDraft = {
            id: 'local-draft',
            kind: 'file' as const,
            title: 'draft.txt',
            uri: '/data/mindwtr/attachments/local-draft.txt',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const taskWithAttachment = { ...task, attachments: [initialAttachment] };
        const { result, unmount } = renderHook(() => useTaskItemAttachments({ task: taskWithAttachment, t }));

        act(() => {
            result.current.appendRetainedAttachment(retainedAudio, [storeAttachment]);
        });
        act(() => {
            result.current.setEditAttachments((current) => [...current, localDraft]);
        });
        await act(async () => {
            unmount();
            await Promise.resolve();
        });

        expect(removeMock).not.toHaveBeenCalledWith(storeAttachment.uri);
        expect(removeMock).not.toHaveBeenCalledWith(initialAttachment.uri);
        expect(removeMock).toHaveBeenCalledWith(localDraft.uri);
        expect(logInfoMock).toHaveBeenCalledWith(
            'Store attachment files protected during draft settlement',
            {
                scope: 'attachment',
                extra: { releaseCheck: 'v1.3.2/dictation-store-files-protected' },
                force: true,
            },
        );
    });

    it('keeps both file generations when the store updates a baseline attachment id', async () => {
        const baselineGeneration = {
            id: 'shared-file',
            kind: 'file' as const,
            title: 'old.txt',
            uri: '/data/mindwtr/attachments/shared-file.old.txt',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const storeGeneration = {
            ...baselineGeneration,
            title: 'new.txt',
            uri: '/data/mindwtr/attachments/shared-file.new.txt',
            updatedAt: new Date().toISOString(),
        };
        const retainedAudio = {
            id: 'audio-file',
            kind: 'file' as const,
            title: 'Audio note',
            uri: '/data/mindwtr/audio/audio-file.wav',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const taskWithAttachment = { ...task, attachments: [baselineGeneration] };
        const { result, unmount } = renderHook(() => useTaskItemAttachments({ task: taskWithAttachment, t }));

        act(() => {
            result.current.appendRetainedAttachment(retainedAudio, [storeGeneration]);
        });
        await act(async () => {
            unmount();
            await Promise.resolve();
        });

        expect(removeMock).not.toHaveBeenCalledWith(baselineGeneration.uri);
        expect(removeMock).not.toHaveBeenCalledWith(storeGeneration.uri);
    });

    it('keeps the persisted managed copy after link conversion or cancellation', async () => {


        const legacy = {
            id: 'legacy-1',
            kind: 'file' as const,
            title: 'spec.docx',
            uri: '/data/mindwtr/attachments/legacy-1.docx',
            cloudKey: 'attachments/legacy-1.docx',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));


        act(() => {
            result.current.resetAttachmentState([legacy]);
        });
        act(() => {
            result.current.editLinkAttachment(legacy);
        });
        act(() => {
            result.current.handleAddLinkAttachment('D:/docs/spec.docx');
        });
        await act(async () => {
            result.current.resetAttachmentState([legacy]);
            await Promise.resolve();
        });
        expect(removeMock).not.toHaveBeenCalled();


        act(() => {
            result.current.editLinkAttachment(legacy);
        });
        act(() => {
            result.current.handleAddLinkAttachment('D:/docs/spec.docx');
        });
        const savedPointer = { ...legacy, kind: 'link' as const, uri: 'D:/docs/spec.docx' };
        await act(async () => {
            result.current.resetAttachmentState([savedPointer]);
            await Promise.resolve();
        });
        expect(removeMock).not.toHaveBeenCalled();
    });

    it('does not remove a file that was already on the task', async () => {
        const existingAttachment = {
            id: 'existing-1',
            kind: 'file' as const,
            title: 'existing.txt',
            uri: '/data/mindwtr/attachments/existing-1.txt',
            size: 10,
            localStatus: 'available' as const,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const taskWithAttachment = { ...task, attachments: [existingAttachment] };
        const { result } = renderHook(() => useTaskItemAttachments({ task: taskWithAttachment, t }));

        await act(async () => {
            result.current.resetAttachmentState(taskWithAttachment.attachments);
            await Promise.resolve();
        });

        expect(removeMock).not.toHaveBeenCalled();
        expect(result.current.editAttachments).toEqual(taskWithAttachment.attachments);
    });

    it('keeps a previously persisted file when the attachment removal becomes the new baseline', async () => {
        const existingAttachment = {
            id: 'existing-1',
            kind: 'file' as const,
            title: 'existing.txt',
            uri: '/data/mindwtr/attachments/existing-1.txt',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const taskWithAttachment = { ...task, attachments: [existingAttachment] };
        const { result } = renderHook(() => useTaskItemAttachments({ task: taskWithAttachment, t }));

        act(() => result.current.removeAttachment(existingAttachment.id));
        const deleted = result.current.editAttachments[0];
        await act(async () => {
            result.current.resetAttachmentState(taskWithAttachment.attachments);
            await Promise.resolve();
        });
        expect(removeMock).not.toHaveBeenCalled();

        act(() => result.current.removeAttachment(existingAttachment.id));
        const committedDelete = result.current.editAttachments[0];
        expect(committedDelete.deletedAt).toBeTruthy();
        await act(async () => {
            result.current.resetAttachmentState([committedDelete]);
            await Promise.resolve();
        });
        expect(removeMock).not.toHaveBeenCalled();
        expect(deleted.deletedAt).toBeTruthy();
    });

    it('reports baseline file retention after durable persistence even when the draft still shows the old generation', async () => {
        const existingAttachment = {
            id: 'existing-1',
            kind: 'file' as const,
            title: 'existing.txt',
            uri: '/data/mindwtr/attachments/existing-1.txt',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const taskWithAttachment = { ...task, attachments: [existingAttachment] };
        const { result, unmount } = renderHook(() => useTaskItemAttachments({ task: taskWithAttachment, t }));

        act(() => result.current.removeAttachment(existingAttachment.id));
        act(() => result.current.beginAttachmentSave());
        expect(logInfoMock).not.toHaveBeenCalled();

        await act(async () => {
            result.current.settlePersistedAttachmentSave([{ ...existingAttachment, uri: '/data/mindwtr/attachments/existing-1.new.txt' }]);
            unmount();
        });
        expect(removeMock).not.toHaveBeenCalled();
        expect(logInfoMock).toHaveBeenCalledWith('Persisted task attachment file retained during editor cleanup', {
            scope: 'attachment', extra: { releaseCheck: 'v1.3.10/desktop-shared-attachment' }, force: true,
        });
    });

    it.each([
        ['a live task', undefined],
        ['a task in Trash', task.updatedAt],
    ])('keeps a managed file after a saved removal when %s still references it', async (_owner, deletedAt) => {
        const attachment: Attachment = {
            id: 'source-file',
            kind: 'file',
            title: 'notes.txt',
            uri: '/data/mindwtr/attachments/source-file.txt',
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
        };
        const source = { ...task, attachments: [attachment] };
        const nextRun = { ...task, id: 'next-run-task', deletedAt, attachments: [{ ...attachment, id: 'next-run-file' }] };
        const previousTasks = useTaskStore.getState()._allTasks;
        const { result } = renderHook(() => useTaskItemAttachments({ task: source, t }));

        act(() => result.current.removeAttachment(attachment.id));
        const committedAttachments = result.current.editAttachments;
        act(() => result.current.beginAttachmentSave());
        try {
            await act(async () => {
                useTaskStore.setState({ _allTasks: [{ ...source, attachments: committedAttachments }, nextRun] });
                result.current.settlePersistedAttachmentSave(committedAttachments);
            });

            expect(removeMock).not.toHaveBeenCalled();
            expect(logInfoMock).toHaveBeenCalledWith('Persisted task attachment file retained during editor cleanup', {
                scope: 'attachment',
                extra: { releaseCheck: 'v1.3.10/desktop-shared-attachment' },
                force: true,
            });
        } finally {
            act(() => useTaskStore.setState({ _allTasks: previousTasks }));
        }
    });

    it('keeps a saved file referenced by a competing SQLite writer before the renderer learns about it', async () => {
        const attachment: Attachment = {
            id: 'durable-file', kind: 'file', title: 'Notes', uri: '/data/mindwtr/attachments/durable-file.txt',
            createdAt: task.createdAt, updatedAt: task.updatedAt,
        };
        const source = { ...task, attachments: [attachment] };
        const other = { ...task, id: 'local-api-task', attachments: [{ ...attachment, id: 'local-api-file' }] };
        const directory = mkdtempSync(join(tmpdir(), 'mindwtr-attachment-settlement-'));
        const databasePath = join(directory, 'mindwtr.sqlite');
        const sqlite: typeof import('node:sqlite') = createRequire(import.meta.url)('node:sqlite');
        const db = new sqlite.DatabaseSync(databasePath);
        const otherWriter = new sqlite.DatabaseSync(databasePath);
        const previousTasks = useTaskStore.getState()._allTasks;
        const insert = (connection: DatabaseSync, value: Task) => connection.prepare(
            'INSERT INTO tasks (id, title, status, attachments, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(value.id, value.title, value.status, JSON.stringify(value.attachments), value.createdAt, value.updatedAt);
        try {
            db.exec(core.SQLITE_BASE_SCHEMA);
            insert(db, source);
            act(() => useTaskStore.setState({ _allTasks: [source] }));
            const { result } = renderHook(() => useTaskItemAttachments({ task: source, t }));
            act(() => result.current.removeAttachment(attachment.id));
            act(() => result.current.beginAttachmentSave());
            const committedAttachments = result.current.editAttachments;
            db.prepare('UPDATE tasks SET attachments = ? WHERE id = ?').run(JSON.stringify(committedAttachments), source.id);
            insert(otherWriter, other);
            expect(db.prepare('SELECT attachments FROM tasks WHERE id = ?').get(other.id))
                .toEqual({ attachments: JSON.stringify(other.attachments) });
            await act(async () => {
                useTaskStore.setState({ _allTasks: [{ ...source, attachments: committedAttachments }] });
                result.current.settlePersistedAttachmentSave(committedAttachments);
            });

            expect(useTaskStore.getState()._tasksById.has(other.id)).toBe(false);
            expect(removeMock).not.toHaveBeenCalled();
        } finally {
            act(() => useTaskStore.setState({ _allTasks: previousTasks }));
            otherWriter.close();
            db.close();
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('preserves draft and baseline files when a submitted save never becomes durable', async () => {
        const existingAttachment = {
            id: 'existing-1',
            kind: 'file' as const,
            title: 'existing.txt',
            uri: '/data/mindwtr/attachments/existing-1.txt',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const taskWithAttachment = { ...task, attachments: [existingAttachment] };
        const { result, unmount } = renderHook(() => useTaskItemAttachments({ task: taskWithAttachment, t }));

        act(() => result.current.removeAttachment(existingAttachment.id));
        const optimisticDelete = result.current.editAttachments[0];
        act(() => result.current.beginAttachmentSave());
        act(() => result.current.resetAttachmentState([optimisticDelete]));
        await act(async () => {
            unmount();
            await Promise.resolve();
        });

        expect(removeMock).not.toHaveBeenCalled();
    });

    it('never removes an orphaned file in a sibling directory that merely shares the managed dir prefix', async () => {


        const siblingAttachment = {
            id: 'sibling-1',
            kind: 'file' as const,
            title: 'x.pdf',
            uri: '/data/mindwtr/attachments-old/x.pdf',
            size: 10,
            localStatus: 'available' as const,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        act(() => {


            result.current.setEditAttachments([siblingAttachment]);
        });

        await act(async () => {
            result.current.resetAttachmentState(task.attachments);
            await Promise.resolve();
        });

        expect(removeMock).not.toHaveBeenCalled();
    });

    it('never removes a managed-directory file owned by another attachment id', async () => {
        const mismatchedAttachment = {
            id: 'draft-1',
            kind: 'file' as const,
            title: 'notes.txt',
            uri: '/data/mindwtr/attachments/other-id.txt',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        act(() => {
            result.current.setEditAttachments([mismatchedAttachment]);
        });

        await act(async () => {
            result.current.resetAttachmentState(task.attachments);
            await Promise.resolve();
        });

        expect(removeMock).not.toHaveBeenCalled();
    });

    it('never removes a link attachment added in the session', async () => {
        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));

        act(() => {
            result.current.addLinkAttachment();
        });
        act(() => {
            result.current.handleAddLinkAttachment('https://example.com');
        });
        expect(result.current.editAttachments).toHaveLength(1);
        expect(result.current.editAttachments[0]).toMatchObject({ kind: 'link' });

        await act(async () => {
            result.current.resetAttachmentState(task.attachments);
            await Promise.resolve();
        });

        expect(result.current.editAttachments).toHaveLength(0);
        expect(removeMock).not.toHaveBeenCalled();
    });

    it('looks up an unnamed link only after the attachment save and leaves an identical explicit label alone', async () => {
        const enrich = vi.spyOn(core, 'enrichAttachmentLinkTitle').mockResolvedValue(false);
        try {
            const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
            act(() => result.current.addLinkAttachment());
            act(() => { result.current.handleAddLinkAttachment('https://example.org\n\nexample.org | https://example.org'); });
            const [unnamed, named] = result.current.editAttachments;
            expect(unnamed.title).toBe(named.title);
            expect(enrich).not.toHaveBeenCalled();

            act(() => result.current.settlePersistedAttachmentSave([unnamed, named]));
            await waitFor(() => expect(enrich).toHaveBeenCalledExactlyOnceWith(
                { kind: 'task', id: task.id },
                unnamed,
                expect.any(Function),
            ));
        } finally {
            enrich.mockRestore();
        }
    });

    it('keeps a local file path added through the link prompt a pointer', async () => {


        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));

        act(() => {
            result.current.addLinkAttachment();
        });
        act(() => {
            result.current.handleAddLinkAttachment('/home/demo/spec.pdf');
        });

        expect(result.current.editAttachments[0]).toMatchObject({
            kind: 'link',
            title: 'spec.pdf',
            uri: '/home/demo/spec.pdf',
        });
        expect(invokeMock).not.toHaveBeenCalledWith('import_attachment_file', expect.anything());
        expect(writeFileMock).not.toHaveBeenCalled();
    });

    it('converts a pre-fix file-kind link back to a pointer via edit', () => {


        const legacy = {
            id: 'legacy-1',
            kind: 'file',
            title: 'spec.docx',
            uri: 'D:/docs/spec.docx',
            cloudKey: 'attachments/legacy-1.docx',
            fileHash: 'abc123',
            localStatus: 'available',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        } as Attachment;
        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));

        act(() => {
            result.current.resetAttachmentState([legacy]);
        });
        act(() => {
            result.current.editLinkAttachment(legacy);
        });
        expect(result.current.showLinkPrompt).toBe(true);
        act(() => {
            result.current.handleAddLinkAttachment('D:/docs/spec.docx');
        });

        const converted = result.current.editAttachments[0];
        expect(converted).toMatchObject({
            id: 'legacy-1',
            kind: 'link',
            uri: 'D:/docs/spec.docx',
        });
        expect(converted.cloudKey).toBeUndefined();
        expect(converted.fileHash).toBeUndefined();
        expect(converted.localStatus).toBeUndefined();
    });
});


function OverlaysHarness({ openTarget }: { openTarget?: Attachment }) {
    const attachments = useTaskItemAttachments({ task, t });
    return (
        <LanguageProvider>
            <button type="button" onClick={attachments.addLinkAttachment}>add-link</button>
            <button type="button" onClick={attachments.addObsidianNoteAttachment}>add-obsidian</button>
            {openTarget && (
                <button type="button" onClick={() => attachments.openAttachment(openTarget)}>open-attachment</button>
            )}
            <ul>
                {attachments.editAttachments.map((attachment) => (
                    <li key={attachment.id}>{attachment.uri}</li>
                ))}
            </ul>
            <TaskAttachmentOverlays attachments={attachments} t={t} />
        </LanguageProvider>
    );
}

describe('TaskAttachmentOverlays', () => {
    it('adds an UpNote Markdown link through the real prompt without opening it', () => {
        vi.mocked(openAttachmentTarget).mockClear();
        const uri = 'upnote://x-callback-url/openNote?noteId=Note%2FCase%2520&new_window=true';
        render(<OverlaysHarness />);
        fireEvent.click(screen.getByText('add-link'));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: `[Note](${uri})` } });
        expect(screen.getByText('common.save')).not.toBeDisabled();
        fireEvent.click(screen.getByText('common.save'));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByText(uri)).toBeTruthy();
        expect(openAttachmentTarget).not.toHaveBeenCalled();
    });

    it('adds the typed link through the hook when the link prompt is confirmed', () => {
        render(<OverlaysHarness />);

        fireEvent.click(screen.getByText('add-link'));
        expect(screen.getByRole('dialog', { name: 'attachments.addLink' })).toBeTruthy();

        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'https://example.com\nhttps://mindwtr.app' } });
        fireEvent.click(screen.getByText('common.save'));

        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByText('https://example.com')).toBeTruthy();
        expect(screen.getByText('https://mindwtr.app')).toBeTruthy();
    });

    it('keeps the original paste and appends nothing when a later line is invalid', () => {
        render(<OverlaysHarness />);
        fireEvent.click(screen.getByText('add-link'));
        const input = screen.getByRole('textbox');
        const pasted = 'https://example.com\n\nnot a link';
        fireEvent.change(input, { target: { value: pasted } });

        expect(screen.getByRole('status')).toHaveTextContent('3');
        expect(screen.getByText('common.save')).toBeDisabled();
        expect(input).toHaveValue(pasted);
        expect(screen.queryByText('https://example.com')).toBeNull();
    });

    it('labels the prompt for the Obsidian variant', () => {
        render(<OverlaysHarness />);

        fireEvent.click(screen.getByText('add-obsidian'));

        expect(screen.getByRole('dialog', { name: 'attachments.attachObsidianNote' })).toBeTruthy();
    });

    it('shows the image viewer for an image the hook opened', () => {
        const image: Attachment = {
            id: 'image-1',
            kind: 'file',
            title: 'photo.png',
            uri: '/data/mindwtr/attachments/photo.png',
            mimeType: 'image/png',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        render(<OverlaysHarness openTarget={image} />);

        fireEvent.click(screen.getByText('open-attachment'));

        expect(screen.getByRole('dialog', { name: 'photo.png' })).toBeTruthy();
    });
});


describe('UpNote Add Link compatibility', () => {
    const uri = 'upnote://x-callback-url/openNote?noteId=Note%2FCase%2520&new_window=true';
    it.each([uri, `Note|${uri}`, `[Note](${uri})`])('stores and reloads %s without launching', async (input) => {
        vi.mocked(openAttachmentTarget).mockReset().mockResolvedValue(undefined);
        const { result, unmount } = renderHook(() => useTaskItemAttachments({ task, t }));
        act(() => result.current.addLinkAttachment());
        act(() => { expect(result.current.handleAddLinkAttachment(input)).toBe(true); });
        expect(result.current.editAttachments).toHaveLength(1);
        expect(result.current.editAttachments[0]).toMatchObject({ kind: 'link', uri });
        expect(openAttachmentTarget).not.toHaveBeenCalled();
        const saved = JSON.parse(JSON.stringify({ ...task, attachments: result.current.editAttachments })) as Task;
        unmount();
        const reloaded = renderHook(() => useTaskItemAttachments({ task: saved, t }));
        expect(reloaded.result.current.editAttachments[0].uri).toBe(uri);
        expect(openAttachmentTarget).not.toHaveBeenCalled();
        await act(async () => reloaded.result.current.openAttachment(reloaded.result.current.editAttachments[0]));
        expect(openAttachmentTarget).toHaveBeenCalledWith(uri, saved.attachments?.[0].id);
    });
    it('keeps the attachment after failed handoff and copies the original URI', async () => {
        vi.mocked(openAttachmentTarget).mockReset().mockRejectedValue(new Error(`Missing handler ${uri}`));
        useUiStore.setState({ toasts: [] });
        const copy = vi.fn(async () => undefined);
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
        const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
        act(() => result.current.addLinkAttachment());
        act(() => result.current.handleAddLinkAttachment(`Note|${uri}`));
        await act(async () => result.current.openAttachment(result.current.editAttachments[0]));
        expect(result.current.attachmentError).toContain('Make sure the app');
        expect(result.current.editAttachments[0].uri).toBe(uri);
        await act(async () => useUiStore.getState().toasts[0].action?.onClick());
        expect(copy).toHaveBeenCalledWith(uri);
        vi.mocked(openAttachmentTarget).mockReset().mockResolvedValue(undefined);
    });
});


it('discards an image import that finishes after cancelling the draft', async () => {
    invokeMock.mockRejectedValue(new Error('get_managed_data_dir not supported'));
    let finishWrite!: () => void;
    writeFileMock.mockImplementationOnce(() => new Promise<void>((resolve) => { finishWrite = resolve; }));
    const { result } = renderHook(() => useTaskItemAttachments({ task, t }));
    let importing!: Promise<Attachment[] | null>;
    await act(async () => { importing = result.current.addDroppedFileAttachments([new File(['png'], 'image.png', { type: 'image/png' })]); });
    await vi.waitFor(() => expect(finishWrite).toBeTypeOf('function'));
    expect(result.current.isImportingFiles).toBe(true);
    act(() => result.current.resetAttachmentState([]));
    let imported!: Attachment[] | null;
    await act(async () => { finishWrite(); imported = await importing; });
    expect(imported).toBeNull();
    expect(result.current.editAttachments).toEqual([]);
    expect(result.current.isImportingFiles).toBe(false);
    expect(removeMock).toHaveBeenCalledWith(expect.stringMatching(/attachments\/.+\.png$/));
});
