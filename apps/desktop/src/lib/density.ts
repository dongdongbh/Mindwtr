export type DensityMode = 'comfortable' | 'compact' | 'condensed';


export function coerceDesktopDensity(value: string | null | undefined): DensityMode {
    if (value === 'compact' || value === 'condensed' || value === 'comfortable') {
        return value;
    }
    return 'comfortable';
}


export function applyDesktopDensity(mode: DensityMode): void {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.density = mode;
}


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
