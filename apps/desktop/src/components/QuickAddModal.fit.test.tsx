import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useTaskStore } from '@mindwtr/core';
import { LanguageProvider } from '../contexts/language-context';
import { QuickAddModal } from './QuickAddModal';
import { useUiStore } from '../store/ui-store';

const tauriMocks = vi.hoisted(() => ({
    emitTo: vi.fn(async () => undefined),
    invoke: vi.fn<(_command?: string, _args?: Record<string, unknown>) => Promise<unknown>>(async () => false),
    listen: vi.fn(async () => () => undefined),
}));

vi.mock('@tauri-apps/api/core', () => ({
    invoke: tauriMocks.invoke,
}));

vi.mock('@tauri-apps/api/event', () => ({
    emitTo: tauriMocks.emitTo,
    listen: tauriMocks.listen,
}));

type ObserverRecord = {
    callback: ResizeObserverCallback;
    targets: Set<Element>;
};

const observerRecords: ObserverRecord[] = [];
const originalResizeObserver = globalThis.ResizeObserver;
const originalRaf = globalThis.requestAnimationFrame;
const originalCancelRaf = globalThis.cancelAnimationFrame;

class MockResizeObserver {
    private record: ObserverRecord;

    constructor(callback: ResizeObserverCallback) {
        this.record = { callback, targets: new Set() };
        observerRecords.push(this.record);
    }

    observe(target: Element) {
        this.record.targets.add(target);
    }

    unobserve(target: Element) {
        this.record.targets.delete(target);
    }

    disconnect() {
        this.record.targets.clear();
    }
}

const triggerResizeObservers = () => {
    for (const record of observerRecords) {
        if (record.targets.size === 0) continue;
        const entries = Array.from(record.targets).map((target) => ({ target }) as ResizeObserverEntry);
        record.callback(entries, {} as ResizeObserver);
    }
};

const setMeasuredHeight = (element: HTMLElement, height: number) => {
    Object.defineProperty(element, 'offsetHeight', { configurable: true, value: height });
    Object.defineProperty(element, 'scrollHeight', { configurable: true, value: height });
    element.getBoundingClientRect = () => ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 620,
        bottom: height,
        width: 620,
        height,
        toJSON: () => ({}),
    });
};

const initialTaskState = useTaskStore.getState();

