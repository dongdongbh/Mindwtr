import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { consoleLogger, flushPendingSave, NO_FOCUS_WIDGET_FILTER, resetForTests, setFocusWidgetFilter, setLogger, setStorageAdapter, useTaskStore, type LogPayload } from '@mindwtr/core';
import { createWidgetPublisher, type WidgetBridge } from './host-widgets';


const bridge = (stale = false) => {
    const calls = { builds: 0, published: [] as string[] };
    const value: WidgetBridge = {

        ready: () => { calls.builds += 1; return true; },
        inputs: () => ({ systemColorScheme: 'light', systemLocale: 'en-US', listSelections: [], stale }),
        publish: (payload) => { calls.published.push(payload); },
        storedLanguage: () => 'en',
        active: () => false,
    };
    return { value, calls };
};

describe('native Android widget publisher on leaving the app', () => {
    afterEach(() => resetForTests());

    it('builds nothing when no store change waits and the last publication reached the widgets', () => {
        resetForTests();
        const { value, calls } = bridge();
        const widgets = createWidgetPublisher(value);
        expect(widgets.publish()).toBe(true);
        const built = calls.builds;

        expect(widgets.flush()).toBe(false);
        expect(calls.builds).toBe(built);
        expect(calls.published).toHaveLength(1);
    });

    it('publishes a waiting store change at once', () => {
        resetForTests();
        const { value, calls } = bridge();
        const widgets = createWidgetPublisher(value);
        widgets.publish();
        useTaskStore.setState({ lastDataChangeAt: Date.now() + 1, tasks: [], _allTasks: [{
            id: 't-1', title: 'Changed', status: 'next', tags: [], contexts: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        }] } as never);

        expect(widgets.flush()).toBe(true);
        expect(calls.published).toHaveLength(2);
        expect(calls.published[1]).toContain('Changed');
    });

    it('publishes a waiting Focus filter change, which only arms the timer', () => {
        resetForTests();
        const { value, calls } = bridge();
        const widgets = createWidgetPublisher(value);
        widgets.publish();
        widgets.focusFilter({ criteria: { priority: ['high'] }, sortBy: 'default', sortOrder: null });

        expect(widgets.flush()).toBe(true);
        expect(calls.builds).toBe(2);
    });

    it('orders the Focus widget by My order of the saved filter that Focus shows', () => {
        resetForTests();
        const now = new Date().toISOString();
        const task = (id: string) => ({ id, title: `Task ${id}`, status: 'next', tags: [], contexts: [], createdAt: now, updatedAt: now });
        const tasks = [task('alpha'), task('beta'), task('gamma')];
        useTaskStore.setState({
            lastDataChangeAt: Date.now(), tasks, _allTasks: tasks,
            settings: { savedFilters: [
                { id: 'desk', name: 'Desk', view: 'focus', criteria: {}, createdAt: now, updatedAt: now },
                { id: 'task-order:desk', name: 'Desk (order)', view: 'taskOrder', criteria: {}, active: true, taskKeys: ['gamma', 'alpha', 'beta'], createdAt: now, updatedAt: now },
            ] },
        } as never);
        const { value, calls } = bridge();
        const widgets = createWidgetPublisher(value);
        widgets.focusFilter({ criteria: {}, sortBy: 'manual', sortOrder: null, savedFilterId: 'desk' });
        widgets.publish();
        const published = calls.published.at(-1)!;
        const places = ['Task gamma', 'Task alpha', 'Task beta'].map((title) => published.indexOf(title));
        expect(places.every((place) => place >= 0)).toBe(true);
        expect(places).toEqual([...places].sort((left, right) => left - right));
    });

    it('sends the last publication again when Kotlin says it never reached the widgets', () => {
        resetForTests();
        const healthy = bridge();
        const widgets = createWidgetPublisher(healthy.value);
        widgets.publish();
        healthy.value.inputs = () => ({ systemColorScheme: 'light', systemLocale: 'en-US', listSelections: [], stale: true });

        expect(widgets.flush()).toBe(true);
        expect(healthy.calls.published).toHaveLength(2);
    });
});

