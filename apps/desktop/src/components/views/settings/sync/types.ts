import type {
    AppSettings,
    SettingsSyncPreferences,
    SyncBackend,
    SyncEncryptionState,
    SyncEncryptionTransitionProgress,
    SyncEncryptionTransitionKind,
    SyncEncryptionUpgradeOptions,
    SyncEncryptionUpgradeReconciliationDetails,
} from '@mindwtr/core';

export type SettingsSyncLabels = {
    cancel: string;
    sandboxWorkspace: string;
    sandboxLabel: string;
    sandboxDescription: string;
    sandboxSwitching: string;
    sandboxSwitchFailed: string;
    sandboxConfirmTitle: string;
    sandboxConfirmDescription: string;
    sandboxEnter: string;
    backup: string;
    backupDesc: string;
    importData: string;
    importDataDesc: string;
    gettingStartedContentAction: string;
    gettingStartedContentDesc: string;
    gettingStartedContentConfirmTitle: string;
    gettingStartedContentConfirmDesc: string;
    gettingStartedContentConfirm: string;
    gettingStartedContentContinueTitle: string;
    gettingStartedContentContinueDesc: string;
    syncSetupGuideTitle: string;
    syncSetupGuideDesc: string;
    syncEncryptionGuideTitle: string;
    importSetupGuideTitle: string;
    importSetupGuideDesc: string;
    exportBackup: string;
    exportBackupDesc: string;
    exportCsv: string;
    exportCsvDesc: string;
    exportTaskNotes: string;
    exportTaskNotesDesc: string;
    restoreBackup: string;
    restoreBackupDesc: string;
    mergeBackup: string;
    mergeBackupDesc: string;
    importTodoist: string;
    importTodoistDesc: string;
    importTickTick: string;
    importTickTickDesc: string;
    importDgt: string;
    importDgtDesc: string;
    importOmniFocus: string;
    importOmniFocusDesc: string;
    importMicrosoftTodo: string;
    importMicrosoftTodoDesc: string;
    importMindwtrCsv: string;
    importMindwtrCsvDesc: string;
    diagnostics: string;
    diagnosticsDesc: string;
    analyticsHeartbeat: string;
    analyticsHeartbeatDesc: string;
    analyticsHeartbeatDisableTitle: string;
    analyticsHeartbeatDisableDesc: string;
    analyticsHeartbeatDisableConfirm: string;
    analyticsHeartbeatKeepEnabled: string;
    debugLogging: string;
    debugLoggingDesc: string;
    logFile: string;
    clearLog: string;
    saveLog: string;
    sync: string;
    syncDescription: string;
    syncBackend: string;
    syncBackendOff: string;
    syncBackendFile: string;
    syncBackendWebdav: string;
    syncBackendCloud: string;
    syncBackendCloudkit: string;
    syncBackendChoiceHint: string;
    syncBackendGroupCloud: string;
    syncBackendGroupCloudDesc: string;
    syncBackendGroupFile: string;
    syncBackendGroupFileDesc: string;
    syncBackendGroupAdvanced: string;
    syncBackendGroupAdvancedDesc: string;
    syncPreferences: string;
    syncPreferencesDesc: string;
    syncPreferenceAppearance: string;
    syncPreferenceLanguage: string;
    syncPreferenceGtd: string;
    syncPreferenceSavedFilters: string;
    syncPreferenceExternalCalendars: string;
    syncPreferenceAi: string;
    syncPreferenceAiHint: string;
    backgroundSync: string;
    backgroundSyncDesc: string;
    syncFolderLocation: string;
    savePath: string;
    browse: string;
    testFolder: string;
    testingFolder: string;
    folderTestSucceeded: string;
    portalPathNote: string;
    pathHint: string;
    webdavUrl: string;
    webdavHint: string;
    webdavUrlPlaceholder: string;
    webdavUsername: string;
    webdavPassword: string;
    webdavSave: string;
    testConnection: string;
    cloudTestHint: string;
    webdavTestHint: string;
    webdavTestAccessibility: string;
    allowInsecureHttp: string;
    allowInsecureHttpHint: string;
    cleartextSyncWarningWebdav: string;
    cleartextSyncWarningCloud: string;
    invalidUrlHttp: string;
    cloudUrl: string;
    cloudHint: string;
    cloudToken: string;
    cloudTokenHint: string;
    cloudRememberToken: string;
    cloudRememberTokenHint: string;
    cloudSave: string;
    cloudProvider: string;
    cloudProviderSelfHosted: string;
    cloudProviderDropbox: string;
    cloudProviderCloudkit: string;
    cloudkitDesc: string;
    workspacesICloudDefaultOnly: string;
    calendarFeed: string;
    calendarFeedDesc: string;
    calendarFeedWarning: string;
    calendarFeedNone: string;
    calendarFeedCopy: string;
    calendarFeedGenerate: string;
    calendarFeedRegenerate: string;
    calendarFeedRevoke: string;
    dropboxAppKey: string;
    dropboxAppKeyHint: string;
    dropboxRedirectUri: string;
    dropboxStatus: string;
    dropboxConnected: string;
    dropboxNotConnected: string;
    dropboxConnect: string;
    dropboxDisconnect: string;
    dropboxTest: string;
    dropboxTestReachable: string;
    dropboxTestFailed: string;
    syncNow: string;
    syncing: string;
    syncQueued: string;
    lastSync: string;
    lastSyncSuccess: string;
    lastSyncConflict: string;
    lastSyncError: string;
    lastSyncConflicts: string;
    tasks: string;
    projects: string;
    lastSyncSkew: string;
    lastSyncAdjusted: string;
    lastSyncConflictIds: string;
    syncConflictKeptThisDevice: string;
    syncConflictKeptOtherDevice: string;
    syncConflictChanged: string;
    syncConflictDeleteRestore: string;
    syncConflictMore: string;
    syncHistory: string;
    syncHistoryBackend: string;
    syncHistoryType: string;
    syncHistoryDetails: string;
    recoverySnapshots: string;
    recoverySnapshotsDesc: string;
    recoverySnapshotsLoading: string;
    recoverySnapshotsEmpty: string;
    recoverySnapshotsRestore: string;
    recoverySnapshotsRestoreNamed: string;
    recoverySnapshotsConfirm: string;
    recoverySnapshotsConfirmTitle: string;
    recoverySnapshotsConfirmCancel: string;
    attachmentsCleanup: string;
    attachmentsCleanupDesc: string;
    attachmentsCleanupDescDevice: string;
    attachmentsCleanupDescFile: string;
    attachmentsCleanupLastRun: string;
    attachmentsCleanupNever: string;
    attachmentsCleanupPendingDeletes: string;
    attachmentsCleanupPendingDeletesClear: string;
    attachmentsCleanupPendingDeletesConfirm: string;
    attachmentsCleanupPendingDeletesConfirmAction: string;
    attachmentsCleanupPendingDeletesConfirmTitle: string;
    attachmentsCleanupRun: string;
    attachmentsCleanupRunning: string;
    archiveRetention: string;
    archiveRetentionDesc: string;
    archiveRetentionSafety: string;
    archiveRetentionCurrent: string;
    archiveRetentionDays: string;
    archiveRetentionDaysLabel: string;
    archiveRetentionNever: string;
    archiveRetentionSave: string;
    archiveRetentionInvalid: string;
    archiveRetentionSaveFailed: string;
    archiveRetentionConfirmTitle: string;
    archiveRetentionConfirmDescription: string;
    archiveRetentionConfirmAction: string;
    archiveRetentionCounts: string;
    archiveRetentionLegacyCount: string;
    archiveRetentionCandidates: string;
    archiveRetentionNoCandidates: string;
    archiveRetentionSection: string;
    syncEncryption: string;
    syncEncryptionDesc: string;
    syncEncryptionEnable: string;
    syncEncryptionUpgrade: string;
    syncEncryptionUpgradeWarning: string;
    syncEncryptionUpgradeUseLocal: string;
    syncEncryptionUpgradeUseLocalWarning: string;
    syncEncryptionReconciliationSummary: string;
    syncEncryptionReconciliationTasks: string;
    syncEncryptionReconciliationProjects: string;
    syncEncryptionReconciliationSections: string;
    syncEncryptionReconciliationAreas: string;
    syncEncryptionReconciliationPeople: string;
    syncEncryptionReconciliationSettings: string;
    syncEncryptionReconciliationAttachments: string;
    syncEncryptionErrorLegacy: string;
    syncEncryptionErrorReconciliation: string;
    syncEncryptionErrorTrustedLocal: string;
    syncEncryptionPassphrase: string;
    syncEncryptionPassphraseConfirm: string;
    syncEncryptionCurrentPassphrase: string;
    syncEncryptionNewPassphrase: string;
    syncEncryptionShowPassphrase: string;
    syncEncryptionGenerate: string;
    syncEncryptionGeneratedHint: string;
    syncEncryptionWarningLost: string;
    syncEncryptionWarningDevices: string;
    syncEncryptionErrorMismatch: string;
    syncEncryptionErrorWrongPassphrase: string;
    syncEncryptionErrorGeneric: string;
    syncEncryptionErrorRotationFirst: string;
    syncEncryptionErrorBackendRequired: string;
    syncEncryptionErrorBackendIncompatible: string;
    syncEncryptionErrorTransitionIncomplete: string;
    syncEncryptionCleanupDeferred: string;
    syncEncryptionNoEncryptedRemote: string;
    syncEncryptionLockedRecheckHint: string;
    syncEncryptionStateUnavailable: string;
    syncEncryptionRetry: string;
    syncEncryptionEnableBeforeFirstSyncHint: string;
    syncEncryptionProgressAttachments: string;
    syncEncryptionProgressDocuments: string;
    syncEncryptionStatusOn: string;
    syncEncryptionChange: string;
    syncEncryptionDisable: string;
    syncEncryptionDisableWarning: string;
    syncEncryptionDisableWarningNoBackend: string;
    syncEncryptionRemotePlaintextDesc: string;
    syncEncryptionEncryptLocation: string;
    syncEncryptionLockedTitle: string;
    syncEncryptionLockedDesc: string;
    syncEncryptionUnlock: string;
    syncEncryptionDecline: string;
    syncEncryptionPausedDesc: string;
    syncEncryptionCancel: string;
};

