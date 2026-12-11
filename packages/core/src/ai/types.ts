import type { Area, TimeEstimate } from '../types';

export type AIProviderId = 'gemini' | 'openai' | 'anthropic' | 'openai-compatible';


export type AIReasoningEffort = 'minimal' | 'low' | 'medium' | 'high';

export type AIRequestExtraBodyParams = Record<string, unknown>;

export type AIRequestStopReason = 'timeout' | 'aborted';

export type AudioCaptureMode = 'smart_parse' | 'transcribe_only';

export type AudioFieldStrategy = 'smart' | 'title_only' | 'description_only';

export type ReviewAction = 'someday' | 'archive' | 'breakdown' | 'keep';

export interface ReviewSnapshotItem {
    id: string;
    title: string;
    daysStale: number;
    status: 'next' | 'waiting' | 'project';
    startTime?: string;
    dueDate?: string;
    reviewAt?: string;
}

export interface ReviewSuggestion {
    id: string;
    action: ReviewAction;
    reason: string;
}

export interface ReviewAnalysisResponse {
    suggestions: ReviewSuggestion[];
}

export interface ReviewAnalysisInput {
    items: ReviewSnapshotItem[];
}

export type AIAreaCandidate = Pick<Area, 'id' | 'name'>;

export interface CopilotInput {
    title: string;
    contexts?: string[];
    tags?: string[];
    areas?: readonly AIAreaCandidate[];
}

export interface CopilotResponse {
    context?: string;
    timeEstimate?: TimeEstimate;
    tags?: string[];
    areaId?: string;
}

export interface ClarifyOption {
    label: string;
    action: string;
}

export interface ClarifySuggestion {
    title: string;
    timeEstimate?: TimeEstimate;
    context?: string;
    isProject?: boolean;
    areaId?: string;
}

export interface ClarifyResponse {
    question: string;
    options: ClarifyOption[];
    suggestedAction?: ClarifySuggestion | null;
}

export interface BreakdownResponse {
    steps: string[];
}

export interface ClarifyInput {
    title: string;
    contexts?: string[];
    areas?: readonly AIAreaCandidate[];
    startTime?: string;
    dueDate?: string;
    reviewAt?: string;
    projectTitle?: string;
    projectTasks?: string[];
}

export interface BreakdownInput {
    title: string;
    description?: string;
    projectTitle?: string;
    projectTasks?: string[];
}

export interface AIProviderConfig {
    provider: AIProviderId;
    apiKey: string;
    model: string;
    language?: string;
    endpoint?: string;
    fetcher?: typeof fetch;
    reasoningEffort?: AIReasoningEffort;
    thinkingBudget?: number;
    extraBodyParams?: AIRequestExtraBodyParams;
    timeoutMs?: number;
    onRequestStop?: (reason: AIRequestStopReason) => void;
}

export interface AIRequestOptions {
    signal?: AbortSignal;
}

export interface AIProvider {
    clarifyTask: (input: ClarifyInput, options?: AIRequestOptions) => Promise<ClarifyResponse>;
    breakDownTask: (input: BreakdownInput, options?: AIRequestOptions) => Promise<BreakdownResponse>;
    analyzeReview: (input: ReviewAnalysisInput, options?: AIRequestOptions) => Promise<ReviewAnalysisResponse>;
    predictMetadata: (input: CopilotInput, options?: AIRequestOptions) => Promise<CopilotResponse>;
}
