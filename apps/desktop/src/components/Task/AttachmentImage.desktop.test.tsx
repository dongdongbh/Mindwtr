import { act, render, renderHook, waitFor } from '@testing-library/react';
import type { Attachment, Task } from '@mindwtr/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AttachmentImage } from './AttachmentImage';
import { useTaskItemAttachments } from './useTaskItemAttachments';

const DATA_DIR = 'C:\\Users\\Alice\\AppData\\Roaming';
const fsMocks = vi.hoisted(() => ({
    BaseDirectory: { Data: 'Data' },
    exists: vi.fn(async () => true),
    readFile: vi.fn(async () => new Uint8Array([1])),
    readTextFile: vi.fn(async () => 'text'),
    remove: vi.fn(),
    stat: vi.fn(),
}));

vi.mock('../../lib/runtime', () => ({ isTauriRuntime: () => true }));
vi.mock('@tauri-apps/plugin-fs', () => fsMocks);
vi.mock('@tauri-apps/api/path', () => ({ dataDir: async () => DATA_DIR, join: async (...parts: string[]) => parts.join('\\') }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => `${DATA_DIR}\\mindwtr\\data`), convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock('../../lib/app-log', () => ({ logInfo: vi.fn(), logWarn: vi.fn() }));

const picture = (uri: string, extra: Partial<Attachment> = {}): Attachment => ({
    id: 'image-1', kind: 'file', title: 'picture', uri, mimeType: 'image/png', createdAt: '2026-12-26', updatedAt: '2026-12-26', ...extra,
});

describe('desktop previews of an address on another computer', () => {
    beforeEach(() => {
        for (const mock of [fsMocks.exists, fsMocks.readFile, fsMocks.readTextFile]) mock.mockClear();
        Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:picture'), revokeObjectURL: vi.fn() });
    });

    it.each([
        '\\\\host\\share\\x.png',
        '//host/share/x.png',
        '/\\host/share\\x.png',
        'file://host/share/x.png',
        'file:////host/share/x.png',
        'file:\\\\host\\share\\x.png',
        '\\\\?\\UNC\\host\\share\\x.png',
    ])('shows no picture and reads nothing for %s', async (uri) => {
        for (const kind of ['file', 'link'] as const) {
            const { container } = render(<AttachmentImage attachment={picture(uri, { kind })} alt="picture" />);
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
            expect(container.querySelector('img')).toBeNull();
        }
        expect(fsMocks.exists).not.toHaveBeenCalled();
        expect(fsMocks.readFile).not.toHaveBeenCalled();
    });

    it('reads a path below the data folder as a relative path, however many separators follow the folder', async () => {
        const uri = `${DATA_DIR}\\\\\\host\\share\\x.png`;
        render(<AttachmentImage attachment={picture(uri)} alt="picture" />);
        await waitFor(() => expect(fsMocks.readFile).toHaveBeenCalledWith('host/share/x.png', { baseDir: 'Data' }));

        const task = { id: 'task-1', title: 'Task', status: 'inbox', attachments: [], createdAt: '2026-12-26', updatedAt: '2026-12-26' } as unknown as Task;
        const { result } = renderHook(() => useTaskItemAttachments({ task, t: (key) => key }));
        act(() => result.current.openAttachment(picture(uri, { mimeType: 'text/plain' })));
        await waitFor(() => expect(fsMocks.readTextFile).toHaveBeenCalledWith('host/share/x.png', { baseDir: 'Data' }));
    });
});
