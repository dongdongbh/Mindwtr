import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
    AtSign,
    BatteryCharging,
    Check,
    BatteryFull,
    BatteryLow,
    BatteryMedium,
    CircleSlash,
    Flag,
    Hourglass,
    ListTodo,
    Tag,
    Timer,
    User,
    type LucideIcon,
} from 'lucide-react';
import { TASK_STATUS_ICONS } from '../../../lib/task-status-icons';
import {
    createCustomTimeEstimate,
    formatTaskTokenInput,
    formatTimeEstimateInput,
    formatTimeEstimateLabel,
    getPriorityChoices,
    getTaskContextMatches,
    getTaskTokenInputSegments,
    isCustomTimeEstimate,
    parseTimeEstimateInput,
    resolveFeatureFlags,
    tFallback,
    TIME_ESTIMATE_OPTIONS,
    timeEstimateToMinutes,
    useTaskStore,
    type TaskEnergyLevel,
    type TaskPriority,
    type TaskStatus,
    type TimeEstimate,
} from '@mindwtr/core';

import { cn } from '../../../lib/utils';
import { isImeComposing } from '../../../lib/ime';
import { STATUS_PILL_ACTIVE_CLASSES } from '../../../lib/status-colors';
import { PriorityFlag } from '../PriorityFlag';
import { TokenPicker } from '../TokenPicker';
import {
    QUICK_ADD_FIELD_TOKENS,
    QuickAddTokenBadge,
    TaskEditorFieldLabel,
} from '../task-editor-label';

type ChoiceOption<TValue extends string> = {
    value: TValue;
    label: string;
    description?: string | null;
    onContextMenu?: () => void;
    leading?: ReactNode;
};

const selectedPillClassName = 'border-primary bg-primary text-primary-foreground shadow-sm hover:bg-primary/90';

export const STATUS_TEXT_CLASSES: Record<TaskStatus, string> = {
    inbox: 'text-[hsl(var(--status-inbox))]',
    next: 'text-[hsl(var(--status-next))]',
    waiting: 'text-[hsl(var(--status-waiting))]',
    someday: 'text-[hsl(var(--status-someday))]',
    reference: 'text-[hsl(var(--status-reference))]',
    done: 'text-[hsl(var(--status-done))]',
    archived: 'text-[hsl(var(--status-archived))]',
};


const STATUS_OPTION_ICONS = TASK_STATUS_ICONS;

const ENERGY_OPTION_ICONS: Record<TaskEnergyLevel, LucideIcon> = {
    low: BatteryLow,
    medium: BatteryMedium,
    high: BatteryFull,
};