describe('native Android widget publisher and the widget chooser', () => {
    afterEach(() => resetForTests());

    it('builds a list the chooser picked at the next publication, with no store change', () => {
        resetForTests();
        const now = new Date().toISOString();
        useTaskStore.setState({ _allTasks: [{ id: 't-desk', title: 'Desk', status: 'next', tags: [], contexts: ['@desk'], createdAt: now, updatedAt: now }] } as never);
        const { value, calls } = bridge();
        const widgets = createWidgetPublisher(value);
        widgets.publish();
        const first = JSON.parse(calls.published[0]);

        expect(first.contexts.map((option: { id: string }) => option.id)).toEqual(['context:@desk']);
        expect(first.lists['context:@desk']).toBeUndefined();

        value.inputs = () => ({ systemColorScheme: 'light', systemLocale: 'en-US', listSelections: ['context:@desk'] });
        expect(widgets.publish()).toBe(true);
        const next = JSON.parse(calls.published[1]);
        expect(next.lists['context:@desk'].items.map((item: { id: string }) => item.id)).toEqual(['t-desk']);
    });
});


describe('native Android widget publisher with nothing changed', () => {
    afterEach(() => { setSystemTime(); resetForTests(); });

    it('builds nothing again for the same store, device inputs and minute', () => {
        resetForTests();
        setSystemTime(new Date('2026-10-26T10:00:05Z'));
        const { value, calls } = bridge();
        const widgets = createWidgetPublisher(value);
        expect(widgets.publish()).toBe(true);
        const built = calls.builds;

        expect(widgets.publish()).toBe(false);
        expect(calls.builds).toBe(built);
        expect(calls.published).toHaveLength(1);
    });

    it('builds again in a new minute, when the device inputs change, and when the last one never reached the widgets', () => {
        resetForTests();
        setSystemTime(new Date('2026-10-26T10:00:05Z'));
        const { value, calls } = bridge();
        const widgets = createWidgetPublisher(value);
        widgets.publish();
        setSystemTime(new Date('2026-10-26T10:01:05Z'));
        widgets.publish();
        expect(calls.builds).toBe(2);
        value.inputs = () => ({ systemColorScheme: 'dark', systemLocale: 'en-US', listSelections: [], stale: false });
        widgets.publish();
        expect(calls.builds).toBe(3);
        value.inputs = () => ({ systemColorScheme: 'dark', systemLocale: 'en-US', listSelections: [], stale: true });
        expect(widgets.publish()).toBe(true);
        expect(calls.builds).toBe(4);
    });
});


describe('native Android widget publisher and the Focus widget\'s available actions', () => {
    afterEach(() => { setLogger(consoleLogger); resetForTests(); });

    it('logs RN\'s Focus widget availability line only when a placed Focus widget adds the section', () => {
        resetForTests();

        setFocusWidgetFilter(NO_FOCUS_WIDGET_FILTER);
        const now = new Date().toISOString();
        const day = new Date(Date.now() - 2 * 86_400_000);
        const started = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
        useTaskStore.setState({ _allTasks: [{ id: 't-start', title: 'Started', status: 'next', tags: [], contexts: [], startTime: started,
            createdAt: now, updatedAt: now }] } as never);
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        const available = () => lines.filter((line) => line.message === 'Focus widget available actions published');

        const plain = bridge();
        createWidgetPublisher(plain.value).publish();
        expect(available()).toEqual([]);

        const { value } = bridge();
        value.inputs = () => ({ systemColorScheme: 'light', systemLocale: 'en-US', listSelections: ['focus:available'] });
        createWidgetPublisher(value).publish();
        expect(available()).toEqual([expect.objectContaining({ scope: 'widget', force: true,
            context: { platform: 'android', count: 1, totalItems: 1 } })]);
    });
});

