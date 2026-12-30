import {
    createContext,
    forwardRef,
    useContext,
    useEffect,
    useId,
    useImperativeHandle,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type FocusEvent,
    type InputHTMLAttributes,
    type KeyboardEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { useLanguage } from '../../contexts/language-context';
import { usePointerPress } from '../../hooks/usePointerPress';
import { isImeComposing } from '../../lib/ime';
import { getSystemDefaultLocale } from '../../lib/system-locale';
import { cn } from '../../lib/utils';
import {
    formatI18nTemplate,
    normalizeClockTimeInput,
    normalizeTimeFormatSetting,
    useTaskStore,
    type TimeFormatSetting,
} from '@mindwtr/core';

type ResolvedTimeInputFormat = Exclude<TimeFormatSetting, 'system'>;

function getDeviceLocale(): string {
    return getSystemDefaultLocale() || 'en-US';
}

export function resolveTimeInputFormat(
    setting?: string | null,
    locale = getDeviceLocale(),
): ResolvedTimeInputFormat {
    const normalized = normalizeTimeFormatSetting(setting);
    if (normalized !== 'system') return normalized;
    try {
        const options = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions() as (
            Intl.ResolvedDateTimeFormatOptions & { hourCycle?: string }
        );
        if (options.hourCycle === 'h11' || options.hourCycle === 'h12') return '12h';
        if (options.hourCycle === 'h23' || options.hourCycle === 'h24') return '24h';
        return options.hour12 ? '12h' : '24h';
    } catch {
        return '24h';
    }
}

export function formatClockTimeForInput(
    value: string,
    format: ResolvedTimeInputFormat,
): string {
    const normalized = normalizeClockTimeInput(value);
    if (!normalized) return '';
    if (format === '24h') return normalized;

    const [hourText, minuteText] = normalized.split(':');
    const hour = Number(hourText);
    const meridiem = hour < 12 ? 'AM' : 'PM';
    const displayHour = hour % 12 || 12;
    return `${displayHour}:${minuteText} ${meridiem}`;
}

export function parseClockTimeDraft(
    value: string,
    format: ResolvedTimeInputFormat,
): string | null {
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (format === '24h') return normalizeClockTimeInput(trimmed);

    const compact = trimmed.replace(/\./g, '').replace(/\s+/g, '');
    const match = compact.match(/^(\d{1,2})(?::?(\d{2}))?([ap])m$/i);


    if (!match) {
        if (!/^\d{2}[:.]\d{2}$/.test(trimmed)) return null;
        return normalizeClockTimeInput(trimmed);
    }
    const hour = Number(match[1]);
    const minute = match[2] === undefined ? 0 : Number(match[2]);
    if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;

    const isPm = match[3].toLowerCase() === 'p';
    const canonicalHour = (hour % 12) + (isPm ? 12 : 0);
    return `${String(canonicalHour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

const isFinishedImpossibleTime = (draft: string): boolean => (
    /^\d{1,2}[:.]\d{2}$|^\d{4}$|[ap]\.?m\.?$/i.test(draft.trim()) && normalizeClockTimeInput(draft) === null
);

const findDateAndTimeInputs = (root: ParentNode | null): HTMLInputElement[] => (
    [...(root?.querySelectorAll<HTMLInputElement>('input[data-time-input], input[data-date-input]') ?? [])]
);

export const hasWrongTime = (root: ParentNode | null): boolean => (
    findDateAndTimeInputs(root).some((input) => !input.validity.valid)
);

export const refuseWrongTime = (root: ParentNode | null): boolean => (
    findDateAndTimeInputs(root).some((input) => !input.checkValidity())
);

export const DateClearCountContext = createContext(0);

type NativeInputProps = Omit<
    InputHTMLAttributes<HTMLInputElement>,
    'type' | 'value' | 'defaultValue' | 'onChange' | 'inputMode'
>;

export type TimeInputProps = NativeInputProps & {

    value: string;

    onChange: (value: string) => void;

    onRefusedChange?: (isRefused: boolean) => void;

    timeFormat?: string | null;

    locale?: string;
};


export const TimeInput = forwardRef<HTMLInputElement, TimeInputProps>(function TimeInput({
    value,
    onChange,
    onRefusedChange,
    timeFormat,
    locale,
    onBlur,
    onFocus,
    onKeyDown,
    placeholder,
    autoComplete = 'off',
    className,
    'aria-describedby': describedBy,
    ...inputProps
}, forwardedRef) {
    const { t } = useLanguage();
    const { runAfterPointerRelease } = usePointerPress();
    const refusalId = useId();
    const dateClearCount = useContext(DateClearCountContext);
    const inputRef = useRef<HTMLInputElement | null>(null);
    useImperativeHandle(forwardedRef, () => inputRef.current!);
    const storedTimeFormat = useTaskStore((state) => state.settings?.timeFormat);
    const resolvedFormat = useMemo(
        () => resolveTimeInputFormat(timeFormat ?? storedTimeFormat, locale ?? getDeviceLocale()),
        [locale, storedTimeFormat, timeFormat],
    );
    const [draft, setDraft] = useState(() => formatClockTimeForInput(value, resolvedFormat));
    const [refusedDraft, setRefusedDraft] = useState<string | null>(null);
    const [isMessageHeldBack, setIsMessageHeldBack] = useState(false);
    const isRefused = refusedDraft !== null;
    const isFocusedRef = useRef(false);
    const valueBeforeTypingRef = useRef(value);
    const lastEmittedValueRef = useRef<string | null>(null);
    const currentCanonicalRef = useRef(value);
    const previousFormatRef = useRef(resolvedFormat);
    const keyDownHandlerRef = useRef(onKeyDown);
    keyDownHandlerRef.current = onKeyDown;

    useEffect(() => {
        const formatChanged = previousFormatRef.current !== resolvedFormat;
        previousFormatRef.current = resolvedFormat;
        currentCanonicalRef.current = value;

        if (isFocusedRef.current && !formatChanged && lastEmittedValueRef.current === value) {
            lastEmittedValueRef.current = null;
            return;
        }

        lastEmittedValueRef.current = null;
        valueBeforeTypingRef.current = value;
        setRefusedDraft(null);
        setDraft(formatClockTimeForInput(value, resolvedFormat));
    }, [resolvedFormat, value, dateClearCount, inputProps.disabled]);

    const isWrong = isRefused || parseClockTimeDraft(draft, resolvedFormat) === null;
    const refusalMessage = formatI18nTemplate(t('calendar.invalidTime'), { time: refusedDraft ?? draft.trim() });
    useLayoutEffect(() => {
        inputRef.current?.setCustomValidity(isWrong ? refusalMessage : '');
    }, [isWrong, refusalMessage]);

    useEffect(() => {
        onRefusedChange?.(isRefused);
    }, [isRefused]);

    const emitCanonical = (nextValue: string) => {
        if (nextValue === currentCanonicalRef.current) return;
        currentCanonicalRef.current = nextValue;
        lastEmittedValueRef.current = nextValue;
        onChange(nextValue);
    };

    const handleChange = (nextDraft: string) => {
        setDraft(nextDraft);
        const parsed = parseClockTimeDraft(nextDraft, resolvedFormat);
        const isImpossible = parsed === null && isFinishedImpossibleTime(nextDraft);
        setRefusedDraft(isImpossible ? nextDraft.trim() : null);
        if (isImpossible) emitCanonical(valueBeforeTypingRef.current);
        if (parsed !== null && parsed !== '') emitCanonical(parsed);
    };

    const resetToExternalValue = () => {
        lastEmittedValueRef.current = null;
        currentCanonicalRef.current = value;
        setDraft(formatClockTimeForInput(value, resolvedFormat));
    };

    const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
        isFocusedRef.current = false;
        const parsed = parseClockTimeDraft(draft, resolvedFormat);
        if (parsed === null) {
            const refused = draft.trim();
            resetToExternalValue();
            if (refused !== refusedDraft) {
                setRefusedDraft(refused);
                setIsMessageHeldBack(true);
                runAfterPointerRelease(() => setIsMessageHeldBack(false));
            }
        } else {
            emitCanonical(parsed);
            setDraft(formatClockTimeForInput(parsed, resolvedFormat));
        }
        onBlur?.(event);
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (isImeComposing(event)) return;
        if (event.key === 'Enter') {
            const parsed = parseClockTimeDraft(draft, resolvedFormat);
            if (parsed === null) {
                setRefusedDraft(draft.trim());
                event.preventDefault();
                event.stopPropagation();
                return;
            }


            if (parsed !== currentCanonicalRef.current) {
                flushSync(() => emitCanonical(parsed));
            }
        }
        if (event.key === 'Escape') {
            const externalDisplay = formatClockTimeForInput(value, resolvedFormat);
            if (draft !== externalDisplay) {
                event.preventDefault();
                event.stopPropagation();
                setRefusedDraft(null);
                resetToExternalValue();
                return;
            }
        }
        keyDownHandlerRef.current?.(event);
    };

    return (
        <>
            <input
                {...inputProps}
                ref={inputRef}
                data-time-input
                type="text"
                value={draft}
                placeholder={placeholder ?? (resolvedFormat === '12h' ? 'h:mm AM' : 'HH:mm')}
                autoComplete={autoComplete}
                aria-invalid={(isRefused && refusedDraft === draft.trim()) || undefined}
                aria-describedby={[describedBy, isRefused && refusalId].filter(Boolean).join(' ') || undefined}
                className={cn(className, isRefused && 'border-destructive')}
                onChange={(event) => handleChange(event.target.value)}
                onFocus={(event) => {
                    isFocusedRef.current = true;
                    valueBeforeTypingRef.current = value;
                    if (refusedDraft !== null) setDraft(refusedDraft);
                    onFocus?.(event);
                }}
                onInvalid={(event) => {
                    event.preventDefault();
                    setRefusedDraft((current) => current ?? draft.trim());
                    event.currentTarget.focus();
                }}
                onBlur={handleBlur}
                onKeyDown={handleKeyDown}
            />
            {isRefused && !isMessageHeldBack && (
                <span
                    id={refusalId}
                    role="alert"
                    className="order-last block w-0 min-w-full text-xs font-normal normal-case text-destructive"
                >
                    {refusalMessage}
                </span>
            )}
        </>
    );
});
