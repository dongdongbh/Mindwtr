import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEventHandler, KeyboardEventHandler, RefObject } from 'react';
import { QUICK_ADD_STATUS_COMMANDS, captureAutocompleteTrigger, getTaskContextMatches, resolveFeatureFlags, useTaskStore, type Area, type Project, type QuickAddStatusCommand, type TaskPriority } from '@mindwtr/core';
import { cn } from '../../lib/utils';
import { isImeComposing } from '../../lib/ime';
import {
    compareAutocompleteLabels,
    matchesAutocompleteQuery,
    normalizeAutocompleteTokens,
} from './token-autocomplete';
import { PriorityFlag } from './PriorityFlag';
import { Sparkles } from 'lucide-react';

type TriggerType = 'project' | 'context' | 'tag' | 'area' | 'person' | 'command';
type SlashCommand =
    | 'due' | 'start' | 'review' | 'remind-due' | 'remind-start' | 'note' | 'link' | 'energy' | 'priority' | 'area' | 'estimate' | 'duration'
    | QuickAddStatusCommand | '*';

interface TriggerState {
    type: TriggerType;
    start: number;
    end: number;
    query: string;
}

interface InputSelection {
    start: number;
    end: number;
}

type PendingSelectionRestore = {
    selection: InputSelection;
    expectedValue: string;
};

type ActiveTrigger = {
    text: string;
    trigger: TriggerState;
    selection: InputSelection;
};

type Option =
    | { kind: 'create'; label: string; value: string }
    | { kind: 'createPerson'; label: string; value: string }
    | { kind: 'project'; label: string; value: string; id: string }
    | { kind: 'context'; label: string; value: string }
    | { kind: 'tag'; label: string; value: string }
    | { kind: 'area'; label: string; value: string; id: string }
    | { kind: 'person'; label: string; value: string }
    | { kind: 'command'; label: string; value: string; command: SlashCommand; requiresArgument: boolean; priority?: TaskPriority };


let caretMeasureContext: CanvasRenderingContext2D | null | undefined;

const ensureCaretVisible = (input: HTMLInputElement, caret: number) => {
    if (typeof window === 'undefined') return;
    const style = window.getComputedStyle(input);
    if (style.direction === 'rtl') return;
    if (caretMeasureContext === undefined) {
        caretMeasureContext = document.createElement('canvas').getContext('2d');
    }
    const context = caretMeasureContext;
    if (!context) return;
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const caretX = context.measureText(input.value.slice(0, caret)).width;
    const paddingLeft = Number.parseFloat(style.paddingLeft) || 0;
    const paddingRight = Number.parseFloat(style.paddingRight) || 0;
    const visibleWidth = input.clientWidth - paddingLeft - paddingRight;
    if (visibleWidth <= 0) return;
    if (caretX < input.scrollLeft) {
        input.scrollLeft = Math.max(0, caretX - visibleWidth / 4);
    } else if (caretX > input.scrollLeft + visibleWidth) {
        input.scrollLeft = caretX - (visibleWidth * 3) / 4;
    }
};

export type TaskInputAcceptedSuggestion =
    | { kind: 'project'; label: string; value: string; projectId: string }
    | { kind: 'createProject'; label: string; value: string; projectId: string | null }
    | { kind: 'context'; label: string; value: string }
    | { kind: 'tag'; label: string; value: string }
    | { kind: 'area'; label: string; value: string; areaId: string }
    | { kind: 'person'; label: string; value: string }
    | { kind: 'createPerson'; label: string; value: string }
    | { kind: 'command'; label: string; value: string; command: SlashCommand };

type SuggestionResult = boolean | 'insert';

