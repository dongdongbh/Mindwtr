import { AREA_FILTER_NONE, type Area } from '@mindwtr/core';
import { describe, expect, it } from 'vitest';

import {
    buildAreaOptions,
    isAreasSectionFolded,
    selectOnlyArea,
    storeAreasSectionFold,
    toggleAreaExclusion,
    toggleAreaInFilter,
} from './area-selection';

const everything = { included: [], excluded: [] };

describe('area selection', () => {
    it.each([
        ['an area that is off', everything, { included: ['work'], excluded: [] }],
        ['the only selected area', { included: ['work'], excluded: [] }, everything],
        ['the only selected area beside an excluded one', { included: ['work'], excluded: ['home'] }, everything],
        ['one of several selected areas', { included: ['work', 'home'], excluded: [] }, { included: ['work'], excluded: [] }],
        ['an excluded area', { included: [], excluded: ['work'] }, { included: ['work'], excluded: [] }],
    ])('selects only the area, or everything, from %s', (_name, before, after) => {
        expect(selectOnlyArea(before, 'work')).toEqual(after);
    });

    it.each([
        ['adds an area that is off', { included: ['home'], excluded: [] }, { included: ['home', 'work'], excluded: [] }],
        ['takes a selected area out', { included: ['home', 'work'], excluded: [] }, { included: ['home'], excluded: [] }],
        ['adds an excluded area', { included: [], excluded: ['work', 'home'] }, { included: ['work'], excluded: ['home'] }],
    ])('%s', (_name, before, after) => {
        expect(toggleAreaInFilter(before, 'work')).toEqual(after);
    });

    it.each([
        ['excludes an area that is off', everything, { included: [], excluded: ['work'] }],
        ['excludes a selected area', { included: ['work', 'home'], excluded: [] }, { included: ['home'], excluded: ['work'] }],
        ['no longer excludes an excluded area', { included: ['home'], excluded: ['work'] }, { included: ['home'], excluded: [] }],
    ])('%s', (_name, before, after) => {
        expect(toggleAreaExclusion(before, 'work')).toEqual(after);
    });

    it('names the number key of the first nine areas only', () => {
        const areas = Array.from({ length: 10 }, (_, index): Area => ({
            id: `a${index}`, name: `Area ${index}`, order: index, createdAt: '', updatedAt: '',
        }));
        const options = buildAreaOptions(areas, 'No area');

        expect(options[0].title).toBe('Area 0 (1)');
        expect(options[8].title).toBe('Area 8 (9)');
        expect(options[9].title).toBe('Area 9');
        expect(options[10]).toMatchObject({ id: AREA_FILTER_NONE, title: 'No area' });
    });

    it('folds with more than five areas until a choice is stored', () => {
        const noChoice = new Set(['secondary']);
        expect(isAreasSectionFolded(noChoice, 5)).toBe(false);
        expect(isAreasSectionFolded(noChoice, 6)).toBe(true);

        const open = storeAreasSectionFold(noChoice, false);
        expect(isAreasSectionFolded(open, 12)).toBe(false);
        const folded = storeAreasSectionFold(open, true);
        expect(isAreasSectionFolded(folded, 1)).toBe(true);
        expect(folded.has('secondary')).toBe(true);
    });
});
