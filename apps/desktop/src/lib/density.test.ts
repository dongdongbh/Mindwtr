import { describe, expect, it } from 'vitest';

import { applyDesktopDensity, coerceDensityMode, nextDensityMode, taskRowEstimate } from './density';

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

describe('applyDesktopDensity', () => {
    it('puts the chosen density on the document root', () => {
        applyDesktopDensity('condensed');
        expect(document.documentElement.dataset.density).toBe('condensed');
        applyDesktopDensity('comfortable');
        expect(document.documentElement.dataset.density).toBe('comfortable');
    });

    it('reads an unknown value as comfortable', () => {
        expect(coerceDensityMode('compact')).toBe('compact');
        expect(coerceDensityMode('tiny')).toBe('comfortable');
        expect(coerceDensityMode(undefined)).toBe('comfortable');
    });
});

describe('taskRowEstimate', () => {
    it('falls with each denser setting and grows with a line of details', () => {
        const [comfortable, compact, condensed] = (['comfortable', 'compact', 'condensed'] as const)
            .map((mode) => taskRowEstimate(false, mode));
        expect(comfortable).toBeGreaterThan(compact);
        expect(compact).toBeGreaterThan(condensed);
        expect(taskRowEstimate(true, 'compact')).toBeGreaterThan(compact);
    });
});
