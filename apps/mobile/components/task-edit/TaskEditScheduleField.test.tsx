import React, { type ComponentProps } from 'react';
import { Platform, Text, TextInput, TouchableOpacity } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureDateFormatting, useTaskStore, type Task } from '@mindwtr/core';
import { createTaskDraft, type TaskDraft } from '@mindwtr/core/task-draft';

import { CalendarDays } from 'lucide-react-native';

import { FieldHeading } from './FieldHeading';
import { TaskEditScheduleField } from './TaskEditScheduleField';

vi.mock('@react-native-community/datetimepicker', () => ({
    default: (props: Record<string, unknown>) => React.createElement('DateTimePicker', props),
}));

const styles = {
    formGroup: {},
    label: {},
    statusContainer: {},
    statusChip: {},
    statusText: {},
    dateRow: {},
    dateBtn: {},
    dateIssueText: {},
    flex1: {},
    clearDateBtn: {},
    clearDateText: {},
    pickerToolbar: {},
    pickerSpacer: {},
    pickerDone: {},
    pickerDoneText: {},
    customRow: {},
    modalLabel: {},
    customInput: {},
    weekdayRow: {},
    weekdayButton: {},
    weekdayButtonText: {},
};

const tc = {
    cardBg: '#111',
    border: '#333',
    filterBg: '#222',
    inputBg: '#111',
    secondaryText: '#aaa',
    text: '#fff',
    tint: '#3b82f6',
    onTint: '#102030',
    warning: '#f59e0b',
};

const t = (key: string) => ({
    'common.clear': 'Clear',
    'common.notSet': 'Not set',
    'common.done': 'Done',
    'taskEdit.dueDateLabel': 'Due Date',
    'taskEdit.startDateLabel': 'Start Date',
    'taskEdit.suppressMindwtrReminders': 'Skip reminders',
    'taskEdit.suppressMindwtrRemindersHint': 'Skip start and due reminders for this task. It still appears in Focus and your lists.',
    'taskEdit.repeatReminderLabel': 'Repeat reminder',
    'taskEdit.repeatReminderOff': 'Off',
    'taskEdit.repeatReminderEveryMinutes': 'Every {count} min',
    'taskEdit.repeatReminderMinutesShort': '{count} min',
    'task.dateIssue.startAfterDue': 'Starts after due date',
    'taskEdit.recurrenceLabel': 'Recurrence',
    'recurrence.none': 'None',
    'recurrence.weekly': 'Weekly',
    'recurrence.monthly': 'Monthly',
    'recurrence.yearly': 'Yearly',
    'recurrence.repeatEvery': 'Repeat every',
    'recurrence.weekUnit': 'week(s)',
    'recurrence.monthUnit': 'month(s)',
    'recurrence.yearUnit': 'year(s)',
    'recurrence.endsLabel': 'Ends',
    'recurrence.endsNever': 'Never',
    'recurrence.endsOnDate': 'On date',
    'recurrence.endsAfterCount': 'After',
}[key] ?? key);

const originalPlatformOS = Platform.OS;
const task: Task = {
    id: 'task-1',
    title: 'Task',
    status: 'next',
    tags: [],
    contexts: [],
    createdAt: '2026-04-01T00:00:00.000Z',
    updatedAt: '2026-04-01T00:00:00.000Z',
};
const makeDraft = (overrides: Partial<Task> = {}) => createTaskDraft({ ...task, ...overrides });

afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalPlatformOS, configurable: true });
    configureDateFormatting({ language: 'en', dateFormat: 'system', timeFormat: 'system', systemLocale: 'en-US' });
});

