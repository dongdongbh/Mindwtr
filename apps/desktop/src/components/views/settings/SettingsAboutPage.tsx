import { useState } from 'react';
import { ExternalLink, MessageSquare, RefreshCw } from 'lucide-react';
import { getDocsGuideUrl } from '@mindwtr/core';
import { useDocumentationLanguage } from '../../../contexts/language-context';

import { cn } from '../../../lib/utils';
import { SettingsFeedbackModal, type FeedbackSubmitInput } from './SettingsFeedbackModal';

type Labels = {
    version: string;
    installChannel: string;
    license: string;
    github: string;
    documentation: string;
    videoTutorials: string;
    privacy: string;
    terms: string;
    sponsorProject: string;
    checkForUpdates: string;
    checking: string;
    checkFailed: string;
    feedback: string;
    feedbackDesc: string;
    feedbackCategory: string;
    feedbackCategoryBug: string;
    feedbackCategoryFeature: string;
    feedbackCategoryOther: string;
    feedbackMessage: string;
    feedbackMessagePlaceholder: string;
    feedbackMessagePlaceholderBug: string;
    feedbackMessagePlaceholderFeature: string;
    feedbackMessagePlaceholderOther: string;
    feedbackWhere: string;
    feedbackWherePlaceholder: string;
    feedbackWhereMessagePrefix: string;
    feedbackWhereInbox: string;
    feedbackWhereFocus: string;
    feedbackWhereProjects: string;
    feedbackWhereReview: string;
    feedbackWhereSettings: string;
    feedbackWhereSync: string;
    feedbackWhereImportExport: string;
    feedbackWhereNotifications: string;
    feedbackWhereOther: string;
    feedbackEmail: string;
    feedbackEmailPlaceholder: string;
    feedbackNoEmailTitle: string;
    feedbackNoEmailDesc: string;
    feedbackAddEmail: string;
    feedbackSendWithoutEmail: string;
    feedbackIncludeDiagnostics: string;
    feedbackIncludeDiagnosticsDesc: string;
    feedbackPrivacy: string;
    feedbackSubmit: string;
    feedbackSending: string;
    feedbackSent: string;
    feedbackFailed: string;
    feedbackUnavailable: string;
    feedbackUnavailableDesc: string;
    feedbackOpenGitHubIssue: string;
    feedbackGitHubDesc: string;
    feedbackOpenGitHubDiscussion: string;
    feedbackRequired: string;
    feedbackInvalidEmail: string;
    close: string;
};

export type SettingsAboutPageProps = {
    t: Labels;
    appVersion: string;

    updatesSupported?: boolean;
    installChannel?: string | null;
    onOpenLink: (url: string) => void;
    onCheckUpdates: () => void;
    isCheckingUpdate: boolean;
    updateActionLabel?: string;
    updateError: string | null;
    updateNotice: string | null;
    feedbackConfigured: boolean;
    onSubmitFeedback: (input: FeedbackSubmitInput) => Promise<void>;
};

