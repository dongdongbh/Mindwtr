import { describe, expect, it } from 'vitest';

import { en } from './locales/en';

const RANGES_WITH_LONG_DASH = /\b(?:A–Z|Mon–Fri)\b/g;

describe('English texts', () => {
    it('contain no long dash between words', () => {
        const offenders = Object.entries(en)
            .filter(([, text]) => /[—–]/.test(text.replace(RANGES_WITH_LONG_DASH, '')))
            .map(([key]) => key);
        expect(offenders).toEqual([]);
    });
});