const simplePrefixedTokenPattern = /^[@#][^\s,]+$/u;
const customTimeEstimateOptionValue = '__custom';

const unprefixedToken = (value: string): string => value.trim().replace(/^[@#]/, '');
const canonicalToken = (value: string): string => unprefixedToken(value).toLowerCase();

const isSimplePrefixedToken = (value: string): boolean =>
    simplePrefixedTokenPattern.test(value.trim());

const splitTokens = (value: string): string[] =>
    getTaskTokenInputSegments(value).flatMap(({ token, quoted }) => {
        if (!token) return [];
        const whitespaceTokens = token.split(/\s+/).filter(Boolean);
        if (!quoted && whitespaceTokens.length > 1 && whitespaceTokens.every(isSimplePrefixedToken)) {
            return whitespaceTokens;
        }
        return [token];
    });

const uniqueOptions = (options: string[]): string[] => {
    const seen = new Set<string>();
    const result: string[] = [];
    options.forEach((option) => {
        const trimmed = option.trim();
        const key = canonicalToken(trimmed);
        if (!trimmed || seen.has(key)) return;
        seen.add(key);
        result.push(trimmed);
    });
    return result;
};

const matchesOption = (option: string, query: string): boolean => {
    const normalizedQuery = query.trim().toLowerCase();
    const bareQuery = canonicalToken(query);
    if (!normalizedQuery && !bareQuery) return false;
    const normalizedOption = option.trim().toLowerCase();
    const bareOption = canonicalToken(option);
    return normalizedOption.includes(normalizedQuery) || bareOption.includes(bareQuery);
};

const getCurrentTokenBounds = (value: string, cursor: number | null): { start: number; end: number } => {
    const index = typeof cursor === 'number' ? cursor : value.length;
    const segment = getTaskTokenInputSegments(value).find(({ start, end }) => index >= start && index <= end);
    let tokenStart = segment?.start ?? index;
    const tokenEnd = segment?.end ?? value.length;
    if (segment?.quoted) return { start: tokenStart, end: tokenEnd };
    const segmentBeforeCursor = value.slice(tokenStart, index);
    const activeAfterSpaceMatch = segmentBeforeCursor.match(/\s+([^\s,]*)$/u);
    if (activeAfterSpaceMatch?.index !== undefined && activeAfterSpaceMatch[1]) {
        const priorTokens = segmentBeforeCursor.slice(0, activeAfterSpaceMatch.index).trim().split(/\s+/);
        const priorToken = priorTokens[priorTokens.length - 1] ?? '';
        if (isSimplePrefixedToken(priorToken)) {
            tokenStart += activeAfterSpaceMatch.index + activeAfterSpaceMatch[0].length - activeAfterSpaceMatch[1].length;
        }
    }
    return { start: tokenStart, end: tokenEnd };
};

const getCurrentTokenQuery = (value: string, cursor: number | null): string => {
    const { start } = getCurrentTokenBounds(value, cursor);
    const index = typeof cursor === 'number' ? cursor : value.length;
    const query = value.slice(start, index).trim();
    return query.startsWith('"') ? '' : query;
};

const getTokensOutsideCurrentQuery = (value: string, cursor: number | null): string[] => {
    const { start, end } = getCurrentTokenBounds(value, cursor);
    return [
        ...splitTokens(value.slice(0, start)),
        ...splitTokens(value.slice(end)),
    ];
};

const replaceCurrentToken = (value: string, cursor: number | null, token: string): string => {
    const { start, end } = getCurrentTokenBounds(value, cursor);
    const nextTokens = [
        ...splitTokens(value.slice(0, start)),
        token,
        ...splitTokens(value.slice(end)),
    ];
    const seen = new Set<string>();
    return formatTaskTokenInput(nextTokens
        .filter((item) => {
            const key = unprefixedToken(item);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        }));
};

function SuggestionList({
    activeIndex,
    suggestions,
    onSelect,
}: {
    activeIndex: number;
    suggestions: string[];
    onSelect: (value: string) => void;
}) {
    if (suggestions.length === 0) return null;
    return (
        <div
            role="listbox"
            className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-lg"
        >
            {suggestions.map((suggestion, index) => (
                <button
                    key={suggestion}
                    type="button"
                    role="option"
                    aria-selected={index === activeIndex}
                    onMouseDown={(event) => {
                        event.preventDefault();
                        onSelect(suggestion);
                    }}
                    className={cn(
                        'flex w-full items-center px-2.5 py-1.5 text-left text-xs transition-colors',
                        index === activeIndex
                            ? 'bg-primary text-primary-foreground'
                            : 'hover:bg-muted/70'
                    )}
                >
                    {suggestion}
                </button>
            ))}
        </div>
    );
}

function ChoiceListField<TValue extends string>({
    t,
    ariaLabel,
    label,
    labelIcon,
    labelToken,
    options,
    value,
    onChange,
}: {
    t: (key: string) => string;
    ariaLabel: string;
    label: string;
    labelIcon?: LucideIcon;
    labelToken?: string;
    options: Array<ChoiceOption<TValue>>;
    value: TValue;
    onChange: (value: TValue) => void;
}) {
    const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const focusOption = (index: number) => {
        buttonRefs.current[index]?.focus();
    };
    const handleOptionKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
            event.preventDefault();
            focusOption((index + 1) % options.length);
            return;
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
            event.preventDefault();
            focusOption((index - 1 + options.length) % options.length);
            return;
        }
        if (event.key === 'Home') {
            event.preventDefault();
            focusOption(0);
            return;
        }
        if (event.key === 'End') {
            event.preventDefault();
            focusOption(options.length - 1);
        }
    };

    return (
        <div className="flex flex-col gap-1">
            <TaskEditorFieldLabel icon={labelIcon}>
                {label}
                {labelToken && <QuickAddTokenBadge t={t} token={labelToken} />}
            </TaskEditorFieldLabel>
            <div role="group" aria-label={ariaLabel} className="flex min-w-[12rem] flex-col gap-0.5">
                {options.map((option, index) => {
                    const isActive = value === option.value;
                    return (
                        <button
                            key={option.value || 'none'}
                            ref={(element) => {
                                buttonRefs.current[index] = element;
                            }}
                            type="button"
                            aria-label={option.label}
                            aria-pressed={isActive}
                            onKeyDown={(event) => handleOptionKeyDown(event, index)}
                            onClick={() => onChange(option.value)}
                            onContextMenu={option.onContextMenu ? (event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                option.onContextMenu?.();
                            } : undefined}
                            className={cn(
                                'flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
                                isActive && 'font-medium',
                            )}
                        >
                            {option.leading}
                            {option.description ? (
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate">{option.label}</span>
                                    <span className="block text-xs font-normal text-muted-foreground">{option.description}</span>
                                </span>
                            ) : <span className="flex-1 truncate">{option.label}</span>}
                            {isActive ? <Check aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : null}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

function ToggleTokenField({
    t,
    ariaLabel,
    label,
    labelIcon,
    labelToken,
    options,
    suggestions = options,
    rankContextSuggestions = false,
    placeholder,
    value,
    onChange,
}: {
    t: (key: string) => string;
    ariaLabel: string;
    label: string;
    labelIcon?: LucideIcon;
    labelToken?: string;
    options: string[];
    suggestions?: string[];
    rankContextSuggestions?: boolean;
    placeholder: string;
    value: string;
    onChange: (value: string) => void;
}) {
    const inputRef = useRef<HTMLInputElement | null>(null);
    const [focused, setFocused] = useState(false);
    const [cursor, setCursor] = useState<number | null>(null);
    const [activeIndex, setActiveIndex] = useState(0);
    const query = getCurrentTokenQuery(value, cursor);
    const currentTokens = useMemo(() => splitTokens(value), [value]);
    const otherTokenKeys = useMemo(
        () => new Set(getTokensOutsideCurrentQuery(value, cursor).map(canonicalToken)),
        [cursor, value]
    );
    const knownTokens = useMemo(
        () => [...suggestions, ...options],
        [options, suggestions]
    );
    const suggestionOptions = useMemo(() => uniqueOptions(knownTokens), [knownTokens]);
    const filteredSuggestions = useMemo(() => {
        if (!focused || !query) return [];
        const trimmedQuery = query.trim().toLowerCase();
        return (rankContextSuggestions
            ? getTaskContextMatches(suggestionOptions, query, suggestionOptions.length)
            : suggestionOptions.filter((option) => matchesOption(option, query)))
            .filter((option) => option.trim().toLowerCase() !== trimmedQuery)
            .filter((option) => !otherTokenKeys.has(canonicalToken(option)))
            .slice(0, 6);
    }, [focused, otherTokenKeys, query, rankContextSuggestions, suggestionOptions]);

    useEffect(() => {
        setActiveIndex(0);
    }, [query]);

    const selectSuggestion = (suggestion: string) => {
        onChange(replaceCurrentToken(value, cursor, suggestion));
        setCursor(null);
        setFocused(false);
        requestAnimationFrame(() => inputRef.current?.focus());
    };

    const toggleToken = (token: string, keyFor: (value: string) => string) => {
        const key = keyFor(token);
        const remaining = currentTokens.filter((item) => keyFor(item) !== key);
        onChange(formatTaskTokenInput(remaining.length === currentTokens.length ? [...currentTokens, token] : remaining));
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (isImeComposing(event) || filteredSuggestions.length === 0) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex((index) => (index + 1) % filteredSuggestions.length);
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex((index) => (index - 1 + filteredSuggestions.length) % filteredSuggestions.length);
            return;
        }
        if (event.key === 'Enter' || event.key === ',') {
            event.preventDefault();
            event.stopPropagation();
            selectSuggestion(filteredSuggestions[activeIndex] ?? filteredSuggestions[0]);
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setFocused(false);
        }
    };

    return (
        <div className="flex flex-col gap-1 w-full">
            <TaskEditorFieldLabel icon={labelIcon}>
                {label}
                {labelToken && <QuickAddTokenBadge t={t} token={labelToken} />}
            </TaskEditorFieldLabel>
            <div className="relative">
                <input
                    ref={inputRef}
                    type="text"
                    aria-label={ariaLabel}
                    aria-autocomplete="list"
                    aria-expanded={filteredSuggestions.length > 0}
                    value={value}
                    onChange={(event) => {
                        setCursor(event.currentTarget.selectionStart);
                        onChange(event.target.value);
                    }}
                    onClick={(event) => setCursor(event.currentTarget.selectionStart)}
                    onKeyUp={(event) => setCursor(event.currentTarget.selectionStart)}
                    onKeyDown={handleKeyDown}
                    onFocus={(event) => {
                        setFocused(true);
                        setCursor(event.currentTarget.selectionStart);
                    }}
                    onBlur={() => setFocused(false)}
                    placeholder={placeholder}
                    className="text-xs bg-muted/50 border border-border rounded px-2 py-1 w-full text-foreground placeholder:text-muted-foreground"
                />
                <SuggestionList
                    activeIndex={activeIndex}
                    suggestions={filteredSuggestions}
                    onSelect={selectSuggestion}
                />
            </div>
            <TokenPicker t={t} label={label} tokens={knownTokens} selected={currentTokens} onToggle={(token) => toggleToken(token, unprefixedToken)} />
            <div className="flex flex-wrap gap-2 pt-1">
                {options.map((token) => {
                    const isActive = currentTokens.some((item) => canonicalToken(item) === canonicalToken(token));
                    return (
                        <button
                            key={token}
                            type="button"
                            onClick={() => toggleToken(token, canonicalToken)}
                            className={cn(
                                'text-[10px] px-2 py-0.5 rounded-full border transition-colors',
                                isActive
                                    ? selectedPillClassName
                                    : 'bg-transparent border-border text-muted-foreground hover:border-primary/50'
                            )}
                        >
                            {token}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

function AutocompleteTextField({
    t,
    ariaLabel,
    createLabel,
    label,
    labelIcon,
    labelToken,
    onCreate,
    options,
    placeholder,
    value,
    onChange,
}: {
    t: (key: string) => string;
    ariaLabel: string;
    createLabel?: string;
    label: string;
    labelIcon?: LucideIcon;
    labelToken?: string;
    onCreate?: (value: string) => void | Promise<unknown>;
    options: string[];
    placeholder: string;
    value: string;
    onChange: (value: string) => void;
}) {
    const inputRef = useRef<HTMLInputElement | null>(null);
    const [focused, setFocused] = useState(false);
    const [activeIndex, setActiveIndex] = useState(0);
    const query = value.trim();
    const hasExactMatch = useMemo(() => {
        if (!query) return false;
        const queryKey = query.toLowerCase();
        return uniqueOptions(options).some((option) => option.toLowerCase() === queryKey);
    }, [options, query]);
    const suggestions = useMemo(() => {
        if (!focused || !query) return [];
        const queryKey = query.toLowerCase();
        return uniqueOptions(options)
            .filter((option) => option.toLowerCase().includes(queryKey))
            .filter((option) => option.toLowerCase() !== queryKey)
            .slice(0, 6);
    }, [focused, options, query]);
    const showCreate = Boolean(focused && query && onCreate && createLabel && !hasExactMatch);
    const optionCount = suggestions.length + (showCreate ? 1 : 0);

    useEffect(() => {
        setActiveIndex(0);
    }, [query]);

    const selectSuggestion = (suggestion: string) => {
        onChange(suggestion);
        setFocused(false);
        requestAnimationFrame(() => inputRef.current?.focus());
    };

    const selectCreate = () => {
        if (!onCreate || !query) return;
        void onCreate(query);
        setFocused(false);
        requestAnimationFrame(() => inputRef.current?.focus());
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (isImeComposing(event) || optionCount === 0) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex((index) => (index + 1) % optionCount);
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex((index) => (index - 1 + optionCount) % optionCount);
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            if (showCreate && activeIndex === suggestions.length) {
                selectCreate();
                return;
            }
            selectSuggestion(suggestions[activeIndex] ?? suggestions[0]);
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setFocused(false);
        }
    };

    return (
        <div className="flex flex-col gap-1">
            <TaskEditorFieldLabel icon={labelIcon}>
                {label}
                {labelToken && <QuickAddTokenBadge t={t} token={labelToken} />}
            </TaskEditorFieldLabel>
            <div className="relative">
                <input
                    ref={inputRef}
                    type="text"
                    value={value}
                    aria-label={ariaLabel}
                    aria-autocomplete="list"
                    aria-expanded={optionCount > 0}
                    onChange={(event) => onChange(event.target.value)}
                    onKeyDown={handleKeyDown}
                    onFocus={() => setFocused(true)}
                    onBlur={() => setFocused(false)}
                    placeholder={placeholder}
                    className="text-xs bg-muted/50 border border-border rounded px-2 py-1 w-full text-foreground"
                />
                {optionCount > 0 && (
                    <div
                        role="listbox"
                        className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-lg"
                    >
                        {suggestions.map((suggestion, index) => (
                            <button
                                key={suggestion}
                                type="button"
                                role="option"
                                aria-selected={index === activeIndex}
                                onMouseDown={(event) => {
                                    event.preventDefault();
                                    selectSuggestion(suggestion);
                                }}
                                onClick={() => selectSuggestion(suggestion)}
                                className={cn(
                                    'flex w-full items-center px-2.5 py-1.5 text-left text-xs transition-colors',
                                    index === activeIndex
                                        ? 'bg-primary text-primary-foreground'
                                        : 'hover:bg-muted/70'
                                )}
                            >
                                {suggestion}
                            </button>
                        ))}
                        {showCreate && (
                            <button
                                type="button"
                                role="option"
                                aria-label={`${createLabel}: ${query}`}
                                aria-selected={activeIndex === suggestions.length}
                                onMouseDown={(event) => {
                                    event.preventDefault();
                                    selectCreate();
                                }}
                                onClick={selectCreate}
                                className={cn(
                                    'flex w-full items-center px-2.5 py-1.5 text-left text-xs transition-colors',
                                    activeIndex === suggestions.length
                                        ? 'bg-primary text-primary-foreground'
                                        : 'text-primary hover:bg-muted/70'
                                )}
                            >
                                + {createLabel} &quot;{query}&quot;
                            </button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

const EDITOR_STATUS_ORDER: TaskStatus[] = ['inbox', 'next', 'waiting', 'someday', 'reference', 'done', 'archived'];

type StatusChoiceProps = {
    t: (key: string) => string;
    value: TaskStatus;
    onChange: (value: TaskStatus) => void;
    onRequestBackdatedComplete?: () => void;
};

const statusChoiceOptions = (
    t: (key: string) => string,
    onRequestBackdatedComplete?: () => void,
): Array<ChoiceOption<TaskStatus>> => EDITOR_STATUS_ORDER.map((status) => {
    const StatusIcon = STATUS_OPTION_ICONS[status];
    return {
        value: status,
        label: t(`status.${status}`),
        leading: <StatusIcon aria-hidden="true" className={cn('h-3.5 w-3.5 shrink-0', STATUS_TEXT_CLASSES[status])} />,
        onContextMenu: status === 'done' ? onRequestBackdatedComplete : undefined,
    };
});

export function StatusButtons({
    t,
    value,
    onChange,
    onRequestBackdatedComplete,
    compact = false,
    reserveLongestLabel = false,
}: StatusChoiceProps & { compact?: boolean; reserveLongestLabel?: boolean }) {
    const options = statusChoiceOptions(t, onRequestBackdatedComplete);
    const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
        const target = {
            ArrowRight: (index + 1) % options.length,
            ArrowLeft: (index - 1 + options.length) % options.length,
            Home: 0,
            End: options.length - 1,
        }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        buttonRefs.current[target]?.focus();
    };

    return (
        <div role="group" aria-label={t('task.aria.status')} className="flex shrink-0 items-center gap-1">
            {options.map((option, index) => {
                const isActive = value === option.value;
                const showsLabel = !compact || isActive;
                return (
                    <button
                        key={option.value}
                        aria-label={compact ? option.label : undefined}
                        title={compact ? option.label : undefined}
                        ref={(element) => {
                            buttonRefs.current[index] = element;
                        }}
                        type="button"
                        aria-pressed={isActive}
                        tabIndex={isActive ? 0 : -1}
                        onKeyDown={(event) => handleKeyDown(event, index)}
                        onClick={() => onChange(option.value)}
                        onContextMenu={option.onContextMenu ? (event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            option.onContextMenu?.();
                        } : undefined}
                        className={cn(
                            'inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md border text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40',
                            showsLabel ? 'px-2' : 'w-6 justify-center',
                            isActive
                                ? STATUS_PILL_ACTIVE_CLASSES[option.value]
                                : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                    >
                        {option.leading}
                        {showsLabel && (reserveLongestLabel ? (
                            <span className="grid">
                                {options.map((labelOption) => (
                                    <span key={labelOption.value} className="col-start-1 row-start-1">{labelOption.label}</span>
                                ))}
                            </span>
                        ) : option.label)}
                    </button>
                );
            })}
        </div>
    );
}

export function StatusField({ t, value, onChange, onRequestBackdatedComplete }: StatusChoiceProps) {
    const options = statusChoiceOptions(t, onRequestBackdatedComplete);

    return (
        <ChoiceListField
            t={t}
            ariaLabel={t('task.aria.status')}
            label={t('taskEdit.statusLabel')}
            labelIcon={ListTodo}
            options={options}
            value={value}
            onChange={onChange}
        />
    );
}

const PRIORITY_FIELD_VALUES: readonly TaskPriority[] = ['low', 'medium', 'high', 'urgent'];

export function PriorityField({
    t,
    value,
    onChange,
}: {
    t: (key: string) => string;
    value: TaskPriority | '';
    onChange: (value: TaskPriority | '') => void;
}) {
    const matrix = useTaskStore((state) => resolveFeatureFlags(state.settings).matrix);
    const options: Array<ChoiceOption<TaskPriority | ''>> = [
        {
            value: '',
            label: t('common.none'),
            leading: <CircleSlash aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />,
        },
        ...getPriorityChoices(PRIORITY_FIELD_VALUES, t, matrix).map((choice) => ({
            value: choice.value,
            label: choice.label,
            description: choice.hint,
            leading: <PriorityFlag priority={choice.value} />,
        })),
    ];

    return (
        <ChoiceListField
            t={t}
            ariaLabel={t('taskEdit.priorityLabel')}
            label={t('taskEdit.priorityLabel')}
            labelIcon={Flag}
            labelToken={QUICK_ADD_FIELD_TOKENS.priority}
            options={options}
            value={value}
            onChange={onChange}
        />
    );
}

export function EnergyLevelField({
    t,
    value,
    onChange,
}: {
    t: (key: string) => string;
    value: NonNullable<TaskEnergyLevel> | '';
    onChange: (value: NonNullable<TaskEnergyLevel> | '') => void;
}) {
    const options: Array<ChoiceOption<NonNullable<TaskEnergyLevel> | ''>> = [
        { value: '', label: t('common.none'), leading: <CircleSlash aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> },
        ...(Object.keys(ENERGY_OPTION_ICONS) as TaskEnergyLevel[]).map((energyLevel) => {
            const EnergyIcon = ENERGY_OPTION_ICONS[energyLevel];
            return {
                value: energyLevel,
                label: t(`energyLevel.${energyLevel}`),
                leading: <EnergyIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />,
            };
        }),
    ];

    return (
        <ChoiceListField
            t={t}
            ariaLabel={t('taskEdit.energyLevel')}
            label={t('taskEdit.energyLevel')}
            labelIcon={BatteryCharging}
            labelToken={QUICK_ADD_FIELD_TOKENS.energyLevel}
            options={options}
            value={value}
            onChange={onChange}
        />
    );
}

export function AssignedToField({
    t,
    value,
    options = [],
    onChange,
    onCreatePerson,
}: {
    t: (key: string) => string;
    value: string;
    options?: string[];
    onChange: (value: string) => void;
    onCreatePerson?: (name: string) => void | Promise<unknown>;
}) {
    return (
        <AutocompleteTextField
            t={t}
            ariaLabel={t('taskEdit.assignedTo')}
            createLabel={tFallback(t, 'people.new', 'New Person')}
            label={t('taskEdit.assignedTo')}
            labelIcon={User}
            labelToken={QUICK_ADD_FIELD_TOKENS.assignedTo}
            onCreate={onCreatePerson}
            options={options}
            placeholder={t('taskEdit.assignedToPlaceholder')}
            value={value}
            onChange={onChange}
        />
    );
}

export function TimeEstimateField({
    t,
    value,
    onChange,
}: {
    t: (key: string) => string;
    value: TimeEstimate | '';
    onChange: (value: TimeEstimate | '') => void;
}) {
    const customDraftSourceRef = useRef<TimeEstimate | ''>('');
    const [customDraft, setCustomDraft] = useState('');
    const isCustom = isCustomTimeEstimate(value || undefined);

    useEffect(() => {
        if (!isCustom) {
            customDraftSourceRef.current = value;
            setCustomDraft('');
            return;
        }

        if (customDraftSourceRef.current !== value) {
            customDraftSourceRef.current = value;
            setCustomDraft(formatTimeEstimateInput(value as TimeEstimate, t));
        }
    }, [isCustom, value]);

    const applyCustomDraft = (draft: string): boolean => {
        const minutes = parseTimeEstimateInput(draft);
        if (minutes === null) return false;
        const next = createCustomTimeEstimate(minutes);
        customDraftSourceRef.current = next;
        onChange(next);
        return true;
    };

    const beginCustomEstimate = () => {
        const next = createCustomTimeEstimate(timeEstimateToMinutes(value || undefined));
        customDraftSourceRef.current = next;
        setCustomDraft(formatTimeEstimateInput(next, t));
        onChange(next);
    };

    const selectValue = isCustom ? customTimeEstimateOptionValue : value;

    return (
        <div className="flex flex-col gap-1 w-full">
            <TaskEditorFieldLabel icon={Hourglass}>{t('taskEdit.timeEstimateLabel')}</TaskEditorFieldLabel>
            <select
                value={selectValue}
                aria-label={t('task.aria.timeEstimate')}
                onChange={(event) => {
                    const next = event.target.value;
                    if (next === customTimeEstimateOptionValue) {
                        beginCustomEstimate();
                        return;
                    }
                    onChange(next as TimeEstimate | '');
                }}
                className="text-xs bg-muted/50 border border-border rounded px-2 py-1 w-full text-foreground"
            >
                <option value="">{t('common.none')}</option>
                {
                                                                                         }
                {TIME_ESTIMATE_OPTIONS.map((estimate) => (
                    <option key={estimate} value={estimate}>{formatTimeEstimateLabel(estimate, { t })}</option>
                ))}
                <option value={customTimeEstimateOptionValue}>{t('recurrence.custom')}</option>
            </select>
            {isCustom && (
                <input
                    type="text"
                    value={customDraft}
                    onChange={(event) => {
                        const draft = event.target.value;
                        setCustomDraft(draft);
                        const minutes = parseTimeEstimateInput(draft);
                        if (minutes === null) return;
                        const next = createCustomTimeEstimate(minutes);
                        customDraftSourceRef.current = next;
                        onChange(next);
                    }}
                    onBlur={() => {
                        if (!applyCustomDraft(customDraft)) {
                            setCustomDraft(formatTimeEstimateInput(value as TimeEstimate, t));
                        }
                    }}
                    placeholder="2h30"
                    aria-label={`${t('task.aria.timeEstimate')} custom`}
                    className="text-xs bg-muted/50 border border-border rounded px-2 py-1 w-full text-foreground"
                />
            )}
        </div>
    );
}

export function ContextsField({
    t,
    value,
    options,
    suggestions,
    onChange,
}: {
    t: (key: string) => string;
    value: string;
    options: string[];
    suggestions?: string[];
    onChange: (value: string) => void;
}) {
    return (
        <ToggleTokenField
            t={t}
            ariaLabel={t('task.aria.contexts')}
            label={t('taskEdit.contextsLabel')}
            labelIcon={AtSign}
            labelToken={QUICK_ADD_FIELD_TOKENS.contexts}
            options={options}
            suggestions={suggestions}
            rankContextSuggestions
            placeholder={t('taskEdit.contextsPlaceholder')}
            value={value}
            onChange={onChange}
        />
    );
}

export function TagsField({
    t,
    value,
    options,
    suggestions,
    onChange,
}: {
    t: (key: string) => string;
    value: string;
    options: string[];
    suggestions?: string[];
    onChange: (value: string) => void;
}) {
    return (
        <ToggleTokenField
            t={t}
            ariaLabel={t('task.aria.tags')}
            label={t('taskEdit.tagsLabel')}
            labelIcon={Tag}
            labelToken={QUICK_ADD_FIELD_TOKENS.tags}
            options={options}
            suggestions={suggestions}
            placeholder={t('taskEdit.tagsPlaceholder')}
            value={value}
            onChange={onChange}
        />
    );
}

export function TimeSpentField({
    t,
    value,
    onChange,
}: {
    t: (key: string) => string;
    value: number | undefined;
    onChange: (value: number | undefined) => void;
}) {
    return (
        <div className="flex flex-col gap-1 w-full">
            <TaskEditorFieldLabel icon={Timer}>{t('taskEdit.timeSpentLabel')}</TaskEditorFieldLabel>
            <input
                type="number"
                min={0}


                step={1}
                inputMode="numeric"
                aria-label={t('taskEdit.timeSpentLabel')}
                value={value ?? ''}
                onChange={(event) => {
                    const raw = event.target.value;
                    if (!raw) {
                        onChange(undefined);
                        return;
                    }
                    const parsed = Number(raw);
                    onChange(Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined);
                }}
                placeholder={t('taskEdit.timeSpentPlaceholder')}
                className="text-xs bg-muted/50 border border-border rounded px-2 py-1 w-full text-foreground placeholder:text-muted-foreground"
            />
        </div>
    );
}
