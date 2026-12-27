import { describe, expect, it } from 'vitest';
import { parseClarifyResponse } from './validators';

const clarifiedEstimate = (timeEstimate: string | null) => parseClarifyResponse(
    JSON.stringify({ question: 'Next?', options: [], suggestedAction: { title: 'Call the plumber', timeEstimate } }),
    [],
).suggestedAction;

describe('parseClarifyResponse', () => {
    it.each([
        ['15min', '15min'],
        ['1hr', '1hr'],
        ['4hr+', '4hr+'],
        ['30 minutes', '30min'],
        ['2 hours', '2hr'],
        ['45 minutes', 'custom:45'],
        ['45min', 'custom:45'],
        ['1h30', 'custom:90'],
    ])('stores the AI estimate %s as %s', (answer, estimate) => {
        expect(clarifiedEstimate(answer)).toEqual({ title: 'Call the plumber', timeEstimate: estimate });
    });

    it.each(['about an hour', '30-45 minutes', '', null])('leaves out the AI estimate %s', (answer) => {
        expect(clarifiedEstimate(answer)).toEqual({ title: 'Call the plumber' });
    });
});