interface TaskInputProps {
    id?: string;
    value: string;
    onChange: (value: string) => void;
    projects: Project[];
    contexts: readonly string[];
    contextHistory?: readonly string[];
    areas?: Area[];
    people?: readonly string[];
    createPersonLabel?: string;
    onCreateProject?: (title: string) => Promise<string | null>;
    onAcceptSuggestion?: (suggestion: TaskInputAcceptedSuggestion) => SuggestionResult | Promise<SuggestionResult>;
    placeholder?: string;
    className?: string;
    containerClassName?: string;
    autoFocus?: boolean;
    inputRef?: RefObject<HTMLInputElement | null>;
    onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
    onPaste?: ClipboardEventHandler<HTMLInputElement>;
    dir?: 'ltr' | 'rtl';
    ariaLabel?: string;
    ariaDescribedBy?: string;
}

const SLASH_COMMANDS: Array<{
    command: SlashCommand;
    hint?: string;
    requiresArgument: boolean;
}> = [
    { command: 'due', hint: '<when>', requiresArgument: true },
    { command: 'start', hint: '<when>', requiresArgument: true },
    { command: 'review', hint: '<when>', requiresArgument: true },
    { command: 'remind-due', hint: '1d', requiresArgument: true },
    { command: 'remind-start', hint: '30m', requiresArgument: true },
    { command: 'note', hint: '<text>', requiresArgument: true },
    { command: 'link', hint: '<url>', requiresArgument: true },
    { command: 'energy', hint: '<level>', requiresArgument: true },
    { command: 'priority', hint: '<level>', requiresArgument: true },
    { command: 'estimate', hint: '<duration>', requiresArgument: true },
    { command: 'duration', hint: '<duration>', requiresArgument: true },
    { command: 'area', hint: '<name>', requiresArgument: true },
    ...QUICK_ADD_STATUS_COMMANDS.map((command) => ({ command, requiresArgument: false })),
    { command: '*', requiresArgument: false },
];


const ENERGY_LEVEL_VALUES = ['low', 'medium', 'high'];
const PRIORITY_VALUES: TaskPriority[] = ['low', 'medium', 'high', 'urgent'];

function getSlashCommandOptions(query: string, prioritiesEnabled: boolean, timeEstimatesEnabled: boolean): Option[] {
    const separatorIndex = query.indexOf(':');
    const rawCommandQuery = (separatorIndex >= 0 ? query.slice(0, separatorIndex) : query).trim().toLowerCase();
    const rawValue = separatorIndex >= 0 ? query.slice(separatorIndex + 1).trim() : '';

    if (separatorIndex >= 0 && rawCommandQuery === 'energy') {
        return ENERGY_LEVEL_VALUES
            .filter((level) => level.startsWith(rawValue.toLowerCase()))
            .map((level) => ({
                kind: 'command' as const,
                label: `/energy:${level}`,
                value: level,
                command: 'energy' as const,
                requiresArgument: true,
            }));
    }

    if (separatorIndex >= 0 && rawCommandQuery === 'priority' && prioritiesEnabled) {
        return PRIORITY_VALUES
            .filter((level) => level.startsWith(rawValue.toLowerCase()))
            .map((level) => ({
                kind: 'command' as const,
                label: `/priority:${level}`,
                value: level,
                command: 'priority' as const,
                requiresArgument: true,
                priority: level,
            }));
    }

    return SLASH_COMMANDS


        .filter(({ command }) => command !== 'priority' || prioritiesEnabled)
        .filter(({ command }) => (command !== 'estimate' && command !== 'duration') || timeEstimatesEnabled)
        .filter(({ command }) => (
            rawCommandQuery.length === 0
            || (separatorIndex >= 0 && SLASH_COMMANDS.some(option => option.command === rawCommandQuery)
                ? command === rawCommandQuery
                : command.startsWith(rawCommandQuery) || command.includes(rawCommandQuery))
        ))
        .sort((a, b) => Number(!a.command.startsWith(rawCommandQuery)) - Number(!b.command.startsWith(rawCommandQuery)))
        .map(({ command, hint, requiresArgument }) => {
            const label = requiresArgument
                ? `/${command}:${rawValue || hint || ''}`
                : `/${command}`;
            return {
                kind: 'command' as const,
                label,
                value: rawValue,
                command,
                requiresArgument,
            };
        });
}

