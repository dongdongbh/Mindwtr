import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SettingsAiPage } from './SettingsAiPage';
import { getEnglishSettingsLabels } from './labels';
import { expandSettingsSection } from './settings-search';

const t = {
    aiEnable: 'Enable AI assistant',
    aiDesc: 'Optional help to clarify and break down tasks.',
    aiUsageTitle: 'Where and how to use AI',
    aiUsageClarify: 'Clarify: open a task, click the sparkle button in its editor, and choose Clarify to turn a vague task into a clear next action.',
    aiUsageBreakdown: 'Break down: in that same sparkle menu, choose Break down to split a task or project into concrete steps.',
    aiUsageSuggestions: 'Suggestions: as you type a task title or notes, an AI suggestion for context, time estimate, and tags appears below — click it to apply.',
    aiUsageReview: 'Weekly review: open the Weekly Review, go to the AI step, and click Run to get suggested actions for stale tasks.',
    aiProvider: 'Provider',
    aiProviderOpenAI: 'OpenAI',
    aiProviderGemini: 'Gemini',
    aiProviderAnthropic: 'Anthropic (Claude)',
    aiProviderOpenAICompatible: 'OpenAI-compatible',
    aiModel: 'Model',
    aiBaseUrl: 'Custom OpenAI-compatible base URL',
    aiBaseUrlHint: 'The base URL of your OpenAI-compatible server, such as llama.cpp, Ollama, LM Studio, OpenRouter, GLM, or vLLM.',
    aiBaseUrlModelHint: 'This model looks non-OpenAI. If you are using GLM or another OpenAI-compatible provider, set a custom base URL.',
    aiExtraBodyParams: 'Extra request parameters',
    aiExtraBodyParamsDesc: 'Optional JSON object merged into OpenAI-compatible requests.',
    aiExtraBodyParamsHint: 'Core fields such as model, messages, and response_format are protected. Example: { "thinking": { "type": "disabled" } }',
    aiExtraBodyParamsInvalid: 'Enter a valid JSON object.',
    aiExtraBodyParamsSave: 'Save parameters',
    aiCopilotModel: 'Copilot model',
    aiCopilotHint: 'Suggests contexts, tags and a time estimate while you type a task title. The title is sent to your AI provider as you type.',
    aiAdvanced: 'Advanced',
    aiRequestTimeout: 'Request timeout',
    aiRequestTimeoutDesc: 'How long to wait for an AI response.',
    aiRequestTimeoutSeconds: '{{seconds}} seconds',
    aiConsentTitle: 'Enable AI Features?',
    aiConsentDescription: 'To use this feature, your task data will be sent to {provider} for processing.',
    aiConsentDescriptionCompatible: 'Your task text will be sent to your configured OpenAI-compatible endpoint.',
    aiConsentCancel: 'Cancel',
    aiConsentAgree: 'Agree',
    aiReasoning: 'Reasoning effort',
    aiReasoningHint: 'Used by GPT-5 models.',
    aiEffortLow: 'Low',
    aiEffortMedium: 'Medium',
    aiEffortHigh: 'High',
    aiThinkingEnable: 'Enable thinking',
    aiThinkingEnableDesc: 'Use extended reasoning for complex tasks.',
    aiThinkingBudget: 'Thinking budget',
    aiThinkingHint: 'Claude/Gemini only. 0 disables extended thinking.',
    aiThinkingOff: 'Off',
    aiThinkingLow: 'Low',
    aiThinkingMedium: 'Medium',
    aiThinkingHigh: 'High',
    aiApiKey: 'API key',
    aiApiKeyHint: 'Stored locally on this device. Never synced. Official OpenAI requires a key. Custom OpenAI-compatible endpoints may also require one; leave it blank only if your endpoint allows unauthenticated requests.',
    aiApiKeyCompatibleHint: 'Use the API key for your local or self-hosted OpenAI-compatible server if it requires one.',
    speechTitle: 'Speech to text',
    speechDesc: 'Transcribe voice captures and map them into task fields.',
    speechEnable: 'Enable speech to text',
    speechProvider: 'Speech provider',
    speechProviderOffline: 'On-device (Whisper)',
    speechProviderParakeet: 'Parakeet v3 experimental',
    speechGeminiDisclosure: 'Recordings are sent directly to Gemini for transcription. Mindwtr does not collect them.',
    speechOpenAIDisclosure: 'Recordings are sent directly to OpenAI or your configured transcription server.',
    speechModel: 'Speech model',
    speechBaseUrl: 'Transcription server URL',
    speechBaseUrlHint: "Leave blank for official OpenAI. Set this for a self-hosted OpenAI-compatible transcription server. API key is optional.",
    speechOfflineModel: 'Offline model',
    speechOfflineModelDesc: 'Download once to transcribe fully offline.',
    speechParakeetModelDesc: 'Download once to install the Parakeet ASR model for local transcription. Model weights are not bundled with Mindwtr.',
    speechParakeetModelPath: 'Install folder',
    speechParakeetModelPathPlaceholder: 'App data folder',
    speechOfflineReady: 'Model downloaded',
    speechOfflineNotDownloaded: 'Model not downloaded',
    speechOfflineEstimatedSize: 'Estimated download size',
    speechOfflinePathSet: 'Model path set',
    speechOfflineDownload: 'Download',
    speechOfflineDownloadSuccess: 'Download complete',
    speechOfflineDelete: 'Delete',
    speechOfflineDownloadRuntime: 'Downloading runtime',
    speechOfflineDownloadModel: 'Downloading model',
    speechOfflineInstalling: 'Installing',
    speechOfflineDownloadError: 'Offline model download failed',
    speechLanguage: 'Audio language',
    speechLanguageHint: 'Use a language name or code, or leave blank to auto-detect.',
    speechLanguageAuto: 'Auto (detect language)',
    speechMode: 'Processing mode',
    speechModeHint: 'Smart parse extracts dates and fields; transcript-only just transcribes.',
    speechModeSmart: 'Smart parse',
    speechModeTranscript: 'Transcript only',
    speechFieldStrategy: 'Field mapping',
    speechFieldStrategyHint: 'Choose where the transcript should land by default.',
    speechFieldSmart: 'Smart',
    speechFieldTitle: 'Title',
    speechFieldDescription: 'Description',
};