export type CloudProvider = 'selfhosted' | 'dropbox';


export type SyncEncryptionErrorKind =
    | 'wrong-passphrase'
    | 'rotation-first'
    | 'backend-required'
    | 'backend-incompatible'
    | 'transition-incomplete'
    | 'legacy-upgrade-required'
    | 'reconciliation-required'
    | 'trusted-local-required'
    | 'generic';

export type SyncEncryptionWarningKind = 'cleanup-deferred' | 'no-encrypted-remote';


export type SyncEncryptionController = {

    state: SyncEncryptionState | null;
    stateUnavailable: boolean;
    incompleteTransitionKind: SyncEncryptionTransitionKind | null;
    partlyEncrypted: boolean;
    confirmedFormatVersion: number | null;

    supported: boolean;


    pendingFirstSync: boolean;
    busy: boolean;
    progress: SyncEncryptionTransitionProgress | null;
    error: SyncEncryptionErrorKind | null;
    warning: SyncEncryptionWarningKind | null;
    upgradeReconciliation: SyncEncryptionUpgradeReconciliationDetails | null;
    clearError: () => void;
    clearWarning: () => void;
    retryState: () => Promise<void>;
    generatePassphrase: () => string;
    enable: (passphrase: string) => Promise<boolean>;
    upgrade: (passphrase: string, options?: SyncEncryptionUpgradeOptions) => Promise<boolean>;
    disable: () => Promise<boolean>;
    changePassphrase: (current: string, next: string) => Promise<boolean>;
    unlock: (passphrase: string) => Promise<boolean>;
    decline: () => Promise<void>;
};
export type DropboxTestState = 'idle' | 'success' | 'error';
export type SyncPreferences = SettingsSyncPreferences;