function getQuotedPersonTrigger(text: string, caret: number, keepOpenAfterClosingQuote: boolean): TriggerState | null {
    const match = /(?:^|\s)%["“”„]([^"“”„]*)(["“”])?$/u.exec(text.slice(0, caret));
    if (!match || (match[2] && !keepOpenAfterClosingQuote)) return null;
    const restOfName = match[2] ? null : /^[^"“”„]*["“”]/u.exec(text.slice(caret));
    return {
        type: 'person',
        start: match.index + match[0].indexOf('%'),
        end: caret + (restOfName?.[0].length ?? 0),
        query: match[1],
    };
}

function getTrigger(text: string, caret: number, canCreatePerson: boolean): TriggerState | null {
    if (caret < 0) return null;
    const before = text.slice(0, caret);


    const commandMatch = /(?:^|\s)\/(\*|[a-z-]*)(?::((?:(?!\s(?:\/(?:\*|[a-z-]*)(?::|$)|[+@#!%]))[\s\S])*))?$/i.exec(before);
    if (commandMatch) {
        const rawMatch = commandMatch[0] ?? '';
        const slashOffset = rawMatch.indexOf('/');
        if (slashOffset >= 0) {
            const start = (commandMatch.index ?? 0) + slashOffset;
            return {
                type: 'command',
                start,
                end: caret,
                query: before.slice(start + 1),
            };
        }
    }
    const captureTrigger = captureAutocompleteTrigger(text, caret);
    if (captureTrigger) return {
        type: captureTrigger.marker === '+' ? 'project' : captureTrigger.marker === '@' ? 'context' : 'tag',
        start: captureTrigger.start,
        end: captureTrigger.end,
        query: captureTrigger.query,
    };
    const quotedPerson = getQuotedPersonTrigger(text, caret, canCreatePerson);
    if (quotedPerson) return quotedPerson;
    const lastSpace = Math.max(before.lastIndexOf(' '), before.lastIndexOf('\n'), before.lastIndexOf('\t'));
    const start = lastSpace + 1;
    const token = before.slice(start);
    if (!token.startsWith('+') && !token.startsWith('@') && !token.startsWith('#') && !token.startsWith('!') && !token.startsWith('%') && !token.startsWith('/')) return null;
    const type: TriggerType = token.startsWith('+')
        ? 'project'
        : token.startsWith('@')
            ? 'context'
            : token.startsWith('#')
                ? 'tag'
                : token.startsWith('!')
                    ? 'area'
                    : token.startsWith('%')
                        ? 'person'
                        : 'command';
    return {
        type,
        start,
        end: caret,
        query: token.slice(1),
    };
}

function removeAcceptedTriggerText(text: string, trigger: TriggerState): { value: string; caret: number } {
    const before = text.slice(0, trigger.start);
    const after = text.slice(trigger.end);
    if (before.length === 0) {
        return {
            value: after.replace(/^\s+/, ''),
            caret: 0,
        };
    }
    if (after.length === 0) {
        const value = before.replace(/\s+$/, '');
        return {
            value,
            caret: value.length,
        };
    }
    if (/\s$/.test(before) && /^\s+/.test(after)) {
        return {
            value: `${before}${after.replace(/^\s+/, '')}`,
            caret: before.length,
        };
    }
    return {
        value: `${before}${after}`,
        caret: before.length,
    };
}

export function TaskInput({
    id,
    value,
    onChange,
    projects,
    contexts,
    contextHistory,
    areas = [],
    people = [],
    createPersonLabel,
    onCreateProject,
    onAcceptSuggestion,
    placeholder,
    className,
    containerClassName,
    autoFocus,
    inputRef,
    onKeyDown,
    onPaste,
    dir,
    ariaLabel,
    ariaDescribedBy,
}: TaskInputProps) {
    const localRef = useRef<HTMLInputElement>(null);
    const mergedRef = inputRef ?? localRef;
    const listboxId = useId();
    const [trigger, setTrigger] = useState<TriggerState | null>(null);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const valueRef = useRef(value);
    const selectionRef = useRef<InputSelection>({
        start: value.length,
        end: value.length,
    });
    const pendingSelectionRef = useRef<PendingSelectionRestore | null>(null);
    const undoRef = useRef<Array<{ value: string; selection: InputSelection }>>([]);
    const blurCloseTimerRef = useRef<number | undefined>(undefined);
    useEffect(() => () => window.clearTimeout(blurCloseTimerRef.current), []);
    const prioritiesEnabled = useTaskStore((state) => resolveFeatureFlags(state.settings).priorities);
    const timeEstimatesEnabled = useTaskStore((state) => resolveFeatureFlags(state.settings).timeEstimates);

    const options = useMemo<Option[]>(() => {
        if (!trigger) return [];
        const query = trigger.query.trim().toLowerCase();
        if (trigger.type === 'command') {
            return getSlashCommandOptions(trigger.query, prioritiesEnabled, timeEstimatesEnabled);
        }
        if (trigger.type === 'project') {
            const activeProjects = projects.filter((project) => project.status !== 'archived');
            const matches = activeProjects
                .filter((project) => matchesAutocompleteQuery(project.title, query))
                .sort((a, b) => compareAutocompleteLabels(a.title, b.title, query));
            const hasExact = query.length > 0 && activeProjects.some((project) => project.title.toLowerCase() === query);
            const result: Option[] = matches.map((project) => ({
                kind: 'project' as const,
                label: project.title,
                value: project.title,
                id: project.id,
            }));
            if (!hasExact && query.length > 0) {
                result.push({
                    kind: 'create' as const,
                    label: `Create Project "${trigger.query.trim()}"`,
                    value: trigger.query.trim(),
                });
            }
            return result;
        }
        if (trigger.type === 'area') {
            const matches = areas
                .filter((area) => matchesAutocompleteQuery(area.name, query))
                .sort((a, b) => compareAutocompleteLabels(a.name, b.name, query));
            return matches.map((area) => ({
                kind: 'area' as const,
                label: area.name,
                value: area.name,
                id: area.id,
            }));
        }
        if (trigger.type === 'person') {
            const matches = people
                .filter((name) => matchesAutocompleteQuery(name, query))
                .sort((a, b) => compareAutocompleteLabels(a, b, query));
            const result: Option[] = matches.map((name) => ({
                kind: 'person' as const,
                label: name,
                value: name,
            }));
            const newName = trigger.query.trim();
            if (createPersonLabel && /^\p{L}/u.test(newName) && !people.some((name) => name.toLowerCase() === query)) {
                result.push({ kind: 'createPerson' as const, label: `${createPersonLabel} "${newName}"`, value: newName });
            }
            return result;
        }
        const expectedPrefix = trigger.type === 'tag' ? '#' : '@';
        if (trigger.type === 'context' && query) {
            const normalized = normalizeAutocompleteTokens([...contexts, ...(contextHistory ?? [])], '@');
            return getTaskContextMatches(normalized, query, 8).map((token) => ({
                kind: 'context' as const,
                label: token,
                value: token,
            }));
        }
        const normalizedTokens = normalizeAutocompleteTokens(contexts, expectedPrefix);
        const matches = normalizedTokens
            .filter((token) => matchesAutocompleteQuery(token.slice(1), query))
            .sort((a, b) => compareAutocompleteLabels(a.slice(1), b.slice(1), query));
        return matches.map((token) => ({
            kind: (trigger.type === 'tag' ? 'tag' : 'context') as 'tag' | 'context',
            label: token,
            value: token,
        }));
    }, [trigger, projects, contexts, contextHistory, areas, people, createPersonLabel, prioritiesEnabled, timeEstimatesEnabled]);

    const closeTrigger = () => {
        setTrigger(null);
        setSelectedIndex(0);
    };

    const pushUndoEntry = (previousValue: string, selection: InputSelection) => {
        const previousEntry = undoRef.current[undoRef.current.length - 1];
        if (
            previousEntry
            && previousEntry.value === previousValue
            && previousEntry.selection.start === selection.start
            && previousEntry.selection.end === selection.end
        ) {
            return;
        }

        const nextUndoEntries = [...undoRef.current, { value: previousValue, selection }];
        undoRef.current = nextUndoEntries.length > 100
            ? nextUndoEntries.slice(nextUndoEntries.length - 100)
            : nextUndoEntries;
    };

    const updateSelection = (input: HTMLInputElement) => {
        selectionRef.current = {
            start: input.selectionStart ?? input.value.length,
            end: input.selectionEnd ?? input.value.length,
        };
    };

    const resolveInputSelection = (input: HTMLInputElement | null): InputSelection => {
        if (!input) return selectionRef.current;
        const selection = {
            start: input.selectionStart ?? input.value.length,
            end: input.selectionEnd ?? input.value.length,
        };
        selectionRef.current = selection;
        return selection;
    };

    const restoreSelection = (selection: InputSelection) => {
        const input = mergedRef.current;
        if (input) {
            input.focus();
            input.setSelectionRange(selection.start, selection.end);
            ensureCaretVisible(input, selection.end);
        }
        selectionRef.current = selection;
    };

    const scheduleSelectionRestore = (selection: InputSelection) => {
        const pendingRestore: PendingSelectionRestore = {
            selection,
            expectedValue: valueRef.current,
        };
        pendingSelectionRef.current = pendingRestore;
        requestAnimationFrame(() => {
            if (pendingSelectionRef.current !== pendingRestore) return;
            restoreSelection(pendingRestore.selection);
            const input = mergedRef.current;
            if (!input || input.value === pendingRestore.expectedValue) {
                pendingSelectionRef.current = null;
            }
        });
    };

    useLayoutEffect(() => {
        const pendingRestore = pendingSelectionRef.current;
        if (!pendingRestore) return;
        if (value !== pendingRestore.expectedValue) {
            pendingSelectionRef.current = null;
            return;
        }
        restoreSelection(pendingRestore.selection);
        pendingSelectionRef.current = null;
    }, [value]);

    useEffect(() => {
        const isFocused = typeof document !== 'undefined' && mergedRef.current === document.activeElement;
        if (!isFocused && value !== valueRef.current) {
            undoRef.current = [];
            closeTrigger();
            selectionRef.current = {
                start: value.length,
                end: value.length,
            };
        }
        valueRef.current = value;
    }, [mergedRef, value]);

    const updateTrigger = (text: string, caret: number) => {
        const nextTrigger = getTrigger(text, caret, Boolean(createPersonLabel));
        setTrigger(nextTrigger);
        setSelectedIndex(0);
    };

    const resolveActiveTrigger = (): ActiveTrigger | null => {
        const input = mergedRef.current;
        const text = input?.value ?? valueRef.current;
        const selection = resolveInputSelection(input);
        const nextTrigger = getTrigger(text, selection.start, Boolean(createPersonLabel));
        if (nextTrigger) {
            return { text, trigger: nextTrigger, selection };
        }
        if (trigger) {
            return { text, trigger, selection };
        }
        return null;
    };

    const applyOption = async (option: Option) => {
        const active = resolveActiveTrigger();
        if (!active) return;
        const activeTrigger = active.trigger;
        const expectedTriggerType = option.kind === 'create' ? 'project' : option.kind === 'createPerson' ? 'person' : option.kind;
        if (activeTrigger.type !== expectedTriggerType) return;

        let tokenValue = option.value;
        let createdProjectId: string | null = null;
        if (option.kind === 'command' && option.requiresArgument && !option.value.trim()) {
            tokenValue = `/${option.command}:`;
            const before = active.text.slice(0, activeTrigger.start);
            const after = active.text.slice(activeTrigger.end);
            const nextValue = `${before}${tokenValue}${after}`;
            pushUndoEntry(active.text, active.selection);
            valueRef.current = nextValue;
            onChange(nextValue);
            closeTrigger();
            const caret = before.length + tokenValue.length;
            scheduleSelectionRestore({ start: caret, end: caret });
            return;
        }
        if (option.kind === 'create' && onCreateProject) {
            const title = option.value.trim();
            if (title) {
                createdProjectId = await onCreateProject(title);
            }
        }
        if (onAcceptSuggestion) {
            const acceptedSuggestion: TaskInputAcceptedSuggestion | null = option.kind === 'project'
                ? { kind: 'project', label: option.label, value: option.value, projectId: option.id }
                : option.kind === 'create'
                    ? { kind: 'createProject', label: option.label, value: option.value, projectId: createdProjectId }
                    : option.kind === 'area'
                        ? { kind: 'area', label: option.label, value: option.value, areaId: option.id }
                        : option.kind === 'createPerson'
                            ? { kind: 'createPerson', label: option.label, value: option.value }
                        : option.kind === 'person'
                            ? { kind: 'person', label: option.label, value: option.value }
                        : option.kind === 'command'
                            ? { kind: 'command', label: option.label, value: option.value, command: option.command }
                        : option.kind === 'context'
                            ? { kind: 'context', label: option.label, value: option.value }
                            : { kind: 'tag', label: option.label, value: option.value };
            const result = await onAcceptSuggestion(acceptedSuggestion);
            if (result === true) {
                const next = removeAcceptedTriggerText(active.text, activeTrigger);
                pushUndoEntry(active.text, active.selection);
                valueRef.current = next.value;
                onChange(next.value);
                closeTrigger();
                scheduleSelectionRestore({ start: next.caret, end: next.caret });
                return;
            }
            if (result === false && (option.kind === 'command' || option.kind === 'createPerson')) {
                closeTrigger();
                return;
            }
        }
        if (activeTrigger.type === 'command' && option.kind === 'command') {
            tokenValue = option.requiresArgument ? `/${option.command}:${option.value}` : `/${option.command}`;
        } else {
            const marker = activeTrigger.type === 'project' ? '+' : activeTrigger.type === 'area' ? '!'
                : activeTrigger.type === 'person' ? '%' : activeTrigger.type === 'tag' ? '#' : '@';
            const name = (activeTrigger.type === 'tag' || activeTrigger.type === 'context') && tokenValue.startsWith(marker)
                ? tokenValue.slice(1) : tokenValue;
            tokenValue = marker + (/\s|["\\]/u.test(name) ? JSON.stringify(name) : name);
        }

        const before = active.text.slice(0, activeTrigger.start);
        const after = active.text.slice(activeTrigger.end);
        const needsSpace = after.length === 0 || !/^\s/.test(after);
        const nextValue = `${before}${tokenValue}${needsSpace ? ' ' : ''}${after}`;
        pushUndoEntry(active.text, active.selection);
        valueRef.current = nextValue;
        onChange(nextValue);
        closeTrigger();
        const caret = before.length + tokenValue.length + (needsSpace ? 1 : 0);
        scheduleSelectionRestore({ start: caret, end: caret });
    };

    const handleKeyDown: KeyboardEventHandler<HTMLInputElement> = async (event) => {

        if (isImeComposing(event)) return;
        const lowerKey = event.key.toLowerCase();
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && lowerKey === 'z') {
            const previousEntry = undoRef.current[undoRef.current.length - 1];
            if (previousEntry) {
                event.preventDefault();
                undoRef.current = undoRef.current.slice(0, -1);
                valueRef.current = previousEntry.value;
                onChange(previousEntry.value);
                closeTrigger();
                scheduleSelectionRestore(previousEntry.selection);
                return;
            }
        }
        if (trigger && options.length > 0) {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                event.stopPropagation();
                setSelectedIndex((prev) => (prev + 1) % options.length);
                return;
            }
            if (event.key === 'ArrowUp') {
                event.preventDefault();
                event.stopPropagation();
                setSelectedIndex((prev) => (prev - 1 + options.length) % options.length);
                return;
            }


            if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
                event.preventDefault();
                event.stopPropagation();
                await applyOption(options[selectedIndex]);
                return;
            }
            if (event.key === 'Tab' && !event.shiftKey) {
                event.preventDefault();
                event.stopPropagation();
                await applyOption(options[selectedIndex]);
                return;
            }
            if (event.key === 'Escape') {
                event.stopPropagation();
                closeTrigger();
                return;
            }
        }
        onKeyDown?.(event);
    };

    const hasOptions = trigger && options.length > 0;
    const activeDescendantId = hasOptions ? `${listboxId}-option-${selectedIndex}` : undefined;

    useEffect(() => {
        if (!activeDescendantId) return;
        const activeOption = document.getElementById(activeDescendantId);
        if (activeOption && typeof activeOption.scrollIntoView === 'function') {
            activeOption.scrollIntoView({ block: 'nearest' });
        }
    }, [activeDescendantId]);

    return (
        <div className={cn('relative', containerClassName)}>
            <input
                id={id}
                ref={mergedRef}
                value={value}
                autoFocus={autoFocus}
                onChange={(event) => {
                    const text = event.target.value;
                    if (text !== valueRef.current) {
                        pushUndoEntry(valueRef.current, selectionRef.current);
                    }
                    onChange(text);
                    valueRef.current = text;
                    updateSelection(event.target);
                    updateTrigger(text, event.target.selectionStart ?? text.length);
                }}
                onKeyDown={handleKeyDown}
                onPaste={onPaste}
                onClick={(event) => {
                    const target = event.target as HTMLInputElement;
                    updateSelection(target);
                    updateTrigger(target.value, target.selectionStart ?? target.value.length);
                }}
                onSelect={(event) => {
                    updateSelection(event.currentTarget);
                }}
                onKeyUp={(event) => {
                    if (['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'Tab'].includes(event.key)) return;
                    const target = event.currentTarget;
                    updateSelection(target);
                    updateTrigger(target.value, target.selectionStart ?? target.value.length);
                }}
                onBlur={() => {
                    blurCloseTimerRef.current = window.setTimeout(() => closeTrigger(), 250);
                }}
                placeholder={placeholder}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={Boolean(hasOptions)}
                aria-controls={hasOptions ? listboxId : undefined}
                aria-owns={hasOptions ? listboxId : undefined}
                aria-activedescendant={activeDescendantId}
                aria-label={ariaLabel}
                aria-describedby={ariaDescribedBy}
                className={cn(className, dir === 'rtl' && 'text-right')}
                dir={dir}
            />
            {hasOptions && (
                <div
                    id={listboxId}
                    role="listbox"
                    className="absolute z-20 mt-2 w-64 select-none max-h-60 overflow-y-auto rounded-md border border-border bg-popover shadow-lg p-1 text-xs"
                >
                    {options.map((option, index) => (
                        <button
                            id={`${listboxId}-option-${index}`}
                            key={`${option.kind}-${option.value}-${index}`}
                            type="button"
                            role="option"
                            tabIndex={-1}
                            aria-selected={index === selectedIndex}
                            onClick={() => void applyOption(option)}
                            className={cn(
                                'w-full text-left px-2 py-1 rounded',
                                index === selectedIndex
                                    ? 'bg-accent text-accent-foreground'
                                    : 'hover:bg-muted/50'
                            )}
                        >
                            {option.kind === 'create' || option.kind === 'createPerson' ? <span className="inline-flex items-center gap-1.5"><Sparkles className="h-3.5 w-3.5" aria-hidden="true" />{option.label}</span>
                                : option.kind === 'command' && option.priority
                                    ? <span className="inline-flex items-center gap-1.5"><PriorityFlag priority={option.priority} />{option.label}</span>
                                    : option.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
