import { describe, expect, it } from 'vitest';
import { parseQuickAdd } from '../quick-add';
import { SUPPORTED_LANGUAGES } from './i18n-constants';
import { getTranslationsSync } from './i18n-loader';
import { STARTER_SEED_STRINGS } from './starter-seed-strings';

describe('localized quick-add examples', () => {
    it.each([...SUPPORTED_LANGUAGES])('%s examples use date commands the parser accepts', (language) => {
        const examples = [
            getTranslationsSync(language)['quickAdd.inlineHint'],
            STARTER_SEED_STRINGS[language]['starter.quickCapture.check2'],
        ];
        for (const example of examples) {
            expect(parseQuickAdd(example).invalidDateCommands ?? []).toEqual([]);
        }
    });
});