const baseProps: Parameters<typeof SettingsAiPage>[0] = {
    t,
    aiEnabled: true,
    aiProvider: 'openai',
    aiModel: 'GLM-4.7',
    aiModelOptions: ['gpt-4o-mini', 'gpt-5-mini'],
    aiBaseUrl: '',
    aiOpenAIExtraBodyParams: undefined,
    aiCopilotModel: 'gpt-4o-mini',
    aiCopilotOptions: ['gpt-4o-mini'],
    aiRequestTimeoutSeconds: 30,
    aiReasoningEffort: 'medium',
    aiThinkingBudget: 0,
    anthropicThinkingEnabled: false,
    anthropicThinkingOptions: [{ value: 0, label: 'Off' }],
    aiApiKey: '',
    speechEnabled: false,
    speechProvider: 'gemini',
    speechModel: 'gemini-2.5-flash',
    speechModelOptions: ['gemini-2.5-flash'],
    speechBaseUrl: '',
    speechLanguage: '',
    speechMode: 'smart_parse',
    speechFieldStrategy: 'smart',
    speechApiKey: '',
    speechOfflineReady: false,
    speechOfflineModelPath: '',
    speechOfflineEstimatedSize: null,
    speechOfflineSize: null,
    speechDownloadState: 'idle',
    speechDownloadError: null,
    speechDownloadProgress: null,
    onUpdateAISettings: vi.fn(),
    onUpdateSpeechSettings: vi.fn(),
    onProviderChange: vi.fn(),
    onSpeechProviderChange: vi.fn(),
    onToggleAnthropicThinking: vi.fn(),
    onAiApiKeyChange: vi.fn(),
    onSpeechApiKeyChange: vi.fn(),
    onDownloadWhisperModel: vi.fn(),
    onDeleteWhisperModel: vi.fn(),
};

