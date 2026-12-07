import { describe, expect, it } from 'vitest';
import {
    formatRedactedAIFailure,
    getTaskClarifySuggestionEdit,
    getWeeklyReviewAnalysisError,
    isActionableWeeklyReviewSuggestion,
    readWeeklyReviewAnalysis,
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

    it('keeps project suggestions non-actionable by default and selects them when includeProjects is enabled', () => {
        const response = {
            suggestions: [
                { id: 'task-1', action: 'someday' as const, reason: 'Stale task' },
                { id: 'project:p-1', action: 'someday' as const, reason: 'Stale project' },
                { id: 'project:p-2', action: 'keep' as const, reason: 'Still active' },
            ],
        };
        const staleItems = [
            { id: 'task-1', title: 'Old task', daysStale: 30, status: 'next' as const },
            { id: 'project:p-1', title: 'Stale Project', daysStale: 45, status: 'active' as const },
            { id: 'project:p-2', title: 'Active Project', daysStale: 20, status: 'active' as const },
        ];

        const taskOnly = readWeeklyReviewAnalysis(response, staleItems);
        expect(taskOnly.selectedIds).toEqual(['task-1']);
        expect(isActionableWeeklyReviewSuggestion(response.suggestions[1])).toBe(false);

        const withProjects = readWeeklyReviewAnalysis(response, staleItems, { includeProjects: true });
        expect(withProjects.selectedIds).toEqual(['task-1', 'project:p-1']);
        expect(isActionableWeeklyReviewSuggestion(response.suggestions[1], { includeProjects: true })).toBe(true);
        expect(isActionableWeeklyReviewSuggestion(response.suggestions[2], { includeProjects: true })).toBe(false);
    });
});