export function SettingsAboutPage({
    t,
    appVersion,
    updatesSupported = true,
    installChannel,
    onOpenLink,
    onCheckUpdates,
    isCheckingUpdate,
    updateActionLabel,
    updateError,
    updateNotice,
    feedbackConfigured,
    onSubmitFeedback,
}: SettingsAboutPageProps) {
    const language = useDocumentationLanguage();
    const [feedbackOpen, setFeedbackOpen] = useState(false);
    const actionLabel = updateActionLabel ?? t.checkForUpdates;

    return (
        <>
            <div className="bg-card rounded-lg px-4 py-settings-row space-y-settings-row border border-border text-sm">
                <div data-settings-key="version" className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t.version}</span>
                    <span className="font-mono bg-muted px-2 py-1 rounded text-sm">v{appVersion}</span>
                </div>
                {installChannel && (
                    <>
                        <div className="border-t border-divider"></div>
                        <div data-settings-key="installChannel" className="flex justify-between items-center gap-4">
                            <span className="text-muted-foreground">{t.installChannel}</span>
                            <span className="font-mono bg-muted px-2 py-1 rounded text-sm">{installChannel}</span>
                        </div>
                    </>
                )}
                {updatesSupported && (<>
                <div className="border-t border-divider"></div>
                <div data-settings-key="checkForUpdates" className="flex justify-between items-center">
                    <span className="text-muted-foreground">{actionLabel}</span>
                    <button
                        onClick={onCheckUpdates}
                        disabled={isCheckingUpdate}
                        className={cn(
                            "flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-medium transition-colors",
                            isCheckingUpdate
                                ? "bg-muted text-muted-foreground cursor-not-allowed"
                                : "bg-primary text-primary-foreground hover:bg-primary/90",
                        )}
                    >
                        <RefreshCw className={cn("w-4 h-4", isCheckingUpdate && "animate-spin")} />
                        {isCheckingUpdate ? t.checking : actionLabel}
                    </button>
                </div>
                </>)}
                {updateError && (
                    <div className="text-destructive text-sm">{t.checkFailed}</div>
                )}
                {updateNotice && !updateError && (
                    <div className="text-sm text-muted-foreground">{updateNotice}</div>
                )}
                <div className="border-t border-divider"></div>
                <div data-settings-key="feedback" className="flex justify-between items-center gap-4">
                    <span className="text-muted-foreground">{t.feedback}</span>
                    <button
                        onClick={() => setFeedbackOpen(true)}
                        className="flex items-center gap-2 px-3 py-1.5 rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
                    >
                        <MessageSquare className="w-4 h-4" />
                        {t.feedback}
                    </button>
                </div>
                <div className="border-t border-divider"></div>
                <div data-settings-key="documentation" className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t.documentation}</span>
                    <button
                        onClick={() => onOpenLink(getDocsGuideUrl('', language))}
                        className="min-h-6 text-primary hover:underline flex items-center gap-1"
                    >
                        docs.mindwtr.app
                        <ExternalLink className="w-3 h-3" />
                    </button>
                </div>
                <div className="border-t border-divider"></div>
                <div data-settings-key="videoTutorials" className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t.videoTutorials}</span>
                    <button
                        onClick={() => onOpenLink('https://youtube.com/playlist?list=PLLwV6zeTfB_k')}
                        className="min-h-6 text-primary hover:underline flex items-center gap-1"
                    >
                        youtube.com/@mindwtr
                        <ExternalLink className="w-3 h-3" />
                    </button>
                </div>
                <div className="border-t border-divider"></div>
                <div data-settings-key="privacy" className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t.privacy}</span>
                    <button
                        onClick={() => onOpenLink('https://mindwtr.app/privacy')}
                        className="min-h-6 text-primary hover:underline flex items-center gap-1"
                    >
                        mindwtr.app/privacy
                        <ExternalLink className="w-3 h-3" />
                    </button>
                </div>
                <div className="border-t border-divider"></div>
                <div data-settings-key="terms" className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t.terms}</span>
                    <button
                        onClick={() => onOpenLink('https://mindwtr.app/terms')}
                        className="min-h-6 text-primary hover:underline flex items-center gap-1"
                    >
                        mindwtr.app/terms
                        <ExternalLink className="w-3 h-3" />
                    </button>
                </div>
                <div className="border-t border-divider"></div>
                <div data-settings-key="github" className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t.github}</span>
                    <button
                        onClick={() => onOpenLink('https://github.com/dongdongbh/Mindwtr')}
                        className="min-h-6 text-primary hover:underline flex items-center gap-1"
                    >
                        github.com/dongdongbh/Mindwtr
                        <ExternalLink className="w-3 h-3" />
                    </button>
                </div>
                <div className="border-t border-divider"></div>
                <div data-settings-key="sponsorProject" className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t.sponsorProject}</span>
                    <button
                        onClick={() => onOpenLink('https://mindwtr.app/donate?src=app_about')}
                        className="min-h-6 text-primary hover:underline flex items-center gap-1"
                    >
                        mindwtr.app/donate
                        <ExternalLink className="w-3 h-3" />
                    </button>
                </div>
                <div className="border-t border-divider"></div>
                <div data-settings-key="license" className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t.license}</span>
                    <span className="font-medium">AGPL-3.0</span>
                </div>
            </div>
            <SettingsFeedbackModal
                isConfigured={feedbackConfigured}
                isOpen={feedbackOpen}
                onClose={() => setFeedbackOpen(false)}
                onOpenGitHub={(category) => onOpenLink(category === 'other'
                    ? 'https://github.com/dongdongbh/Mindwtr/discussions/new'
                    : 'https://github.com/dongdongbh/Mindwtr/issues/new/choose')}
                onSubmit={onSubmitFeedback}
                t={t}
            />
        </>
    );
}