describe('native Android widget publisher and App Lock', () => {
    afterEach(() => { setLogger(consoleLogger); resetForTests(); });

    const now = new Date().toISOString();
    const seedPrivateLibrary = (mobileAppLockEnabled: boolean) => useTaskStore.setState({
        _allTasks: [{ id: 'id-private-task', title: 'Title private', description: 'Note private', status: 'next', tags: ['#tagprivate'],
            contexts: ['@contextprivate'], projectId: 'id-private-project', isFocusedToday: true, createdAt: now, updatedAt: now }],
        _allProjects: [{ id: 'id-private-project', title: 'Project private', status: 'active', color: '#111111', order: 0, tagIds: [], createdAt: now, updatedAt: now }],
        _allSections: [{ id: 'id-private-section', projectId: 'id-private-project', title: 'Section private', order: 0, createdAt: now, updatedAt: now }],
        _allAreas: [{ id: 'id-private-area', name: 'Area private', color: '#111111', order: 0, createdAt: now, updatedAt: now }],
        settings: {
            theme: 'dark', security: { mobileAppLockEnabled },
            gtd: { quickCaptureDefaultAreaId: 'id-private-area' },
            taxonomy: { contexts: ['@savedcontextprivate'], tags: ['#savedtagprivate'] },
            savedFilters: [{ id: 'id-private-filter', name: 'Filter private', view: 'focus', criteria: {}, createdAt: now, updatedAt: now }],
        },
    } as never);
    const widgetOnPrivateLists = () => {
        const host = bridge();
        host.value.inputs = () => ({ systemColorScheme: 'light', systemLocale: 'en-US',
            listSelections: ['context:@contextprivate', 'tag:#tagprivate', 'filter:id-private-filter', 'project:id-private-project'] });
        return host;
    };

    it('publishes nothing from the library while App Lock is on, and says that Mindwtr is locked', () => {
        resetForTests();
        seedPrivateLibrary(false);
        const open = widgetOnPrivateLists();
        createWidgetPublisher(open.value).publish();
        expect(open.calls.published[0]).toContain('Title private');

        seedPrivateLibrary(true);
        const locked = widgetOnPrivateLists();
        const lines: LogPayload[] = [];
        setLogger((payload) => { lines.push(payload); });
        createWidgetPublisher(locked.value).publish();
        expect(locked.calls.published).toHaveLength(1);
        expect(locked.calls.published[0].toLowerCase()).not.toContain('private');
        expect(JSON.parse(locked.calls.published[0])).toMatchObject({
            appLocked: true, headerTitle: 'Mindwtr', emptyMessage: 'Mindwtr is locked', items: [], sections: [], lists: {}, savedFilters: [], inboxCount: 0,
            palette: JSON.parse(open.calls.published[0]).palette,
        });
        expect(lines.map((line) => line.context?.releaseCheck)).toContain('v1.4.2/android-app-lock-withdraw');
    });

    it('replaces the tasks that an earlier version left in the widget store at the first publication after the update', async () => {
        resetForTests();
        seedPrivateLibrary(false);
        const earlier = widgetOnPrivateLists();
        createWidgetPublisher(earlier.value).publish();
        const { _allTasks: tasks, _allProjects: projects, _allSections: sections, _allAreas: areas, settings } = useTaskStore.getState();
        let widgetStore = earlier.calls.published[0];
        expect(widgetStore).toContain('Title private');

        resetForTests();
        setStorageAdapter({
            getData: async () => ({ tasks, projects, sections, areas, settings: { ...settings, security: { mobileAppLockEnabled: true } } }),
            saveData: async () => undefined,
        });
        const { value } = widgetOnPrivateLists();
        value.publish = (payload) => { widgetStore = payload; };
        const widgets = createWidgetPublisher(value);
        await useTaskStore.getState().fetchData({ throwOnError: true });
        expect(widgets.publish()).toBe(true);
        expect(widgetStore.toLowerCase()).not.toContain('private');
        expect(JSON.parse(widgetStore)).toMatchObject({ appLocked: true, items: [] });
        await flushPendingSave();
    });

    it('replaces the published tasks right after App Lock is turned on in the open app, and brings them back after it is turned off', async () => {
        resetForTests();
        seedPrivateLibrary(false);
        const { value, calls } = widgetOnPrivateLists();
        value.active = () => true;
        createWidgetPublisher(value).publish();
        seedPrivateLibrary(true);
        await Bun.sleep(1_050);
        expect(calls.published).toHaveLength(2);
        expect(calls.published[1].toLowerCase()).not.toContain('private');
        seedPrivateLibrary(false);
        await Bun.sleep(1_050);
        expect(calls.published).toHaveLength(3);
        expect(calls.published[2]).toContain('Title private');
    });
});