export type SyncConfigurationProps = {
    isTauri: boolean;
    isMacOS: boolean;
    syncBackend: SyncBackend;
    onSetSyncBackend: (backend: SyncBackend) => void;
    syncPath: string;
    onSyncPathChange: (value: string) => void;
    onSaveSyncPath: () => Promise<void> | void;
    onBrowseSyncPath: () => void;
    isTestingSyncPath: boolean;
    onTestSyncPath: () => Promise<void> | void;
    webdavUrl: string;
    webdavUsername: string;
    webdavPassword: string;
    webdavHasPassword: boolean;
    webdavAllowInsecureHttp: boolean;
    webdavUrlError: boolean;
    isSavingWebDav: boolean;
    isTestingWebDav: boolean;
    webdavTestState: 'idle' | 'success' | 'error';
    isTestingCloud: boolean;
    cloudTestState: 'idle' | 'success' | 'error';
    onWebdavUrlChange: (value: string) => void;
    onWebdavUsernameChange: (value: string) => void;
    onWebdavPasswordChange: (value: string) => void;
    onWebdavAllowInsecureHttpChange: (value: boolean) => void;
    onSaveWebDav: () => Promise<void> | void;
    onTestWebDavConnection: () => Promise<void> | void;
    cloudUrl: string;
    cloudUrlError: boolean;
    cloudToken: string;
    cloudRememberToken: boolean;
    cloudAllowInsecureHttp: boolean;
    cloudProvider: CloudProvider;
    dropboxConfigured: boolean;
    dropboxConnected: boolean;
    dropboxBusy: boolean;
    dropboxAuthInProgress: boolean;
    dropboxRedirectUri: string;
    dropboxTestState: DropboxTestState;
    onCloudUrlChange: (value: string) => void;
    onCloudTokenChange: (value: string) => void;
    onCloudRememberTokenChange: (value: boolean) => void;
    onCloudAllowInsecureHttpChange: (value: boolean) => void;
    onCloudProviderChange: (provider: CloudProvider) => void;
    onSaveCloud: () => Promise<void> | void;

    calendarFeedUrl: string | null;
    calendarFeedBusy: boolean;
    onCopyCalendarFeedUrl: () => Promise<void> | void;
    onGenerateCalendarFeed: () => Promise<void> | void;
    onRevokeCalendarFeed: () => Promise<void> | void;
    onConnectDropbox: () => Promise<void> | void;
    onDisconnectDropbox: () => Promise<void> | void;
    onTestDropboxConnection: () => Promise<void> | void;
    onTestCloudConnection: () => Promise<void> | void;
};

