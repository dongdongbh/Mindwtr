import { beforeAll, describe, expect, it } from 'vitest';
import { getTranslator } from './i18n';
import { loadTranslations } from './i18n/i18n-loader';
import { createRefusal } from './native-refusal';

describe('a refusal with a text for the user', () => {
    beforeAll(() => loadTranslations('de'));

    it('keeps the code and the English message in every language, and shows the user the label in theirs', () => {
        let language = 'en';
        const refuse = createRefusal(() => getTranslator(language));
        const refusal = (userText: string) => ({ ok: false, error: { code: 'STALE_REVISION', message: 'This item is no longer in the Inbox.', userText } });

        expect(refuse('STALE_REVISION', 'process.itemLeftInbox')).toEqual(refusal('This item is no longer in the Inbox.'));
        language = 'de';
        expect(refuse('STALE_REVISION', 'process.itemLeftInbox')).toEqual(refusal('Dieser Eintrag ist nicht mehr im Eingang.'));
    });
});