describe('SettingsAiPage', () => {
    it('keeps request timeout collapsed until Advanced opens and offers every supported duration', () => {
        const onUpdateAISettings = vi.fn();
        const { getByLabelText, getByRole, queryByLabelText } = render(
            <SettingsAiPage
                {...baseProps}
                onUpdateAISettings={onUpdateAISettings}
            />
        );

        fireEvent.click(getByRole('button', { name: /Enable AI assistant/i }));
        expect(queryByLabelText('Request timeout')).not.toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Advanced' }));
        const timeoutSelect = getByLabelText('Request timeout');
        expect(timeoutSelect).toHaveValue('30');
        expect([...timeoutSelect.querySelectorAll('option')].map((option) => option.textContent)).toEqual([
            '30 seconds',
            '60 seconds',
            '120 seconds',
            '300 seconds',
        ]);

        fireEvent.change(timeoutSelect, { target: { value: '120' } });
        expect(onUpdateAISettings).toHaveBeenCalledWith({ requestTimeoutSeconds: 120 });
    });

    it('displays a persisted timeout and lets settings search reveal its nested disclosure', () => {
        const { getByLabelText } = render(
            <SettingsAiPage
                {...baseProps}
                aiRequestTimeoutSeconds={120}
            />
        );

        act(() => {
            expect(expandSettingsSection('aiRequestTimeout')).toBe(true);
        });
        act(() => {
            expect(expandSettingsSection('aiRequestTimeout')).toBe(true);
        });
        expect(getByLabelText('Request timeout')).toHaveValue('120');
    });

    it('says under the Copilot model that the typed title is sent to the AI provider', () => {
        const { getByRole, getByText } = render(<SettingsAiPage {...baseProps} t={{ ...t, ...getEnglishSettingsLabels() }} />);

        fireEvent.click(getByRole('button', { name: /Enable AI assistant/i }));

        expect(getByText(/while you type a task title\. The title is sent to your AI provider as you type\./)).toBeInTheDocument();
    });

    it('offers OpenAI, Gemini, Claude and OpenAI-compatible in that order', () => {
        const { getByLabelText, getByRole } = render(<SettingsAiPage {...baseProps} />);

        fireEvent.click(getByRole('button', { name: /Enable AI assistant/i }));

        const options = [...getByLabelText('Provider').querySelectorAll('option')];
        expect(options.map((option) => [option.value, option.textContent])).toEqual([
            ['openai', 'OpenAI'],
            ['gemini', 'Gemini'],
            ['anthropic', 'Anthropic (Claude)'],
            ['openai-compatible', 'OpenAI-compatible'],
        ]);
    });

    it('shows the base URL and extra parameters only for OpenAI-compatible', () => {
        const official = render(<SettingsAiPage {...baseProps} aiBaseUrl="http://localhost:11434/v1" />);
        fireEvent.click(official.getByRole('button', { name: /Enable AI assistant/i }));
        expect(official.queryByLabelText('Custom OpenAI-compatible base URL')).not.toBeInTheDocument();
        expect(official.queryByRole('button', { name: /Extra request parameters/i })).not.toBeInTheDocument();
        expect(official.getByLabelText('Reasoning effort')).toBeInTheDocument();
        official.unmount();

        const compatible = render(
            <SettingsAiPage {...baseProps} aiProvider="openai-compatible" aiBaseUrl="http://localhost:11434/v1" />
        );
        fireEvent.click(compatible.getByRole('button', { name: /Enable AI assistant/i }));
        expect(compatible.getByLabelText('Custom OpenAI-compatible base URL')).toHaveValue('http://localhost:11434/v1');
        expect(compatible.getByRole('button', { name: /Extra request parameters/i })).toBeInTheDocument();
        expect(compatible.getByLabelText('Reasoning effort')).toBeInTheDocument();
    });

    it('marks the base URL hint as a warning while OpenAI-compatible has no server URL', () => {
        const blank = render(<SettingsAiPage {...baseProps} aiProvider="openai-compatible" aiBaseUrl="  " />);
        fireEvent.click(blank.getByRole('button', { name: /Enable AI assistant/i }));
        expect(blank.getByText(t.aiBaseUrlHint)).toHaveClass('text-warning');
        blank.unmount();

        const filled = render(<SettingsAiPage {...baseProps} aiProvider="openai-compatible" aiBaseUrl="http://localhost:11434/v1" />);
        fireEvent.click(filled.getByRole('button', { name: /Enable AI assistant/i }));
        expect(filled.getByText(t.aiBaseUrlHint)).not.toHaveClass('text-warning');
    });

    it('keeps the stored-locally key hint and notes that OpenAI-compatible servers may not need an API key', () => {
        const compatible = render(
            <SettingsAiPage {...baseProps} aiProvider="openai-compatible" />
        );
        fireEvent.click(compatible.getByRole('button', { name: /Enable AI assistant/i }));
        expect(compatible.getByText(t.aiApiKeyHint)).toBeInTheDocument();
        expect(compatible.getByText(t.aiApiKeyCompatibleHint)).toBeInTheDocument();
        compatible.unmount();

        const official = render(<SettingsAiPage {...baseProps} aiProvider="openai" />);
        fireEvent.click(official.getByRole('button', { name: /Enable AI assistant/i }));
        expect(official.getByText(t.aiApiKeyHint)).toBeInTheDocument();
        expect(official.queryByText(t.aiApiKeyCompatibleHint)).not.toBeInTheDocument();
    });

    it('asks consent for the configured OpenAI-compatible endpoint instead of a named provider', async () => {
        const { findByText, getByRole } = render(
            <SettingsAiPage {...baseProps} aiEnabled={false} aiProvider="openai-compatible" />
        );

        fireEvent.click(getByRole('switch', { name: 'Enable AI assistant' }));

        expect(await findByText(t.aiConsentDescriptionCompatible)).toBeInTheDocument();
    });

    it('warns when a non-OpenAI model is configured without a custom endpoint', () => {
        const { getByRole, getByText } = render(<SettingsAiPage {...baseProps} aiProvider="openai-compatible" />);

        fireEvent.click(getByRole('button', { name: /Enable AI assistant/i }));

        expect(getByText('Custom OpenAI-compatible base URL')).toBeInTheDocument();
        expect(getByText('This model looks non-OpenAI. If you are using GLM or another OpenAI-compatible provider, set a custom base URL.')).toBeInTheDocument();
    });

    it('saves extra OpenAI-compatible request parameters from folded JSON input', () => {
        const onUpdateAISettings = vi.fn();
        const { getByRole, getByText } = render(
            <SettingsAiPage
                {...baseProps}
                aiProvider="openai-compatible"
                onUpdateAISettings={onUpdateAISettings}
            />
        );

        fireEvent.click(getByRole('button', { name: /Enable AI assistant/i }));
        expect(getByText('Extra request parameters')).toBeInTheDocument();
        fireEvent.click(getByRole('button', { name: /Extra request parameters/i }));
        fireEvent.change(getByRole('textbox', { name: 'Extra request parameters' }), {
            target: { value: '{ "thinking": { "type": "disabled" } }' },
        });
        fireEvent.click(getByRole('button', { name: 'Save parameters' }));

        expect(onUpdateAISettings).toHaveBeenCalledWith({
            openAIExtraBodyParams: {
                thinking: { type: 'disabled' },
            },
        });
    });


    it('asks before turning on a cloud speech provider, and turns it on only after Agree', async () => {
        const onUpdateSpeechSettings = vi.fn();
        const { findByText, getByRole, queryByText } = render(
            <SettingsAiPage {...baseProps} speechEnabled={false} speechProvider="gemini" onUpdateSpeechSettings={onUpdateSpeechSettings} />
        );

        fireEvent.click(getByRole('switch', { name: 'Speech to text' }));
        expect(await findByText(t.speechGeminiDisclosure)).toBeInTheDocument();
        expect(onUpdateSpeechSettings).not.toHaveBeenCalled();
        fireEvent.click(getByRole('button', { name: t.aiConsentCancel }));
        await waitFor(() => expect(queryByText(t.speechGeminiDisclosure)).not.toBeInTheDocument());
        expect(onUpdateSpeechSettings).not.toHaveBeenCalled();

        fireEvent.click(getByRole('switch', { name: 'Speech to text' }));
        await findByText(t.speechGeminiDisclosure);
        fireEvent.click(getByRole('button', { name: t.aiConsentAgree }));
        await waitFor(() => expect(onUpdateSpeechSettings).toHaveBeenCalledWith({ enabled: true }));
    });

    it('turns on on-device speech and turns speech off without asking', () => {
        const onUpdateSpeechSettings = vi.fn();
        const offline = render(
            <SettingsAiPage {...baseProps} speechEnabled={false} speechProvider="whisper" onUpdateSpeechSettings={onUpdateSpeechSettings} />
        );
        fireEvent.click(offline.getByRole('switch', { name: 'Speech to text' }));
        expect(onUpdateSpeechSettings).toHaveBeenCalledWith({ enabled: true });
        offline.unmount();

        const cloud = render(
            <SettingsAiPage {...baseProps} speechEnabled speechProvider="openai" onUpdateSpeechSettings={onUpdateSpeechSettings} />
        );
        fireEvent.click(cloud.getByRole('switch', { name: 'Speech to text' }));
        expect(onUpdateSpeechSettings).toHaveBeenLastCalledWith({ enabled: false });
        expect(cloud.queryByText(t.speechOpenAIDisclosure)).not.toBeInTheDocument();
    });

    it('asks before switching an enabled speech setting to a cloud provider, but not to an on-device one', async () => {
        const onSpeechProviderChange = vi.fn();
        const { findByText, getByRole, getByDisplayValue } = render(
            <SettingsAiPage {...baseProps} speechEnabled speechProvider="whisper" speechModel="whisper-tiny"
                speechModelOptions={["whisper-tiny"]} onSpeechProviderChange={onSpeechProviderChange} />
        );

        fireEvent.click(getByRole('button', { name: /Speech to text/i }));
        fireEvent.change(getByDisplayValue('On-device (Whisper)'), { target: { value: 'parakeet' } });
        expect(onSpeechProviderChange).toHaveBeenCalledWith('parakeet');
        fireEvent.change(getByDisplayValue('On-device (Whisper)'), { target: { value: 'openai' } });
        expect(await findByText(t.speechOpenAIDisclosure)).toBeInTheDocument();
        expect(onSpeechProviderChange).not.toHaveBeenCalledWith('openai');
        fireEvent.click(getByRole('button', { name: t.aiConsentAgree }));
        await waitFor(() => expect(onSpeechProviderChange).toHaveBeenCalledWith('openai'));
    });

    it('offers Parakeet as an experimental desktop speech provider', () => {
        const onSpeechProviderChange = vi.fn();
        const { getByRole, getByDisplayValue } = render(
            <SettingsAiPage
                {...baseProps}
                speechProvider="whisper"
                speechModel="whisper-tiny"
                speechModelOptions={["whisper-tiny"]}
                onSpeechProviderChange={onSpeechProviderChange}
            />
        );

        fireEvent.click(getByRole('button', { name: /Speech to text/i }));
        fireEvent.change(getByDisplayValue('On-device (Whisper)'), {
            target: { value: 'parakeet' },
        });

        expect(onSpeechProviderChange).toHaveBeenCalledWith('parakeet');
    });


    it('shows Parakeet download progress while installing the local model', () => {
        const { getByRole, getByText } = render(
            <SettingsAiPage
                {...baseProps}
                speechProvider="parakeet"
                speechModel="parakeet-tdt-0.6b-v3-int8"
                speechModelOptions={["parakeet-tdt-0.6b-v3-int8"]}
                speechOfflineModelPath="/home/dd/.local/share/mindwtr/parakeet-model"
                speechOfflineEstimatedSize={670478772}
                speechDownloadState="downloading"
                speechDownloadProgress={{ stage: 'model_download', loaded: 335239386, total: 670478772, percent: 50 }}
            />
        );

        fireEvent.click(getByRole('button', { name: /Speech to text/i }));

        expect(getByText('Downloading model 50%')).toBeInTheDocument();
        expect(getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    });

    it('shows Whisper download progress while downloading the local model', () => {
        const { getByRole, getByText } = render(
            <SettingsAiPage
                {...baseProps}
                speechProvider="whisper"
                speechModel="whisper-tiny"
                speechModelOptions={["whisper-tiny"]}
                speechOfflineEstimatedSize={77691713}
                speechDownloadState="downloading"
                speechDownloadProgress={{ stage: 'model_download', loaded: 38845856, total: 77691713, percent: 50 }}
            />
        );

        fireEvent.click(getByRole('button', { name: /Speech to text/i }));

        expect(getByText('Downloading model 50%')).toBeInTheDocument();
        expect(getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    });

    it('offers one-click Parakeet model download from the offline model card', () => {
        const onDownloadWhisperModel = vi.fn();
        const { getByDisplayValue, getByRole, getByText } = render(
            <SettingsAiPage
                {...baseProps}
                speechProvider="parakeet"
                speechModel="parakeet-tdt-0.6b-v3-int8"
                speechModelOptions={["parakeet-tdt-0.6b-v3-int8"]}
                speechOfflineModelPath="/home/dd/.local/share/mindwtr/parakeet-model"
                speechOfflineEstimatedSize={670478772}
                onDownloadWhisperModel={onDownloadWhisperModel}
            />
        );

        fireEvent.click(getByRole('button', { name: /Speech to text/i }));
        expect(getByDisplayValue('/home/dd/.local/share/mindwtr/parakeet-model')).toBeInTheDocument();
        expect(getByText(/Estimated download size: 639\.4 MB/)).toBeInTheDocument();

        fireEvent.click(getByRole('button', { name: 'Download' }));

        expect(onDownloadWhisperModel).toHaveBeenCalledTimes(1);
    });

    it('shows the selected local speech model estimated size before download', () => {
        const { getByRole, getByText } = render(
            <SettingsAiPage
                {...baseProps}
                speechProvider="whisper"
                speechModel="whisper-tiny"
                speechModelOptions={["whisper-tiny", "whisper-large-v3-turbo"]}
                speechOfflineEstimatedSize={77691713}
            />
        );

        fireEvent.click(getByRole('button', { name: /Speech to text/i }));

        expect(getByText(/Estimated download size: 74\.1 MB/)).toBeInTheDocument();
    });

    it('lets a self-hosted OpenAI-compatible speech server be configured with a free-text model and a base URL', () => {
        const onUpdateSpeechSettings = vi.fn();
        const { getByLabelText, getByRole, queryByText } = render(
            <SettingsAiPage
                {...baseProps}
                speechProvider="openai"
                speechModel="large-v3"
                speechModelOptions={['gpt-4o-mini-transcribe', 'gpt-4o-transcribe']}
                speechBaseUrl="http://localhost:8000/v1"
                onUpdateSpeechSettings={onUpdateSpeechSettings}
            />
        );

        fireEvent.click(getByRole('button', { name: /Speech to text/i }));

        const modelInput = getByLabelText('Speech model');
        expect(modelInput).toHaveValue('large-v3');
        fireEvent.change(modelInput, { target: { value: 'large-v3-custom' } });
        expect(onUpdateSpeechSettings).toHaveBeenCalledWith({ model: 'large-v3-custom' });

        const baseUrlInput = getByLabelText('Transcription server URL');
        expect(baseUrlInput).toHaveValue('http://localhost:8000/v1');
        fireEvent.change(baseUrlInput, { target: { value: 'http://localhost:9000/v1' } });
        expect(onUpdateSpeechSettings).toHaveBeenCalledWith({ baseUrl: 'http://localhost:9000/v1' });


        expect(queryByText(/Ollama/)).not.toBeInTheDocument();
    });

    it('labels the chat and speech base URL fields distinctly when both are visible', () => {
        const { getByLabelText, getByRole } = render(
            <SettingsAiPage
                {...baseProps}
                aiProvider="openai-compatible"
                aiBaseUrl="http://localhost:11434/v1"
                speechProvider="openai"
                speechModel="gpt-4o-transcribe"
                speechModelOptions={['gpt-4o-transcribe']}
                speechBaseUrl="http://localhost:8000/v1"
            />
        );

        fireEvent.click(getByRole('button', { name: /Enable AI assistant/i }));
        fireEvent.click(getByRole('button', { name: /Speech to text/i }));


        expect(getByLabelText('Custom OpenAI-compatible base URL')).toHaveValue('http://localhost:11434/v1');
        expect(getByLabelText('Transcription server URL')).toHaveValue('http://localhost:8000/v1');
    });

    it('keeps the speech model a fixed select for non-OpenAI providers', () => {
        const { getByDisplayValue, getByRole, queryByLabelText } = render(
            <SettingsAiPage
                {...baseProps}
                speechProvider="gemini"
                speechModel="gemini-2.5-flash"
                speechModelOptions={['gemini-2.5-flash']}
            />
        );

        fireEvent.click(getByRole('button', { name: /Speech to text/i }));

        expect(getByDisplayValue('gemini-2.5-flash').tagName).toBe('SELECT');
        expect(queryByLabelText('Custom OpenAI-compatible base URL')).not.toBeInTheDocument();
    });
});