describe('TaskEditScheduleField', () => {
    it('renders an unset due date as a field heading above a Not set box, like Start date (#1451)', () => {
        const setShowDatePicker = vi.fn();

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({}),
                    fieldId: 'dueDate',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value || 'Not set',
                    getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: '',
                    recurrenceRuleValue: '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField: vi.fn(),
                    setShowDatePicker,
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const heading = tree.root.findByType(FieldHeading);
        expect(heading.props.label).toBe('Due Date');
        expect(heading.props.icon).toBe(CalendarDays);
        const valueBox = tree.root.findByProps({ accessibilityLabel: 'Due Date: Not set' });
        expect(valueBox.props.accessibilityRole).toBe('button');
        expect(valueBox.findByType(Text).props.children).toBe('Not set');

        act(() => {
            valueBox.props.onPress();
        });

        expect(setShowDatePicker).toHaveBeenCalledWith('due');
    });

    it('renders due-date suggestions whether or not the due picker is open', () => {
        let hiddenTree!: renderer.ReactTestRenderer;
        act(() => {
            hiddenTree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({}),
                    fieldId: 'dueDate',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? 'Not set',
                    getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: '',
                    recurrenceRuleValue: '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField: vi.fn(),
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });


        expect(hiddenTree.root.findAllByProps({ testID: 'quick-date-chips-row' }).length).toBeGreaterThan(0);

        let activeTree!: renderer.ReactTestRenderer;
        act(() => {
            activeTree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({}),
                    fieldId: 'dueDate',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? 'Not set',
                    getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: '',
                    recurrenceRuleValue: '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField: vi.fn(),
                    setShowDatePicker: vi.fn(),
                    showDatePicker: 'due',
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        expect(activeTree.root.findAllByProps({ testID: 'quick-date-chips-row' }).length).toBeGreaterThan(0);
    });

    it('formats start dates with the configured app date and time format', () => {
        configureDateFormatting({ language: 'en', dateFormat: 'ymd', timeFormat: '24h', systemLocale: 'en-US' });

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({ startTime: '2026-04-28T09:20:00' }),
                    fieldId: 'startTime',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: '',
                    recurrenceRuleValue: '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField: vi.fn(),
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const textValues = tree.root.findAllByType(Text).map((node) => node.props.children);
        expect(textValues).toContain('2026-04-28 09:20');
    });

    it('shows a date-coherence note for start dates after due dates', () => {
        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({ startTime: '2026-04-25', dueDate: '2026-04-24' }),
                    fieldId: 'startTime',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-25T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: '',
                    recurrenceRuleValue: '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField: vi.fn(),
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const textValues = tree.root.findAllByType(Text).map((node) => node.props.children);
        expect(textValues).toContain('Starts after due date');
    });

    it('shows the calendar reminder handoff once on the due-date field for explicit reminder times', () => {
        const setDraftField = vi.fn();

        let dateOnlyTree!: renderer.ReactTestRenderer;
        act(() => {
            dateOnlyTree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({ dueDate: '2026-04-28' }),
                    fieldId: 'dueDate',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: '',
                    recurrenceRuleValue: '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField,
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        expect(dateOnlyTree.root.findAllByProps({ accessibilityRole: 'radio' })).toHaveLength(0);

        let startFieldTree!: renderer.ReactTestRenderer;
        act(() => {
            startFieldTree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({ startTime: '2026-04-28T09:20:00' }),
                    fieldId: 'startTime',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: '',
                    recurrenceRuleValue: '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField,
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        expect(startFieldTree.root.findAllByProps({ accessibilityRole: 'radio' })).toHaveLength(0);

        let timedTree!: renderer.ReactTestRenderer;
        act(() => {
            timedTree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({ dueDate: '2026-04-28T09:20:00' }),
                    fieldId: 'dueDate',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: '',
                    recurrenceRuleValue: '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField,
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const options = timedTree.root.findAllByType(TouchableOpacity).filter((option) => option.props.accessibilityRole === 'radio');
        expect(options.map((option) => option.props.accessibilityLabel)).toEqual(['Use default (Send)', 'Send', 'Skip', 'Start only', 'Due only']);
        expect(options.map((option) => option.props.accessibilityState.checked)).toEqual([false, true, false, false, false]);
        const handoffSwitch = options[2];

        act(() => {
            handoffSwitch.props.onPress();
        });

        expect(setDraftField).toHaveBeenCalledWith('reminderPolicy', 'skip');

        const previousSettings = useTaskStore.getState().settings;
        act(() => { useTaskStore.setState({ settings: { ...previousSettings, taskReminderDefault: 'skip', notificationsEnabled: false } }); });
        const originalProps = timedTree.root.findByType(TaskEditScheduleField).props as ComponentProps<typeof TaskEditScheduleField>;
        act(() => { timedTree.update(<TaskEditScheduleField {...originalProps} draft={makeDraft({
            dueDate: '2026-04-28T09:20:00', reminderPolicy: 'inherit', repeatReminderMinutes: 15,
        })} />); });
        const inheritedOptions = timedTree.root.findAllByType(TouchableOpacity).filter((option) => option.props.accessibilityRole === 'radio');
        expect(inheritedOptions[0].props.accessibilityLabel).toBe('Use default (Skip)');
        expect(inheritedOptions[0].props.accessibilityState.checked).toBe(true);
        const texts = timedTree.root.findAllByType(Text).map((node) => String(node.props.children));
        expect(texts.some((text) => text.includes('turned off in Notifications'))).toBe(true);
        expect(texts.some((text) => text.includes('explicit time'))).toBe(true);
        expect(timedTree.root.findAllByType(TouchableOpacity).some((node) => String(node.props.accessibilityLabel).startsWith('Repeat reminder:'))).toBe(false);
        act(() => { useTaskStore.setState({ settings: previousSettings }); timedTree.unmount(); });
    });

    it.each(['start', 'due'] as const)('renders only selected %s reminder controls without clearing hidden values', (reminderPolicy) => {
        const setDraftField = vi.fn();
        const draft = makeDraft({ startTime: '2026-04-28T08:00:00', dueDate: '2026-04-28T09:20:00',
            reminderPolicy, suppressMindwtrReminders: true, startReminderLeadMinutes: 15,
            dueReminderLeadMinutes: 30, repeatReminderMinutes: 10 });
        const props = {
            customWeekdays: [], dailyInterval: 1, draft, fieldId: 'dueDate',
            formatDate: (value?: string) => value ?? '', formatDueDate: (value?: string) => value ?? '',
            getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'), monthlyPattern: 'date',
            onDateChange: vi.fn(), openCustomRecurrence: vi.fn(), pendingDueDate: null, pendingStartDate: null,
            recurrenceOptions: [], recurrenceRRuleValue: '', recurrenceRuleValue: '', recurrenceStrategyValue: 'strict',
            recurrenceWeekdayButtons: [], setCustomWeekdays: vi.fn(), setDraftField,
            setShowDatePicker: vi.fn(), showDatePicker: null, styles, t, task: null, tc,
        } as any;
        let tree!: renderer.ReactTestRenderer;
        act(() => { tree = renderer.create(<TaskEditScheduleField {...props} />); });
        const selected = tree.root.findByProps({ accessibilityRole: 'radio', accessibilityLabel: reminderPolicy === 'start' ? 'Start only' : 'Due only' });
        expect(selected.props.accessibilityState.checked).toBe(true);
        expect(tree.root.findAllByType(TouchableOpacity).filter((node) => node.props.accessibilityLabel === 'Advance reminder: 30 min before')).toHaveLength(reminderPolicy === 'due' ? 1 : 0);
        expect(tree.root.findAllByType(TouchableOpacity).filter((node) => node.props.accessibilityLabel === 'Repeat reminder: Every 10 min')).toHaveLength(0);
        expect(tree.root.findAllByType(Text).some((node) => String(node.props.children).includes('or its advance time instead'))).toBe(true);
        act(() => { tree.update(<TaskEditScheduleField {...props} fieldId="startTime" />); });
        expect(tree.root.findAllByType(TouchableOpacity).filter((node) => node.props.accessibilityLabel === 'Before start: 15 min before')).toHaveLength(reminderPolicy === 'start' ? 1 : 0);
        expect(setDraftField).not.toHaveBeenCalled();
        expect(draft.startReminderLeadMinutes).toBe(15);
        expect(draft.dueReminderLeadMinutes).toBe(30);
        expect(draft.repeatReminderMinutes).toBe(10);
        act(() => { tree.update(<TaskEditScheduleField {...props} draft={{ ...draft, reminderPolicy: 'send' }} />); });
        expect(tree.root.findAllByType(TouchableOpacity).filter((node) => node.props.accessibilityLabel === 'Advance reminder: 30 min before')).toHaveLength(1);
        expect(tree.root.findAllByType(TouchableOpacity).filter((node) => node.props.accessibilityLabel === 'Repeat reminder: Every 10 min')).toHaveLength(1);
        act(() => { tree.unmount(); });
    });

    it.each(['repeat', 'advance', 'start advance'] as const)('collapses %s reminder options until the compact row is pressed', (kind) => {
        const setDraftField = vi.fn();

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft(kind === 'start advance' ? { startTime: '2026-04-28T09:20:00' } : { dueDate: '2026-04-28T09:20:00' }),
                    fieldId: kind === 'start advance' ? 'startTime' : 'dueDate',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: '',
                    recurrenceRuleValue: '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField,
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const label = kind === 'repeat' ? 'Repeat reminder' : kind === 'start advance' ? 'Before start' : 'Advance reminder';
        const optionLabel = kind === 'repeat' ? '5 min' : '5 min before';
        const collapsedRow = tree.root.findByProps({ accessibilityLabel: `${label}: Off` });
        expect(collapsedRow.props.accessibilityRole).toBe('button');
        expect(tree.root.findAllByProps({ accessibilityLabel: optionLabel })).toHaveLength(0);

        act(() => {
            collapsedRow.props.onPress();
        });

        const fiveMinuteOption = tree.root.findByProps({ accessibilityLabel: optionLabel });
        act(() => {
            fiveMinuteOption.props.onPress();
        });

        expect(setDraftField).toHaveBeenCalledWith(kind === 'repeat' ? 'repeatReminderMinutes' : kind === 'start advance' ? 'startReminderLeadMinutes' : 'dueReminderLeadMinutes', 5);
        if (kind === 'advance') {
            act(() => { tree.root.findByProps({ accessibilityLabel: `${label}: Off` }).props.onPress(); });
            act(() => { tree.root.findByProps({ accessibilityRole: 'radio', accessibilityLabel: 'Off' }).props.onPress(); });
            expect(setDraftField).toHaveBeenCalledWith('dueReminderLeadMinutes', 0);
            const props = tree.root.findByType(TaskEditScheduleField).props as ComponentProps<typeof TaskEditScheduleField>;
            setDraftField.mockClear();
            act(() => { tree.update(<TaskEditScheduleField {...props} draft={makeDraft({ dueDate: '2026-04-28', dueReminderLeadMinutes: 30 })} />); });
            const inactive = tree.root.findByProps({ accessibilityLabel: `${label}: 30 min before` });
            expect(inactive.props.disabled).toBe(true);
            expect(setDraftField).not.toHaveBeenCalled();
        }
        if (kind === 'start advance') {
            const props = tree.root.findByType(TaskEditScheduleField).props as ComponentProps<typeof TaskEditScheduleField>;
            act(() => { tree.update(<TaskEditScheduleField {...props} draft={makeDraft({ startTime: '2026-04-28', startReminderLeadMinutes: 30 })} />); });
            expect(tree.root.findAllByProps({ accessibilityLabel: 'Before start: 30 min before' })).toHaveLength(0);
            expect(setDraftField).toHaveBeenCalledTimes(1);
        }
        act(() => { tree.unmount(); });
    });

    it.each(['due', 'due-time', 'start', 'start-time', 'review', 'review-time', 'recurrence-end'])('renders the iOS %s picker with a calendar for dates and a wheel for times', (pickerMode) => {
        Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({ dueDate: '2026-04-28T09:20:00' }),
                    fieldId: pickerMode.startsWith('start') ? 'startTime' : pickerMode.startsWith('review') ? 'reviewAt' : pickerMode === 'recurrence-end' ? 'recurrence' : 'dueDate',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [],
                    recurrenceRRuleValue: pickerMode === 'recurrence-end' ? 'FREQ=DAILY;UNTIL=20260428' : '',
                    recurrenceRuleValue: pickerMode === 'recurrence-end' ? 'daily' : '',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField: vi.fn(),
                    setShowDatePicker: vi.fn(),
                    showDatePicker: pickerMode,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const picker = tree.root.findByType('DateTimePicker' as any);
        expect(picker.props.mode).toBe(pickerMode.endsWith('-time') ? 'time' : 'date');
        expect(picker.props.display).toBe(pickerMode.endsWith('-time') ? 'spinner' : 'inline');
        expect(picker.props.textColor).toBe(tc.text);
    });

    it('lets a daily recurrence interval be cleared before entering a new digit', () => {
        const setDraftField = vi.fn();
        const dailyProps = {
            customWeekdays: [],
            dailyInterval: 1,
            draft: makeDraft({}),
            fieldId: 'recurrence',
            formatDate: (value?: string) => value ?? '',
            formatDueDate: (value?: string) => value ?? '',
            getSafePickerDateValue: () => new Date('2026-04-01T00:00:00.000Z'),
            monthlyPattern: 'date',
            onDateChange: vi.fn(),
            openCustomRecurrence: vi.fn(),
            pendingDueDate: null,
            pendingStartDate: null,
            recurrenceOptions: [
                { value: '', label: 'None' },
                { value: 'daily', label: 'Daily' },
            ],
            recurrenceRRuleValue: 'FREQ=DAILY',
            recurrenceRuleValue: 'daily',
            recurrenceStrategyValue: 'strict',
            recurrenceWeekdayButtons: [],
            setCustomWeekdays: vi.fn(),
            setDraftField,
            setShowDatePicker: vi.fn(),
            showDatePicker: null,
            styles,
            t,
            task: null,
            tc,
        } as any;

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...dailyProps} />
            );
        });

        const findIntervalInput = () => tree.root
            .findAllByType(TextInput)
            .find((node) => node.props.accessibilityHint === 'recurrence.dayUnit');

        act(() => {
            findIntervalInput()?.props.onChangeText('');
        });
        expect(findIntervalInput()?.props.value).toBe('');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=DAILY');

        act(() => {
            findIntervalInput()?.props.onChangeText('3');
        });
        expect(findIntervalInput()?.props.value).toBe('3');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=DAILY;INTERVAL=3');

        setDraftField.mockClear();
        act(() => {
            findIntervalInput()?.props.onChangeText('');
        });
        expect(findIntervalInput()?.props.value).toBe('');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=DAILY');

        act(() => {
            findIntervalInput()?.props.onBlur();
        });
        expect(findIntervalInput()?.props.value).toBe('1');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=DAILY');

        setDraftField.mockClear();
        act(() => {
            findIntervalInput()?.props.onChangeText('0');
        });
        expect(findIntervalInput()?.props.value).toBe('0');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=DAILY');

        act(() => {
            findIntervalInput()?.props.onBlur();
        });
        expect(findIntervalInput()?.props.value).toBe('1');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=DAILY');

        act(() => {
            findIntervalInput()?.props.onChangeText('');
            tree.update(
                <TaskEditScheduleField
                    {...dailyProps}
                    dailyInterval={4}
                    recurrenceRRuleValue="FREQ=DAILY;INTERVAL=4"
                />
            );
        });
        expect(findIntervalInput()?.props.value).toBe('4');

        act(() => {
            tree.unmount();
            tree = renderer.create(
                <TaskEditScheduleField
                    {...dailyProps}
                    dailyInterval={4}
                    recurrenceRRuleValue="FREQ=DAILY;INTERVAL=4"
                />
            );
        });
        expect(findIntervalInput()?.props.value).toBe('4');
    });

    it('updates monthly recurrence intervals without changing the monthly pattern', () => {
        const setDraftField = vi.fn();

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({}),
                    fieldId: 'recurrence',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-01T00:00:00.000Z'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [
                        { value: '', label: 'None' },
                        { value: 'monthly', label: 'Monthly' },
                    ],
                    recurrenceRRuleValue: 'FREQ=MONTHLY;BYMONTHDAY=15',
                    recurrenceRuleValue: 'monthly',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField,
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const intervalInput = tree.root
            .findAllByType(TextInput)
            .find((node) => node.props.accessibilityHint === 'month(s)');

        act(() => {
            intervalInput?.props.onChangeText('');
        });
        expect(intervalInput?.props.value).toBe('');
        expect(setDraftField).toHaveBeenCalledWith(
            'recurrenceRRule',
            'FREQ=MONTHLY;BYMONTHDAY=15',
        );

        act(() => {
            intervalInput?.props.onChangeText('3');
        });

        expect(intervalInput?.props.value).toBe('3');

        expect(setDraftField).toHaveBeenCalledWith('recurrence', 'monthly');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceStrategy', 'strict');
        expect(setDraftField).toHaveBeenCalledWith(
            'recurrenceRRule',
            'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15',
        );
    });

    it('updates weekly recurrence intervals without dropping selected weekdays', () => {
        const setDraftField = vi.fn();

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: ['TU'],
                    dailyInterval: 1,
                    draft: makeDraft({
                        recurrence: {
                            rule: 'weekly',
                            strategy: 'strict',
                            byDay: ['TU'],
                            rrule: 'FREQ=WEEKLY;BYDAY=TU;WKST=SU;X-CUSTOM=keep',
                        },
                    }),
                    fieldId: 'recurrence',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-01T00:00:00.000Z'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [
                        { value: '', label: 'None' },
                        { value: 'weekly', label: 'Weekly' },
                    ],
                    recurrenceRRuleValue: 'FREQ=WEEKLY;BYDAY=TU;WKST=SU;X-CUSTOM=keep',
                    recurrenceRuleValue: 'weekly',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [{ key: 'TU', label: 'T' }],
                    setCustomWeekdays: vi.fn(),
                    setDraftField,
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const intervalInput = tree.root
            .findAllByType(TextInput)
            .find((node) => node.props.accessibilityHint === 'week(s)');

        expect(intervalInput?.props.value).toBe('1');

        act(() => {
            intervalInput?.props.onChangeText('');
        });
        expect(intervalInput?.props.value).toBe('');
        expect(setDraftField).toHaveBeenCalledWith(
            'recurrenceRRule',
            'FREQ=WEEKLY;BYDAY=TU;WKST=SU;X-CUSTOM=keep',
        );

        act(() => {
            intervalInput?.props.onChangeText('3');
        });
        expect(intervalInput?.props.value).toBe('3');
        expect(setDraftField).toHaveBeenCalledWith(
            'recurrenceRRule',
            'FREQ=WEEKLY;INTERVAL=3;BYDAY=TU;WKST=SU;X-CUSTOM=keep',
        );

        act(() => {
            intervalInput?.props.onChangeText('78');
        });

        expect(setDraftField).toHaveBeenCalledWith('recurrence', 'weekly');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceStrategy', 'strict');
        expect(setDraftField).toHaveBeenCalledWith(
            'recurrenceRRule',
            'FREQ=WEEKLY;INTERVAL=78;BYDAY=TU;WKST=SU;X-CUSTOM=keep',
        );
    });

    it('uses the primary selection color for selected weekly recurrence weekdays', () => {
        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: ['TU'],
                    dailyInterval: 1,
                    draft: makeDraft({
                        recurrence: {
                            rule: 'weekly',
                            strategy: 'strict',
                            byDay: ['TU'],
                            rrule: 'FREQ=WEEKLY;BYDAY=TU',
                        },
                    }),
                    fieldId: 'recurrence',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-01T00:00:00.000Z'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [
                        { value: '', label: 'None' },
                        { value: 'weekly', label: 'Weekly' },
                    ],
                    recurrenceRRuleValue: 'FREQ=WEEKLY;BYDAY=TU',
                    recurrenceRuleValue: 'weekly',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [
                        { key: 'TU', label: 'T' },
                        { key: 'WE', label: 'W' },
                    ],
                    setCustomWeekdays: vi.fn(),
                    setDraftField: vi.fn(),
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const selectedButton = tree.root
            .findAllByType(TouchableOpacity)
            .find((node) => node.findAllByType(Text).some((textNode) => textNode.props.children === 'T'));
        const selectedRecurrenceText = tree.root
            .findAllByType(Text)
            .find((node) => node.props.children === 'Weekly');

        expect(selectedButton?.props.style).toEqual(expect.arrayContaining([
            expect.objectContaining({
                backgroundColor: tc.tint,
                borderColor: tc.tint,
            }),
        ]));
        expect(selectedRecurrenceText?.props.style).toEqual(expect.arrayContaining([
            expect.objectContaining({ color: tc.onTint }),
        ]));
    });

    it('updates yearly recurrence intervals', () => {
        const setDraftField = vi.fn();

        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(
                <TaskEditScheduleField {...({
                    customWeekdays: [],
                    dailyInterval: 1,
                    draft: makeDraft({
                        recurrence: {
                            rule: 'yearly',
                            strategy: 'strict',
                            rrule: 'FREQ=YEARLY',
                        },
                    }),
                    fieldId: 'recurrence',
                    formatDate: (value?: string) => value ?? '',
                    formatDueDate: (value?: string) => value ?? '',
                    getSafePickerDateValue: () => new Date('2026-04-01T00:00:00.000Z'),
                    monthlyPattern: 'date',
                    onDateChange: vi.fn(),
                    openCustomRecurrence: vi.fn(),
                    pendingDueDate: null,
                    pendingStartDate: null,
                    recurrenceOptions: [
                        { value: '', label: 'None' },
                        { value: 'yearly', label: 'Yearly' },
                    ],
                    recurrenceRRuleValue: 'FREQ=YEARLY',
                    recurrenceRuleValue: 'yearly',
                    recurrenceStrategyValue: 'strict',
                    recurrenceWeekdayButtons: [],
                    setCustomWeekdays: vi.fn(),
                    setDraftField,
                    setShowDatePicker: vi.fn(),
                    showDatePicker: null,
                    styles,
                    t,
                    task: null,
                    tc,
                } as any)}
                />
            );
        });

        const intervalInput = tree.root
            .findAllByType(TextInput)
            .find((node) => node.props.accessibilityHint === 'year(s)');

        expect(intervalInput?.props.value).toBe('1');

        act(() => {
            intervalInput?.props.onChangeText('');
        });
        expect(intervalInput?.props.value).toBe('');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=YEARLY');

        act(() => {
            intervalInput?.props.onChangeText('2');
        });

        expect(intervalInput?.props.value).toBe('2');
        expect(setDraftField).toHaveBeenCalledWith('recurrence', 'yearly');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceStrategy', 'strict');
        expect(setDraftField).toHaveBeenCalledWith('recurrenceRRule', 'FREQ=YEARLY;INTERVAL=2');
    });

    it.each([
        ['startTime', { startTime: '2026-04-28' }, 'Clear Start Date'],
        ['dueDate', { dueDate: '2026-04-28' }, 'Clear Due Date'],
        ['reviewAt', { reviewAt: '2026-04-28' }, 'Clear taskEdit.reviewDateLabel'],
    ] as const)('names the field on the %s clear button for screen readers, as native does', (fieldId, dates, label) => {
        const props = {
            customWeekdays: [], dailyInterval: 1, draft: makeDraft(dates), fieldId,
            formatDate: (value?: string) => value ?? '', formatDueDate: (value?: string) => value ?? '',
            getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'), monthlyPattern: 'date', onDateChange: vi.fn(),
            openCustomRecurrence: vi.fn(), pendingDueDate: null, pendingStartDate: null, recurrenceOptions: [],
            recurrenceRRuleValue: '', recurrenceRuleValue: '', recurrenceStrategyValue: 'strict', recurrenceWeekdayButtons: [],
            setCustomWeekdays: vi.fn(), setDraftField: vi.fn(), setShowDatePicker: vi.fn(), showDatePicker: null, styles, t, task: null, tc,
        } as unknown as ComponentProps<typeof TaskEditScheduleField>;
        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(<TaskEditScheduleField {...props} />);
        });
        expect(tree.root.findByProps({ accessibilityLabel: label }).props.accessibilityRole).toBe('button');
    });

    it('turns the due-date time and clear chips into labelled icon buttons', () => {
        const props = {
            customWeekdays: [],
            dailyInterval: 1,
            draft: makeDraft({ dueDate: '2026-04-28' }),
            fieldId: 'dueDate' as const,
            formatDate: (value?: string) => value ?? '',
            formatDueDate: (value?: string) => value ?? '',
            getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
            monthlyPattern: 'date',
            onDateChange: vi.fn(),
            openCustomRecurrence: vi.fn(),
            pendingDueDate: null,
            pendingStartDate: null,
            recurrenceOptions: [],
            recurrenceRRuleValue: '',
            recurrenceRuleValue: '',
            recurrenceStrategyValue: 'strict',
            recurrenceWeekdayButtons: [],
            setCustomWeekdays: vi.fn(),
            setDraftField: vi.fn(),
            setShowDatePicker: vi.fn(),
            showDatePicker: null,
            styles,
            t,
            task: null,
            tc,
        } as unknown as ComponentProps<typeof TaskEditScheduleField>;
        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(<TaskEditScheduleField {...props} />);
        });

        const timeChip = tree.root.findByProps({ accessibilityLabel: 'Add time' });
        expect(timeChip.props.accessibilityRole).toBe('button');
        expect(timeChip.findAllByType(Text)).toHaveLength(0);
        expect(timeChip.findAll((node) => node.props?.size === 14).length).toBeGreaterThan(0);

        const clearChip = tree.root.findByProps({ accessibilityLabel: 'Clear Due Date' });
        expect(clearChip.props.accessibilityRole).toBe('button');
        expect(clearChip.findAll((node) => node.props?.size === 14).length).toBeGreaterThan(0);
    });

    it('offers Add time on a set review date, shows the time once set, and Date only drops it (#1465)', () => {
        const setDraftField = vi.fn();
        const setShowDatePicker = vi.fn();
        const props = {
            customWeekdays: [],
            dailyInterval: 1,
            draft: makeDraft({ reviewAt: '2026-04-28' }),
            fieldId: 'reviewAt' as const,
            formatDate: (value?: string) => value ?? '',
            formatDueDate: (value?: string) => value ?? '',
            getSafePickerDateValue: () => new Date('2026-04-28T09:20:00'),
            monthlyPattern: 'date',
            onDateChange: vi.fn(),
            openCustomRecurrence: vi.fn(),
            pendingDueDate: null,
            pendingStartDate: null,
            recurrenceOptions: [],
            recurrenceRRuleValue: '',
            recurrenceRuleValue: '',
            recurrenceStrategyValue: 'strict',
            recurrenceWeekdayButtons: [],
            setCustomWeekdays: vi.fn(),
            setDraftField,
            setShowDatePicker,
            showDatePicker: null,
            styles,
            t,
            task: null,
            tc,
        } as unknown as ComponentProps<typeof TaskEditScheduleField>;
        let tree!: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(<TaskEditScheduleField {...props} />);
        });

        const addTime = tree.root.findByProps({ accessibilityLabel: 'Add time' });
        act(() => { addTime.props.onPress(); });
        expect(setShowDatePicker).toHaveBeenCalledWith('review-time');

        act(() => { tree.update(<TaskEditScheduleField {...props} draft={makeDraft({ reviewAt: '2026-04-28T14:30' })} />); });
        expect(tree.root.findAllByProps({ accessibilityLabel: 'Add time' })).toHaveLength(0);
        expect(tree.root.findByProps({ accessibilityLabel: 'task.aria.reviewTime: 14:30' }).props.accessibilityRole).toBe('button');
        const dateOnly = tree.root.findAllByType(TouchableOpacity).find((node) => node.findAllByType(Text).some((text) => text.props.children === 'taskEdit.dateOnly'))!;
        act(() => { dateOnly.props.onPress(); });
        expect(setDraftField).toHaveBeenCalledWith('reviewAt', '2026-04-28');
        act(() => { tree.unmount(); });
    });
});


