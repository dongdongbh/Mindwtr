export type DensityMode = 'comfortable' | 'compact' | 'condensed';

export function nextDensityMode(current: DensityMode | string | null | undefined): DensityMode {
    switch (current) {
        case 'comfortable':
            return 'compact';
        case 'compact':
            return 'condensed';
        case 'condensed':
            return 'comfortable';
        default:
            return 'compact';
    }
}

export function coerceDensityMode(value: string | null | undefined): DensityMode {
    return value === 'compact' || value === 'condensed' ? value : 'comfortable';
}

export function applyDesktopDensity(mode: DensityMode): void {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.density = mode;
}

const TASK_ROW_HEIGHTS: Record<DensityMode, number> = { comfortable: 60, compact: 46, condensed: 36 };
const TASK_DETAILS_LINE_HEIGHTS: Record<DensityMode, number> = { comfortable: 20, compact: 18, condensed: 16 };
const TASK_ROW_DIVIDER = 1;

export function taskRowEstimate(
    hasDetails = false,
    mode = coerceDensityMode(document.documentElement.dataset.density),
): number {
    return TASK_ROW_HEIGHTS[mode] + (hasDetails ? TASK_DETAILS_LINE_HEIGHTS[mode] : 0) + TASK_ROW_DIVIDER;
}
