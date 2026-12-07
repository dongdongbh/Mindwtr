import { describe, expect, it } from 'vitest';
import {
    formatRedactedAIFailure,
    getTaskClarifySuggestionEdit,
    getWeeklyReviewAnalysisError,
} from './ai-task-actions';
import type { AppSettings } from './types';

describe('ai-task-actions', () => {
    it('redacts API key and baseUrl password in formatted AI failures', () => {
        const settings: AppSettings = {
            ai: {
                enabled: true,
                provider: 'openai',
                baseUrl: 'https://user:super-secret-pw@proxy.example.com/v1',
            },
        };
        const raw = new Error('Request failed for sk-live-secret-999 against https://user:super-secret-pw@proxy.example.com/v1');
        const formatted = formatRedactedAIFailure(raw, 'sk-live-secret-999', settings, 'Fallback error');
        expect(formatted.message).not.toContain('sk-live-secret-999');
        expect(formatted.message).not.toContain('super-secret-pw');
        expect(formatted.error.message).toBe(formatted.message);

        const emptyError = formatRedactedAIFailure(new Error(''), 'sk-live-secret-999', settings, 'Fallback error');
        expect(emptyError.message).toBe('Fallback error');
        expect(emptyError.error.message).toBe('Fallback error');

        const reviewMessage = getWeeklyReviewAnalysisError(raw, (key) => key, 'sk-live-secret-999', settings);
        expect(reviewMessage).not.toContain('sk-live-secret-999');
        expect(reviewMessage).not.toContain('super-secret-pw');
    });

    it('omits timeEstimate from clarify suggestion edits when timeEstimatesEnabled is false', () => {
        const disabled = getTaskClarifySuggestionEdit(
            '@home',
            { title: 'Call plumber', context: '@phone', timeEstimate: '15min' },
            { timeEstimatesEnabled: false },
        );
        expect(disabled).toEqual({
            title: 'Call plumber',
            patch: { contexts: '@home, @phone' },
        });

        const enabled = getTaskClarifySuggestionEdit(
            '@home',
            { title: 'Call plumber', context: '@phone', timeEstimate: '15min' },
            { timeEstimatesEnabled: true },
        );
        expect(enabled).toEqual({
            title: 'Call plumber',
            patch: { contexts: '@home, @phone', timeEstimate: '15min' },
        });
    });
});