export type SyncStatusProps = {
    isSyncTargetValid: boolean;
    syncPreferences: AppSettings['syncPreferences'] | undefined;
    onUpdateSyncPreferences: (updates: Partial<SyncPreferences>) => Promise<void> | void;
    onSyncNow: () => Promise<void> | void;
    isSyncing: boolean;
    syncQueued: boolean;
    syncLastResult: 'success' | 'error' | null;
    syncLastResultAt: string | null;
    syncError: string | null;
    lastSyncDisplay: string;
    lastSyncStatus: AppSettings['lastSyncStatus'];
    lastSyncStats: AppSettings['lastSyncStats'] | null;
    lastSyncHistory: AppSettings['lastSyncHistory'] | null;
    conflictCount: number;
    lastSyncError?: string;
    snapshots: string[];
    isLoadingSnapshots: boolean;
    isRestoringSnapshot: boolean;
    describeSnapshotRestore: (snapshotFileName: string) => Promise<string>;
    onRestoreSnapshot: (snapshotFileName: string) => Promise<boolean | void> | boolean | void;
};

export type SettingsDiagnosticsProps = {
    loggingEnabled: boolean;
    analyticsHeartbeatAvailable: boolean;
    analyticsHeartbeatEnabled: boolean;
    logPath: string;
    onToggleLogging: () => void;
    onAnalyticsHeartbeatChange: (enabled: boolean) => Promise<void> | void;
    onClearLog: () => void;
    onSaveLog: () => void;
};

export type TransferAction =
    | null
    | 'export'
    | 'export:csv'
    | 'export:tasknotes'
    | 'restore'
    | 'merge'
    | 'import:todoist'
    | 'import:ticktick'
    | 'import:dgt'
    | 'import:omnifocus'
    | 'import:microsoft-todo'
    | 'import:mindwtr-csv';

export type SettingsDataTransferProps = {
    transferAction: TransferAction;
    onExportBackup: () => Promise<void> | void;
    onExportCsv: () => Promise<void> | void;
    onExportTaskNotes: () => Promise<void> | void;
    onRestoreBackup: () => Promise<void> | void;
    onMergeBackup: () => Promise<void> | void;
    onImportTodoist: () => Promise<void> | void;
    onImportTickTick: () => Promise<void> | void;
    onImportDgt: () => Promise<void> | void;
    onImportOmniFocus: () => Promise<void> | void;
    onImportMicrosoftTodo: () => Promise<void> | void;
    onImportMindwtrCsv: () => Promise<void> | void;
};

export type SettingsAttachmentsProps = {
    attachmentsLastCleanupDisplay: string;
    pendingRemoteDeleteCount: number;
    onClearPendingRemoteDeletes: () => Promise<void> | void;
    onRunAttachmentsCleanup: () => Promise<void> | void;
    isCleaningAttachments: boolean;
};

export type SettingsSyncPageProps = { t: SettingsSyncLabels; encryption: SyncEncryptionController }
    & SyncConfigurationProps
    & SyncStatusProps;

export type SettingsDataPageProps = { t: SettingsSyncLabels; isTauri: boolean }
    & SettingsDiagnosticsProps
    & SettingsDataTransferProps
    & SettingsAttachmentsProps
    & { onAddGettingStartedContent: () => Promise<void> | void };