describe('RN recurrence calendar preview parity', () => {
    const originalTZ = process.env.TZ;
    beforeAll(() => {
        process.env.TZ = 'America/New_York';
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-27T12:00:00.000Z'));
    });
    afterAll(() => {
        vi.useRealTimers();
        if (originalTZ === undefined) delete process.env.TZ; else process.env.TZ = originalTZ;
    });
    const cases: Array<{ name: string; stored: Partial<Task>; edited?: Partial<TaskDraft>; hint: string }> = [
    { name: 'scheduled daily', stored: { recurrence: { rule: 'daily', strategy: 'strict' } }, hint: 'Next calendar preview: Oct 2, 2026.' },
    { name: 'custom monthly', stored: { dueDate: '2026-10-13', recurrence: { rule: 'monthly', strategy: 'strict', rrule: 'FREQ=MONTHLY;BYDAY=2TU' } }, hint: 'Next calendar preview: Nov 10, 2026.' },
    { name: 'no recurrence', stored: {}, hint: '' },
    { name: 'exhausted count', stored: { recurrence: { rule: 'daily', strategy: 'strict', count: 3, completedOccurrences: 2 } }, hint: '' },
    { name: 'exhausted until', stored: { recurrence: { rule: 'daily', strategy: 'strict', until: '2026-10-01' } }, hint: '' },
    { name: 'preview toggle off', stored: { recurrence: { rule: 'daily', strategy: 'strict' }, showFutureRecurrence: false }, hint: 'Next calendar preview: Oct 2, 2026.' },
    { name: 'cleared draft date', stored: { recurrence: { rule: 'daily', strategy: 'strict' } }, edited: { dueDate: '' }, hint: 'Next calendar preview: Sep 28, 2026.' },
    { name: 'stored completion progress', stored: { recurrence: { rule: 'daily', strategy: 'strict', count: 3, completedOccurrences: 1 } }, hint: 'Next calendar preview: Oct 2, 2026.' },
    { name: 'after completion', stored: { dueDate: '2026-09-25', recurrence: { rule: 'daily', strategy: 'fluid' } }, hint: 'Next if done today: Sep 28, 2026.' },
    { name: 'draft status done', stored: { recurrence: { rule: 'daily', strategy: 'strict' } }, edited: { status: 'done' }, hint: '' },
];
    it.each(cases)('keeps the original hint for $name', ({ stored, edited, hint }) => {
        configureDateFormatting({ language: 'en', dateFormat: 'system', timeFormat: 'system', systemLocale: 'en-US' });
        const current = { ...task, dueDate: '2026-10-01', ...stored };
        const draft = { ...createTaskDraft(current), ...edited };
        const setDraftField = vi.fn();
        const before = JSON.stringify({ current, draft });
        const props = {
            customWeekdays: [], dailyInterval: 1, draft, fieldId: 'recurrence',
            formatDate: (value?: string) => value ?? '', formatDueDate: (value?: string) => value ?? '',
            getSafePickerDateValue: () => new Date(), monthlyPattern: 'date', onDateChange: vi.fn(),
            openCustomRecurrence: vi.fn(), pendingDueDate: null, pendingStartDate: null, recurrenceOptions: [],
            recurrenceRRuleValue: draft.recurrenceRRule, recurrenceRuleValue: draft.recurrence,
            recurrenceStrategyValue: draft.recurrenceStrategy, recurrenceWeekdayButtons: [],
            setCustomWeekdays: vi.fn(), setDraftField, setShowDatePicker: vi.fn(), showDatePicker: null,
            styles, t, task: current, tc,
        } as unknown as ComponentProps<typeof TaskEditScheduleField>;
        let tree!: renderer.ReactTestRenderer;
        act(() => { tree = renderer.create(<TaskEditScheduleField {...props} />); });
        const hints = tree.root.findAllByType(Text)
            .map((node) => [node.props.children].flat().join('').match(/Next (?:calendar preview|if done today):.*$/)?.[0])
            .filter(Boolean);
        expect(hints).toEqual(hint ? [hint] : []);
        expect(setDraftField).not.toHaveBeenCalled();
        expect(JSON.stringify({ current, draft })).toBe(before);
        act(() => tree.unmount());
    });
});