describe('QuickAddModal window fit and layout', () => {
    let rafQueue: Array<{ id: number; callback: FrameRequestCallback }>;
    let nextRafId: number;

    const flushRaf = () => {
        const pending = rafQueue;
        rafQueue = [];
        for (const item of pending) {
            item.callback(performance.now());
        }
    };

    beforeEach(() => {
        observerRecords.length = 0;
        rafQueue = [];
        nextRafId = 1;
        vi.clearAllMocks();
        globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
        globalThis.requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
            const id = nextRafId++;
            rafQueue.push({ id, callback });
            return id;
        });
        globalThis.cancelAnimationFrame = vi.fn((id: number) => {
            rafQueue = rafQueue.filter((item) => item.id !== id);
        });
        (window as typeof window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
        act(() => {
            useTaskStore.setState(initialTaskState, true);
            useTaskStore.setState((state) => ({
                ...state,
                _allProjects: [],
                _allAreas: [],
                settings: {
                    ...state.settings,
                    gtd: {
                        ...(state.settings?.gtd ?? {}),
                        defaultCaptureMethod: 'text',
                    },
                },
            }));
            useUiStore.setState({
                editingTaskId: null,
                projectView: { selectedProjectId: null },
            });
        });
    });

    afterEach(() => {
        delete (window as typeof window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
        globalThis.ResizeObserver = originalResizeObserver;
        globalThis.requestAnimationFrame = originalRaf;
        globalThis.cancelAnimationFrame = originalCancelRaf;
    });

    it.each([true, false])('keeps footer outside the scroll body and last in DOM order (standaloneWindow=%s)', async (standaloneWindow) => {
        render(
            <LanguageProvider>
                <QuickAddModal standaloneWindow={standaloneWindow} />
            </LanguageProvider>
        );
        await act(async () => {
            window.dispatchEvent(new CustomEvent('mindwtr:quick-add'));
        });

        const header = screen.getByTestId('quick-add-header');
        const body = screen.getByTestId('quick-add-body');
        const footer = screen.getByTestId('quick-add-footer');

        expect(header.className).toContain('shrink-0');
        expect(body.className).toContain('min-h-0');
        expect(body.className).toContain('flex-1');
        expect(body.className).toContain('overflow-y-auto');
        expect(footer.className).toContain('shrink-0');
        expect(body.contains(footer)).toBe(false);
        expect(body.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(footer).toContainElement(screen.getByRole('button', { name: /save$/i }));
        expect(footer).toContainElement(screen.getByRole('button', { name: /cancel/i }));
        expect(footer).toContainElement(screen.getByRole('button', { name: /import \.txt/i }));
    });

    it('fits standalone window on show, expands on syntax help, shrinks on collapse, and throttles small deltas', async () => {
        render(
            <LanguageProvider>
                <QuickAddModal standaloneWindow />
            </LanguageProvider>
        );
        await act(async () => {
            window.dispatchEvent(new CustomEvent('mindwtr:quick-add'));
        });

        const header = screen.getByTestId('quick-add-header');
        const bodyContent = screen.getByTestId('quick-add-body-content');
        const footer = screen.getByTestId('quick-add-footer');

        setMeasuredHeight(header, 48);
        setMeasuredHeight(bodyContent, 220);
        setMeasuredHeight(footer, 56);

        await act(async () => {
            flushRaf();
        });

        const fitCalls = () => tauriMocks.invoke.mock.calls.filter(([cmd]) => cmd === 'fit_quick_add_window');
        expect(fitCalls()).toEqual([['fit_quick_add_window', { height: 324 }]]);

        setMeasuredHeight(bodyContent, 221);
        await act(async () => {
            triggerResizeObservers();
            triggerResizeObservers();
            flushRaf();
        });
        expect(fitCalls()).toEqual([['fit_quick_add_window', { height: 324 }]]);

        const details = screen.getByText(/quick add syntax help/i).closest('details') as HTMLDetailsElement;
        expect(details).toBeTruthy();
        details.open = true;
        setMeasuredHeight(bodyContent, 360);
        await act(async () => {
            fireEvent(details, new Event('toggle'));
            triggerResizeObservers();
            flushRaf();
        });
        expect(fitCalls()).toEqual([
            ['fit_quick_add_window', { height: 324 }],
            ['fit_quick_add_window', { height: 464 }],
        ]);

        details.open = false;
        setMeasuredHeight(bodyContent, 220);
        await act(async () => {
            fireEvent(details, new Event('toggle'));
            triggerResizeObservers();
            flushRaf();
        });
        expect(fitCalls()).toEqual([
            ['fit_quick_add_window', { height: 324 }],
            ['fit_quick_add_window', { height: 464 }],
            ['fit_quick_add_window', { height: 324 }],
        ]);

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
        });
        await act(async () => {
            window.dispatchEvent(new CustomEvent('mindwtr:quick-add'));
        });
        const reopenedHeader = screen.getByTestId('quick-add-header');
        const reopenedBodyContent = screen.getByTestId('quick-add-body-content');
        const reopenedFooter = screen.getByTestId('quick-add-footer');
        setMeasuredHeight(reopenedHeader, 48);
        setMeasuredHeight(reopenedBodyContent, 220);
        setMeasuredHeight(reopenedFooter, 56);
        await act(async () => {
            flushRaf();
        });
        expect(fitCalls()).toEqual([
            ['fit_quick_add_window', { height: 324 }],
            ['fit_quick_add_window', { height: 464 }],
            ['fit_quick_add_window', { height: 324 }],
            ['fit_quick_add_window', { height: 324 }],
        ]);
    });

    it('never invokes fit_quick_add_window for the in-app modal', async () => {
        render(
            <LanguageProvider>
                <QuickAddModal />
            </LanguageProvider>
        );
        await act(async () => {
            window.dispatchEvent(new CustomEvent('mindwtr:quick-add'));
        });

        const header = screen.getByTestId('quick-add-header');
        const bodyContent = screen.getByTestId('quick-add-body-content');
        const footer = screen.getByTestId('quick-add-footer');
        setMeasuredHeight(header, 48);
        setMeasuredHeight(bodyContent, 220);
        setMeasuredHeight(footer, 56);

        await act(async () => {
            triggerResizeObservers();
            flushRaf();
        });

        const fitCalls = tauriMocks.invoke.mock.calls.filter(([cmd]) => cmd === 'fit_quick_add_window');
        expect(fitCalls).toEqual([]);
    });
});
