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
