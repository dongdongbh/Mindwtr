import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppData, Language } from '@mindwtr/core';
import {
    createAIProvider,
    getCaptureModalCopilotParts,
    getTaskCopilotText,
    TASK_COPILOT_DELAY_MS,
    type AIProviderId,
} from '@mindwtr/core';
import { buildCopilotConfig, isAIKeyRequired, loadAIKey } from '../../../lib/ai-config';
import type { CopilotPart } from '../../Task/useTaskItemAi';

type CopilotSuggestion = { language: Language; context?: string; tags?: string[] };

type UseListCopilotArgs = {
    settings: AppData['settings'] | undefined;
    language?: Language;
    newTaskTitle: string;
    allContexts: string[];
    allTags: string[];
};

export function useListCopilot({ settings, language = 'en', newTaskTitle, allContexts, allTags }: UseListCopilotArgs) {
    const aiEnabled = settings?.ai?.enabled === true;
    const aiProvider = (settings?.ai?.provider ?? 'openai') as AIProviderId;
    const compatibleKeyCopied = settings?.migrations?.aiCompatibleCredentialCopied === true;
    const keyRequired = isAIKeyRequired(settings);
    const [aiKey, setAiKey] = useState('');
    const [copilotSuggestion, setCopilotSuggestion] = useState<CopilotSuggestion | null>(null);
    const visibleCopilotSuggestion = copilotSuggestion?.language === language ? copilotSuggestion : null;
    const [copilotContext, setCopilotContext] = useState<string | null>(null);
    const [copilotTags, setCopilotTags] = useState<string[]>([]);
    const copilotAbortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        let active = true;
        loadAIKey(aiProvider)
            .then((key) => {
                if (active) setAiKey(key);
            })
            .catch(() => {
                if (active) setAiKey('');
            });
        return () => {
            active = false;
        };
    }, [aiProvider, compatibleKeyCopied]);

    useEffect(() => {
        if (!aiEnabled || (keyRequired && !aiKey)) {
            setCopilotSuggestion(null);
            return;
        }
        const title = getTaskCopilotText(newTaskTitle, '');
        if (!title) {
            setCopilotSuggestion(null);
            return;
        }
        let cancelled = false;
        const handle = setTimeout(async () => {
            try {
                const provider = createAIProvider(await buildCopilotConfig(settings, aiKey, language));
                if (copilotAbortRef.current) copilotAbortRef.current.abort();
                const abortController = typeof AbortController === 'function' ? new AbortController() : null;
                copilotAbortRef.current = abortController;
                const suggestion = await provider.predictMetadata(
                    { title, contexts: allContexts, tags: allTags },
                    abortController ? { signal: abortController.signal } : undefined
                );
                if (cancelled) return;
                if (!suggestion.context && !suggestion.tags?.length) {
                    setCopilotSuggestion(null);
                } else {
                    setCopilotSuggestion({ language, context: suggestion.context, tags: suggestion.tags });
                }
            } catch {
                if (!cancelled) setCopilotSuggestion(null);
            }
        }, TASK_COPILOT_DELAY_MS);
        return () => {
            cancelled = true;
            clearTimeout(handle);
            if (copilotAbortRef.current) {
                copilotAbortRef.current.abort();
                copilotAbortRef.current = null;
            }
        };
    }, [aiEnabled, aiKey, allContexts, allTags, keyRequired, language, newTaskTitle, settings]);


    const pendingCopilotParts = useMemo<CopilotPart[]>(
        () => getCaptureModalCopilotParts(
            visibleCopilotSuggestion,
            { context: copilotContext ?? undefined, tags: copilotTags },
            false,
        ),
        [copilotContext, copilotTags, visibleCopilotSuggestion],
    );

    const applyCopilotParts = useCallback((parts: CopilotPart[]) => {
        const context = parts.find((part) => part.kind === 'context')?.value;
        const tags = parts.filter((part) => part.kind === 'tag').map((part) => part.value);
        if (context) setCopilotContext(context);
        if (tags.length) setCopilotTags((prev) => Array.from(new Set([...prev, ...tags])));
    }, []);

    const applyCopilotPart = useCallback((part: CopilotPart) => {
        applyCopilotParts([part]);
    }, [applyCopilotParts]);

    const applyCopilotSuggestion = useCallback(() => {
        applyCopilotParts(pendingCopilotParts);
    }, [applyCopilotParts, pendingCopilotParts]);

    const resetCopilot = useCallback(() => {
        setCopilotSuggestion(null);
        setCopilotContext(null);
        setCopilotTags([]);
    }, []);

    return {
        aiEnabled,
        copilotContext,
        copilotTags,
        pendingCopilotParts,
        applyCopilotPart,
        applyCopilotSuggestion,
        resetCopilot,
    };
}
