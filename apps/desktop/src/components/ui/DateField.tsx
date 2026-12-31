import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { CalendarDays, CalendarX, ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react';
import {
    addCalendarMonths,
    formatCalendarInputDate,
    getCalendarDayOfMonth,
    getCalendarMonthIndex,
    formatI18nTemplate,
    getDateFormattingConfig,
    getQuickDate,
    getShortWeekdayLabels,
    getSystemDateFormatOrder,
    isJalaliCalendarLocale,
    isQuickDatePresetSelected,
    QUICK_DATE_PRESETS_EXTENDED,
    normalizeDateFormatSetting,
    parseCalendarInputDate,
    safeFormatDate,
    safeParseDate,
    startOfCalendarMonth,
    tFallback,
    type QuickDatePreset,
} from '@mindwtr/core';

import { cn } from '../../lib/utils';
import { isImeComposing } from '../../lib/ime';
import { usePointerPress } from '../../hooks/usePointerPress';
import { QuickAddTokenBadge, TaskEditorFieldLabel } from '../Task/task-editor-label';
import { normalizeDateInputValue } from '../Task/task-item-helpers';
import { QUICK_DATE_LABELS } from '../QuickDateChips';
import { EditorPopoverContext } from './editor-popover-context';
import { DateClearCountContext } from './TimeInput';

const DATE_INPUT_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_POPOVER_WIDTH = 418;
const DATE_POPOVER_APPROX_HEIGHT = 340;
const DATE_POPOVER_MARGIN = 8;

type DateInputOrder = 'dmy' | 'mdy' | 'ymd';

const DAY_STEP_BY_KEY: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

function parseDateInputDate(value: string): Date | null {
    if (!DATE_INPUT_PATTERN.test(value)) return safeParseDate(value);
    const [year, month, day] = value.split('-').map(Number);
    if (!year || !month || !day) return null;
    const parsed = new Date(year, month - 1, day);
    if (
        parsed.getFullYear() !== year
        || parsed.getMonth() !== month - 1
        || parsed.getDate() !== day
    ) {
        return null;
    }
    return parsed;
}


function resolveYearlessDate(month: string, day: string): string | null {
    if (month.length > 2 || day.length > 2) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    for (const year of [now.getFullYear(), now.getFullYear() + 1]) {
        const candidate = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
        const parsed = parseDateInputDate(candidate);
        if (parsed && parsed >= today) return candidate;
    }
    return null;
}

function getCalendarLocale(locale: string): string | undefined {
    const normalized = locale.trim();
    if (!normalized) return undefined;
    return normalized.split('-u-')[0] || normalized;
}

function getWeekStartIndex(locale: string): number {
    const normalized = locale.toLowerCase();
    if (normalized.includes('fw-mon')) return 1;
    if (normalized.includes('fw-sat')) return 6;
    return 0;
}

function getCalendarGridDays(monthDate: Date, weekStartIndex: number, calendarSystem: string): Date[] {
    const firstOfMonth = startOfCalendarMonth(monthDate, calendarSystem);
    const offset = (firstOfMonth.getDay() - weekStartIndex + 7) % 7;
    const start = new Date(firstOfMonth.getFullYear(), firstOfMonth.getMonth(), 1 - offset);
    return Array.from({ length: 42 }, (_, index) =>
        new Date(start.getFullYear(), start.getMonth(), start.getDate() + index)
    );
}

function getWeekdayLabels(locale: string, weekStartIndex: number): string[] {
    const labels = getShortWeekdayLabels(getCalendarLocale(locale));
    return Array.from({ length: 7 }, (_, index) => labels[(weekStartIndex + index) % 7]);
}

function getDateInputOrder(dateFormatSetting: string | null | undefined, locale: string): DateInputOrder {
    const dateFormat = normalizeDateFormatSetting(dateFormatSetting);
    if (dateFormat === 'dmy') return 'dmy';
    if (dateFormat === 'mdy') return 'mdy';
    if (dateFormat === 'ymd') return 'ymd';

    const systemPatternOrder = getSystemDateFormatOrder(getDateFormattingConfig().systemDateFormat);
    if (systemPatternOrder) return systemPatternOrder;

    const formatter = new Intl.DateTimeFormat(getCalendarLocale(locale), {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    });
    const order = formatter
        .formatToParts(new Date(2026, 10, 22))
        .filter((part) => part.type === 'year' || part.type === 'month' || part.type === 'day')
        .map((part) => part.type[0])
        .join('');
    if (order === 'dmy' || order === 'mdy' || order === 'ymd') return order;
    return 'mdy';
}

function getDateInputPlaceholder(order: DateInputOrder): string {
    if (order === 'dmy') return 'DD/MM/YYYY';
    if (order === 'mdy') return 'MM/DD/YYYY';
    return 'YYYY-MM-DD';
}

function formatDateInputDisplay(value: string, order: DateInputOrder, calendarSystem: string): string {
    if (!value) return '';
    if (calendarSystem === 'jalali') {
        return formatCalendarInputDate(value, calendarSystem);
    }
    const parsed = parseDateInputDate(value);
    if (!parsed) return value;

    const year = String(parsed.getFullYear()).padStart(4, '0');
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    if (order === 'dmy') return `${day}/${month}/${year}`;
    if (order === 'mdy') return `${month}/${day}/${year}`;
    return `${year}-${month}-${day}`;
}


function parseDateInputDisplay(
    value: string,
    order: DateInputOrder,
    calendarSystem: string,
    lenient = false,
): string | null {
    const trimmed = value.trim();
    if (!trimmed) return '';

    if (calendarSystem === 'jalali') {
        if (DATE_INPUT_PATTERN.test(trimmed)) {
            return parseCalendarInputDate(trimmed, calendarSystem);
        }
        const parts = trimmed.match(/\d{1,4}/g);
        if (!parts || parts.length !== 3 || parts[0].length !== 4) return null;
        const [year, month, day] = parts;
        return parseCalendarInputDate(
            `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`,
            calendarSystem
        );
    }

    if (DATE_INPUT_PATTERN.test(trimmed)) {
        const normalized = normalizeDateInputValue(trimmed);
        return parseDateInputDate(normalized) ? normalized : null;
    }

    const parts = trimmed.match(/\d{1,4}/g);
    if (!parts) return null;
    if (parts.length === 2 && lenient) {

        return order === 'dmy'
            ? resolveYearlessDate(parts[1], parts[0])
            : resolveYearlessDate(parts[0], parts[1]);
    }
    if (parts.length !== 3) return null;

    let year: string;
    let month: string;
    let day: string;
    if (parts[0].length === 4) {
        [year, month, day] = parts;
    } else if (order === 'dmy') {
        [day, month, year] = parts;
    } else if (order === 'mdy') {
        [month, day, year] = parts;
    } else {
        [year, month, day] = parts;
    }


    if (year.length === 2 && lenient) year = String(2000 + Number(year));
    if (year.length !== 4) return null;
    const normalized = normalizeDateInputValue(
        `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
    );
    return parseDateInputDate(normalized) ? normalized : null;
}

type DateFieldProps = {
    t: (key: string) => string;

    label?: string;

    labelIcon?: LucideIcon;
    labelToken?: string;
    dateAriaLabel: string;
    dateInputId?: string;
    dateValue: string;
    selectedDate: Date | null;
    dateFormatSetting?: string | null;
    nativeDateInputLocale: string;
    dateInputClassName: string;
    timeInput?: ReactNode;
    onDateChange: (value: string) => void;


    onClear?: () => void;
    onDateOnly?: () => void;
    hasValue?: boolean;

    autoFocus?: boolean;

    compact?: boolean;

    menuCard?: boolean;

    className?: string;
    onUnsavedDateChange?: (hasUnsavedDate: boolean) => void;
};


export function DateField({
    t,
    label,
    labelIcon,
    labelToken,
    dateAriaLabel,
    dateInputId,
    dateValue,
    selectedDate,
    dateFormatSetting,
    nativeDateInputLocale,
    dateInputClassName,
    timeInput,
    onDateChange,
    onClear,
    onDateOnly,
    hasValue,
    autoFocus,
    compact = false,
    menuCard = false,
    className,
    onUnsavedDateChange,
}: DateFieldProps) {
    const rootRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const calendarRef = useRef<HTMLDivElement | null>(null);
    const { runAfterPointerRelease } = usePointerPress();
    const calendarInline = useContext(EditorPopoverContext);
    const [isCalendarPopupOpen, setIsCalendarOpen] = useState(false);
    const isCalendarOpen = isCalendarPopupOpen && !calendarInline;
    const calendarVisible = calendarInline || isCalendarOpen;
    const [calendarPosition, setCalendarPosition] = useState({ top: 0, left: 0 });
    const calendarSystem = isJalaliCalendarLocale(nativeDateInputLocale) ? 'jalali' : 'gregorian';
    const [calendarMonth, setCalendarMonth] = useState(() =>
        startOfCalendarMonth(selectedDate ?? parseDateInputDate(dateValue) ?? new Date(), calendarSystem)
    );
    const accessibleName = label ?? dateAriaLabel;
    const clearText = tFallback(t, 'common.clear', 'Clear');
    const dateOnlyText = t('taskEdit.dateOnly');
    const calendarText = t('nav.calendar');
    const previousMonthText = t('calendar.prevMonth');
    const nextMonthText = t('calendar.nextMonth');
    const calendarAriaLabel = `${accessibleName} ${calendarText}`;
    const previousMonthAriaLabel = `${calendarText}: ${previousMonthText}`;
    const nextMonthAriaLabel = `${calendarText}: ${nextMonthText}`;
    const dateInputOrder = calendarSystem === 'jalali'
        ? 'ymd'
        : getDateInputOrder(dateFormatSetting, nativeDateInputLocale);
    const [draftDateValue, setDraftDateValue] = useState(() => (
        formatDateInputDisplay(dateValue, dateInputOrder, calendarSystem)
    ));
    const [announceDraftInvalid, setAnnounceDraftInvalid] = useState(false);
    const [clearCount, setClearCount] = useState(0);
    const [activeDayValue, setActiveDayValue] = useState<string | null>(null);
    const pendingDayFocusRef = useRef<string | null>(null);
    const weekStartIndex = getWeekStartIndex(nativeDateInputLocale);
    const calendarLocale = getCalendarLocale(nativeDateInputLocale);
    const monthLabel = new Intl.DateTimeFormat(calendarLocale, { month: 'long', year: 'numeric' }).format(calendarMonth);
    const fullDateFormatter = new Intl.DateTimeFormat(calendarLocale, {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
    });
    const weekdayLabels = getWeekdayLabels(nativeDateInputLocale, weekStartIndex);
    const days = getCalendarGridDays(calendarMonth, weekStartIndex, calendarSystem);
    const now = new Date();
    const todayValue = safeFormatDate(now, 'yyyy-MM-dd');
    const visibleMonthDayValues = days
        .filter((day) => getCalendarMonthIndex(day, calendarSystem) === getCalendarMonthIndex(calendarMonth, calendarSystem))
        .map((day) => safeFormatDate(day, 'yyyy-MM-dd'));
    const tabStopDayValue = [activeDayValue, dateValue, todayValue]
        .find((value) => value && visibleMonthDayValues.includes(value)) ?? visibleMonthDayValues[0];

    useEffect(() => {
        const value = pendingDayFocusRef.current;
        if (!value) return;
        pendingDayFocusRef.current = null;
        calendarRef.current?.querySelector<HTMLButtonElement>(`[data-calendar-day="${value}"]`)?.focus();
    }, [activeDayValue, calendarMonth]);

    const moveDayFocus = (event: ReactKeyboardEvent<HTMLButtonElement>, day: Date) => {
        const step = DAY_STEP_BY_KEY[event.key];
        if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        const isRtl = getComputedStyle(event.currentTarget).direction === 'rtl';
        const delta = isRtl && Math.abs(step) === 1 ? -step : step;
        const nextDay = new Date(day.getFullYear(), day.getMonth(), day.getDate() + delta);
        const nextValue = safeFormatDate(nextDay, 'yyyy-MM-dd');
        pendingDayFocusRef.current = nextValue;
        setActiveDayValue(nextValue);
        setCalendarMonth(startOfCalendarMonth(nextDay, calendarSystem));
    };

    const updateCalendarPosition = useCallback(() => {
        const anchor = inputRef.current?.parentElement ?? inputRef.current;
        if (!anchor) return;
        const rect = anchor.getBoundingClientRect();
        const maxLeft = Math.max(DATE_POPOVER_MARGIN, window.innerWidth - DATE_POPOVER_WIDTH - DATE_POPOVER_MARGIN);
        const left = Math.min(Math.max(rect.left, DATE_POPOVER_MARGIN), maxLeft);
        const wouldOverflowBottom = rect.bottom + DATE_POPOVER_APPROX_HEIGHT + DATE_POPOVER_MARGIN > window.innerHeight;
        const top = wouldOverflowBottom
            ? Math.max(DATE_POPOVER_MARGIN, rect.top - DATE_POPOVER_APPROX_HEIGHT - 4)
            : rect.bottom + 4;
        setCalendarPosition({ top, left });
    }, []);
    const openCalendar = useCallback(() => {
        updateCalendarPosition();
        setIsCalendarOpen(true);
    }, [updateCalendarPosition]);

    const resetFieldState = useCallback(() => {
        setIsCalendarOpen(false);
        setAnnounceDraftInvalid(false);
        setDraftDateValue(formatDateInputDisplay(dateValue, dateInputOrder, calendarSystem));
    }, [calendarSystem, dateInputOrder, dateValue]);


    const draftDate = parseDateInputDisplay(draftDateValue, dateInputOrder, calendarSystem, true);
    const shownDateValue = formatDateInputDisplay(dateValue, dateInputOrder, calendarSystem);
    const shownDate = parseDateInputDisplay(shownDateValue, dateInputOrder, calendarSystem);
    const unsavedDraftDate = draftDate !== shownDate ? draftDate : null;
    const staysOnWrongDate = calendarInline && draftDate === null;
    useLayoutEffect(() => {
        if (!unsavedDraftDate) return;
        const takeOverBeforeOtherHandlers = (event: Event) => {
            const mayStartScroll = !calendarInline && event.type === 'pointerdown' && (event as PointerEvent).pointerType === 'touch';
            if (mayStartScroll) return;
            const leavesField = event instanceof KeyboardEvent
                ? event.key === 'Enter' && !isImeComposing(event) && event.target === inputRef.current
                : !(event.target instanceof Node && rootRef.current?.contains(event.target));
            if (leavesField) flushSync(() => onDateChange(unsavedDraftDate));
        };
        const eventNames = ['keydown', 'pointerdown', 'mousedown', 'click'];
        eventNames.forEach((name) => window.addEventListener(name, takeOverBeforeOtherHandlers, true));
        return () => eventNames.forEach((name) => window.removeEventListener(name, takeOverBeforeOtherHandlers, true));
    }, [calendarInline, onDateChange, unsavedDraftDate]);
    const hasUnsavedDate = Boolean(unsavedDraftDate);
    useEffect(() => {
        onUnsavedDateChange?.(hasUnsavedDate);
    }, [hasUnsavedDate]);
    const resetAfterBlurRef = useRef(resetFieldState);
    useLayoutEffect(() => {
        resetAfterBlurRef.current = staysOnWrongDate ? () => setAnnounceDraftInvalid(true) : resetFieldState;
    }, [resetFieldState, staysOnWrongDate]);

    useLayoutEffect(() => {
        inputRef.current?.setCustomValidity(draftDate === null ? draftDateValue : '');
    }, [draftDate, draftDateValue]);

    useEffect(() => {
        setDraftDateValue(formatDateInputDisplay(dateValue, dateInputOrder, calendarSystem));
    }, [calendarSystem, dateInputOrder, dateValue]);

    useEffect(() => {
        if (!calendarVisible) return;
        const nextDate = selectedDate ?? parseDateInputDate(dateValue) ?? new Date();
        setCalendarMonth(startOfCalendarMonth(nextDate, calendarSystem));
    }, [calendarSystem, dateValue, calendarVisible, selectedDate]);

    useEffect(() => {
        if (!isCalendarOpen) return;
        updateCalendarPosition();

        const handlePointerDown = (event: MouseEvent | PointerEvent | TouchEvent) => {
            const target = event.target;
            if (target instanceof Node && rootRef.current?.contains(target)) return;
            setIsCalendarOpen(false);
        };
        const handleKeyDown = (event: globalThis.KeyboardEvent) => {
            if (event.key === 'Escape') {
                setIsCalendarOpen(false);
            }
        };
        const handleViewportChange = () => updateCalendarPosition();

        document.addEventListener('pointerdown', handlePointerDown, true);
        document.addEventListener('mousedown', handlePointerDown, true);
        document.addEventListener('touchstart', handlePointerDown, true);
        document.addEventListener('keydown', handleKeyDown);
        window.addEventListener('resize', handleViewportChange);
        window.addEventListener('scroll', handleViewportChange, true);
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown, true);
            document.removeEventListener('mousedown', handlePointerDown, true);
            document.removeEventListener('touchstart', handlePointerDown, true);
            document.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('resize', handleViewportChange);
            window.removeEventListener('scroll', handleViewportChange, true);
        };
    }, [isCalendarOpen, updateCalendarPosition]);

    const handleDateInputChange = (value: string) => {
        setDraftDateValue(value);
        setAnnounceDraftInvalid(false);
        const parsed = parseDateInputDisplay(value, dateInputOrder, calendarSystem);
        if (parsed === null) return;
        if (!parsed) {
            onClear?.();
            return;
        }
        onDateChange(parsed);
    };


    const isDraftInvalid = draftDate === null;


    const announceInvalid = isDraftInvalid && announceDraftInvalid;


    const keepFieldFocus = (event: ReactMouseEvent<HTMLButtonElement>) => event.preventDefault();
    const applyCalendarDate = (date: Date) => {
        const nextDateValue = safeFormatDate(date, 'yyyy-MM-dd');
        setDraftDateValue(formatDateInputDisplay(nextDateValue, dateInputOrder, calendarSystem));
        onDateChange(nextDateValue);
        setIsCalendarOpen(false);
    };
    const applyQuickDatePreset = (preset: QuickDatePreset) => {
        const date = getQuickDate(preset, new Date());
        if (!date) {
            setDraftDateValue('');
            onClear?.();
            setIsCalendarOpen(false);
            return;
        }
        applyCalendarDate(date);
    };

    return (
        <div
            className={cn('relative flex w-full flex-col gap-1', !calendarInline && 'max-w-[min(22rem,100%)]', className)}
            ref={rootRef}
            onKeyDown={(event) => {
                if (event.key !== 'Escape' || isImeComposing(event)) return;
                const hasTypedDraft = event.target === inputRef.current && draftDateValue !== shownDateValue;
                if (!isCalendarOpen && !hasTypedDraft) return;
                if (hasTypedDraft) resetFieldState();
                setIsCalendarOpen(false);
                event.preventDefault();
                event.stopPropagation();
            }}
            onBlurCapture={() => {
                runAfterPointerRelease(() => {
                    const activeElement = document.activeElement;
                    if (activeElement instanceof Node && rootRef.current?.contains(activeElement)) return;
                    resetAfterBlurRef.current();
                });
            }}
        >
            {label ? (
                <TaskEditorFieldLabel icon={labelIcon}>
                    {label}
                    {labelToken && <QuickAddTokenBadge t={t} token={labelToken} />}
                </TaskEditorFieldLabel>
            ) : null}
            <div className={cn('flex w-full items-center', compact ? 'gap-1.5' : 'gap-2', timeInput && 'flex-wrap')}>
                <div className={cn(
                    'relative min-w-0',
                    menuCard ? 'w-32 shrink-0' : 'flex-1',
                    !menuCard && timeInput && (compact ? 'basis-28' : 'basis-36'),
                )}>
                    <input
                        ref={inputRef}
                        data-date-input
                        data-unsaved-date={unsavedDraftDate ? '' : undefined}
                        id={dateInputId}
                        autoFocus={autoFocus}
                        type="text"
                        inputMode="numeric"
                        placeholder={getDateInputPlaceholder(dateInputOrder)}
                        lang={nativeDateInputLocale}
                        aria-label={dateAriaLabel}
                        aria-haspopup={calendarInline ? undefined : 'dialog'}
                        aria-expanded={calendarInline ? undefined : isCalendarOpen}
                        value={draftDateValue}
                        aria-invalid={announceInvalid || undefined}
                        onChange={(event) => handleDateInputChange(event.target.value)}
                        onBlur={(event) => {
                            if (unsavedDraftDate && document.activeElement !== event.currentTarget) onDateChange(unsavedDraftDate);
                        }}
                        onInvalid={(event) => {
                            event.preventDefault();
                            setAnnounceDraftInvalid(true);
                            event.currentTarget.focus();
                        }}


                        onClick={openCalendar}
                        onKeyDown={(event) => {
                            if (event.key === 'ArrowDown') {
                                openCalendar();
                                event.preventDefault();
                            }
                        }}
                        className={cn(
                            `${dateInputClassName} w-full`,
                            menuCard ? 'pr-3' : compact ? 'pr-7' : 'pr-8',
                            isDraftInvalid && 'border-warning ring-1 ring-inset ring-warning/50',
                        )}
                    />
                    {!calendarInline && (
                        <button
                            type="button"
                            aria-label={calendarAriaLabel}
                            aria-haspopup="dialog"
                            aria-expanded={isCalendarOpen}
                            onMouseDown={keepFieldFocus}
                            onClick={openCalendar}
                            className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                    )}
                </div>
                <DateClearCountContext.Provider value={clearCount}>{timeInput}</DateClearCountContext.Provider>
                {onDateOnly ? (
                    <button
                        type="button"
                        onMouseDown={keepFieldFocus}
                        onClick={() => {
                            setClearCount((count) => count + 1);
                            onDateOnly();
                        }}
                        className="shrink-0 whitespace-nowrap rounded px-1.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        aria-label={`${dateOnlyText}: ${accessibleName}`}
                    >
                        {dateOnlyText}
                    </button>
                ) : null}
                {!onClear ? null : hasValue ? (
                    <button
                        type="button"
                        onMouseDown={keepFieldFocus}
                        onClick={() => {
                            setDraftDateValue('');
                            setClearCount((count) => count + 1);
                            onClear();
                            setIsCalendarOpen(false);
                        }}
                        className="shrink-0 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        aria-label={`${clearText} ${accessibleName}`}
                        title={`${clearText} ${accessibleName}`}
                    >
                        <CalendarX className="h-4 w-4" aria-hidden="true" />
                    </button>
                ) : (
                    <span aria-hidden="true" className="h-7 w-7 shrink-0" />
                )}
            </div>
            {announceInvalid && (
                <span role="alert" className="text-xs text-destructive">
                    <span className="sr-only">{`${dateAriaLabel}: `}</span>
                    {formatI18nTemplate(t('calendar.invalidDate'), { format: getDateInputPlaceholder(dateInputOrder) })}
                </span>
            )}
            {calendarVisible && (
                <div
                    ref={calendarRef}
                    role={calendarInline ? 'group' : 'dialog'}
                    aria-label={calendarAriaLabel}
                    className={calendarInline
                        ? cn('flex rounded-md border border-border', menuCard && 'mt-2')
                        : 'fixed z-50 flex rounded-lg border border-border bg-popover text-popover-foreground shadow-lg'}
                    style={calendarInline ? undefined : { top: calendarPosition.top, left: calendarPosition.left }}
                >
                    <div className="w-72 p-3">
                        <div className="mb-2 flex items-center justify-between gap-2">
                            <button
                                type="button"
                                aria-label={previousMonthAriaLabel}
                                onMouseDown={keepFieldFocus}
                                onClick={() => setCalendarMonth((current) => addCalendarMonths(current, -1, calendarSystem))}
                                className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            >
                                <ChevronLeft className="h-4 w-4" />
                            </button>
                            <div className="min-w-0 flex-1 text-center text-sm font-medium text-foreground">
                                {monthLabel}
                            </div>
                            <button
                                type="button"
                                aria-label={nextMonthAriaLabel}
                                onMouseDown={keepFieldFocus}
                                onClick={() => setCalendarMonth((current) => addCalendarMonths(current, 1, calendarSystem))}
                                className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            >
                                <ChevronRight className="h-4 w-4" />
                            </button>
                        </div>
                        <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-muted-foreground">
                            {weekdayLabels.map((weekday, index) => (
                                <div key={`${weekday}-${index}`} className="py-1">
                                    {weekday}
                                </div>
                            ))}
                        </div>
                        <div className="mt-1 grid grid-cols-7 gap-1">
                            {days.map((day) => {
                                const value = safeFormatDate(day, 'yyyy-MM-dd');
                                const isSelected = value === dateValue;
                                const isToday = value === todayValue;
                                const isOutsideMonth = getCalendarMonthIndex(day, calendarSystem) !== getCalendarMonthIndex(calendarMonth, calendarSystem);
                                return (
                                    <button
                                        key={value}
                                        type="button"
                                        aria-label={fullDateFormatter.format(day)}
                                        aria-pressed={isSelected}
                                        data-calendar-day={value}
                                        tabIndex={menuCard ? (value === tabStopDayValue ? 0 : -1) : undefined}
                                        onKeyDown={menuCard ? (event) => moveDayFocus(event, day) : undefined}
                                        onMouseDown={keepFieldFocus}
                                        onClick={(event) => {
                                            const isSecondClickOfDoubleClick = calendarInline && event.detail > 1;
                                            if (!isSecondClickOfDoubleClick) applyCalendarDate(day);
                                        }}
                                        className={[
                                            'h-8 rounded text-xs transition-colors',
                                            isSelected
                                                ? 'bg-primary text-primary-foreground'
                                                : isToday
                                                    ? 'border border-primary/60 text-primary hover:bg-primary/10'
                                                    : 'text-foreground hover:bg-muted',
                                            isOutsideMonth && !isSelected ? 'text-muted-foreground' : '',
                                        ].filter(Boolean).join(' ')}
                                    >
                                        {getCalendarDayOfMonth(day, calendarSystem)}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                    <div className="flex w-32 shrink-0 flex-col gap-0.5 border-l border-border p-2">
                        {QUICK_DATE_PRESETS_EXTENDED.filter((preset) => onClear || preset !== 'no_date').map((preset) => {
                            const labelConfig = QUICK_DATE_LABELS[preset];
                            const suggestionLabel = tFallback(t, labelConfig.key, labelConfig.fallback);
                            const active = isQuickDatePresetSelected(preset, selectedDate, now);
                            return (
                                <button
                                    key={preset}
                                    type="button"
                                    aria-pressed={active}
                                    onMouseDown={keepFieldFocus}
                                    onClick={() => applyQuickDatePreset(preset)}
                                    className={[
                                        'rounded px-2 py-1.5 text-left text-xs transition-colors',
                                        active
                                            ? 'bg-primary text-primary-foreground'
                                            : 'text-foreground hover:bg-muted',
                                    ].filter(Boolean).join(' ')}
                                >
                                    {suggestionLabel}
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
}
