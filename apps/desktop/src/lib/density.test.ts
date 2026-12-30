import { afterEach, describe, expect, it } from 'vitest';

import { applyDesktopDensity, coerceDesktopDensity, nextDensityMode } from './density';

afterEach(() => {
    delete document.documentElement.dataset.density;
});

describe('coerceDesktopDensity', () => {
    it('accepts known modes and falls back to comfortable', () => {
        expect(coerceDesktopDensity('comfortable')).toBe('comfortable');
        expect(coerceDesktopDensity('compact')).toBe('compact');
        expect(coerceDesktopDensity('condensed')).toBe('condensed');
        expect(coerceDesktopDensity(undefined)).toBe('comfortable');
        expect(coerceDesktopDensity('invalid')).toBe('comfortable');
    });
});

describe('applyDesktopDensity', () => {
    it('writes data-density to the document root', () => {
        applyDesktopDensity('compact');
        expect(document.documentElement.dataset.density).toBe('compact');
    });
});

describe('nextDensityMode', () => {
    it('cycles comfortable -> compact -> condensed -> comfortable', () => {
        expect(nextDensityMode('comfortable')).toBe('compact');
        expect(nextDensityMode('compact')).toBe('condensed');
        expect(nextDensityMode('condensed')).toBe('comfortable');
    });

    it('treats an unknown value as comfortable and advances to compact', () => {
        expect(nextDensityMode(undefined)).toBe('compact');
        expect(nextDensityMode('bogus')).toBe('compact');
    });
});
