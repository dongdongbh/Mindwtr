import { describe, expect, it } from 'vitest';

import { sanitizeLogContext } from './log-sanitize';


const RELEASE_CHECK_FIELD_NAMES = [
    'linkType',
    'aheadMinutes',
    'waitedHours',
    'shown', 'combined', 'pauseMinutes', 'afterStart',
    'minutes',
    'owner',
    'sent',

    'staleTaskCount', 'staleProjectCount',
    'pruned',
    'askedNow',
    'asked', 'later',
    'adopted', 'rowsBefore', 'rowsAfter',
    'presentation', 'adoptedFields', 'conflicts', 'importRunning',
    'section', 'grouping', 'collapsed', 'refresh',

    'entityType',

    'eventInset', 'nativeInset', 'widgetUpdated',


    'version',
    'target',
    'completionSource', 'scope', 'writeScope',
    'originalViewport', 'currentViewport', 'originalArea', 'currentArea', 'originalRow', 'currentRow',
    'rebaseReason', 'columnOrdinal', 'originalColumn', 'currentColumn',
    'validity', 'x', 'y', 'height',
    'globalCount', 'hiddenByAreaCount',

    'entries', 'writes',

    'cleaned',
    'removed',


    'sectionDefaults',

    'missing',

    'restored',

    'mergedTasks', 'mergedFields', 'sameFieldConflicts', 'syncWins', 'storedWins',

    'held', 'attempts', 'attempt',
    'tasksWithBoardOrder',
    'waitingSinceCount',
    'taskFields', 'projectFields', 'settingsFields',

    'job', 'reminders',

    'toast',

    'copied',


    'destination', 'selection',


    'result',


    'bytes',
    'version',
    'excludedProjectCount',
    'selectionStatusCount',

    'adaptiveWaitMs',

    'delayMs', 'latenessMs', 'runtimeActive', 'editorPause', 'minIntervalMs', 'success',

    'fields',

    'withheldStampCount',

    'group',


    'allowWrite', 'allowArchive', 'allowDelete', 'allowAttachFiles', 'port', 'category', 'size',


    'step', 'gateWaitMs',

    'accounts', 'birthTime',

    'includeStartDates',

    'nullEntries', 'untitledTasks', 'untitledProjects', 'untitledSections', 'unnamedAreas', 'missingCreatedAt', 'orphanSections',


    'commitPublishMs', 'storePublish', 'slices', 'longestSliceMs', 'storeListeners', 'requeue',

    'storeRefresh',


    'service',


    'requireStrongEtag', 'httpStatus',

    'requestClass', 'comparison',
    'outgoingTasksSig', 'outgoingProjectsSig', 'outgoingSectionsSig', 'outgoingAreasSig', 'outgoingPeopleSig', 'outgoingSettingsSig',
    'priorRemoteTasksSig', 'priorRemoteProjectsSig', 'priorRemoteSectionsSig', 'priorRemoteAreasSig', 'priorRemotePeopleSig', 'priorRemoteSettingsSig',

    'sourceMiB', 'libraryMiB', 'seconds', 'nativePeakMiB', 'javaPeakMiB',

    'encrypted', 'retained',

    'migrations',

    'candidates', 'attached', 'unreadable',

    'adopted', 'refused',

    'requested', 'rearmed', 'skipped', 'failed', 'bootEnabled', 'exactAllowed', 'kept',

    'rendererRun', 'navigationSequence', 'previousView', 'nextView', 'actualView',
    'taskCountBucket', 'projectCountBucket', 'trashCountBucket', 'historyCountBucket',
    'referenceCountBucket', 'boardCountBucket', 'density', 'showDetails', 'editorOpen', 'documentVisibility',

    'currentNavigationSequence', 'activitySequence', 'activity', 'attachMode', 'callbackCount', 'widthChangeCount',
    'width', 'measured', 'todayVisible', 'zoom', 'filteredCountBucket', 'visibleCountBucket',
    'sequentialProjectCountBucket', 'sequentialResultCountBucket',


    'source', 'documentFocused', 'activationSupported', 'activationActive', 'clipboardAvailable', 'errorKind',

    'inputTrusted', 'inputKind',


    'axis', 'collapsedCount',

    'publishMode', 'canPublishTrustedLocal',
    'command', 'outcome', 'reads', 'maxWaitMs', 'count',
    'alarms',
    'localOnlyTasks', 'remoteOnlyTasks', 'differingTasks',
    'localOnlyProjects', 'remoteOnlyProjects', 'differingProjects',
    'localOnlySections', 'remoteOnlySections', 'differingSections',
    'localOnlyAreas', 'remoteOnlyAreas', 'differingAreas',
    'localOnlyPeople', 'remoteOnlyPeople', 'differingPeople',
    'settingsDiffer', 'missingOrUnhashedAttachments', 'mismatchedAttachments',


    'applied',

    'lists',


    'enabled',
    'retryCount',

    'importedCount', 'failedCount',

    'affectedCount',

    'owed',

    'queued', 'saved', 'left',

    'slot',

    'found',


    'trigger',


    'calendarCount', 'eventCount', 'allDayCount', 'timedCount',
    'allDayNonMidnightCount', 'localDayAheadCount', 'localDayBehindCount',
    'nativeColorCount', 'fallbackColorCount',


    'forwardedEventCount',


    'method', 'cause', 'dropped', 'settled', 'databaseCheck',


    'retainedSectionCount',

    'taskCount', 'projectCount', 'sectionCount',

    'checklistCount', 'attachmentCount',


    'fixtureId', 'durationMs',
    'statusIncluded', 'associationCount', 'dateCount', 'failureClass',
    'matchCount', 'acceptedCount', 'droppedCount',
    'snapshotVersion', 'publishedCount', 'omittedCount', 'exactLinkCount',

    'appVersion', 'buildVersion', 'exceptionType',

    'deliveryKind',

    'captureMode', 'diagnosticTruncated', 'debugLoggingEnabled', 'breadcrumbCount', 'breadcrumbs',

    'cardKind', 'exportMethod', 'failureStage', 'errorType', 'nativeCode',
    'workspace', 'stage', 'errno',
    'table',

    'state',
    'provider', 'timeoutMs', 'partCount',
    'taskRemindersEnabled', 'morningDigestEnabled', 'eveningDigestEnabled',

    'page', 'integrationsLoadEnabled', 'syncLoadEnabled', 'advancedLoadEnabled',

    'route', 'elapsedMs', 'moduleElapsedMs',

    'requestedShortcut', 'appliedShortcut',

    'limit', 'fresh',

    'scheduled', 'cancelled',

    'keptAside', 'openedAsTarget', 'rewrappedWithOriginalName', 'hadJournal',
    'remoteOnlyAttachments', 'unverifiedAttachments', 'unreferencedAttachments',
    'groups',

    'tagged', 'replaced', 'taggedRemoved',
    'releaseCheck', 'backend', 'statusPublished', 'lastSyncAt', 'lastSyncStatus',
    'artifact', 'cloudProvider', 'scheme', 'host', 'delivery', 'deduped',

    'surface',
    'platform', 'total', 'multiDay', 'allDay', 'spanning',
    'presenceDue', 'hasScope', 'check', 'skipped', 'publication',

    'checked', 'cleared', 'complete',
    'remembered', 'starred', 'explicitStatus',

    'decision', 'registered', 'storedInterval', 'interval', 'appState',

    'kind', 'entity', 'fireAt', 'path', 'error',
    'deferred', 'ids',

    'limitBytes', 'bodyBytes',

    'id',

    'batches',

    'count',

    'hiddenCount',


    'order',

    'connectTimeoutMs',

    'horizonMs', 'remainingMs',

    'reason', 'detail',

    'items', 'outcome',

    'goal', 'beside',

    'editor', 'capture', 'processing', 'ingested',

    'store', 'fallback',

    'fromVersion', 'toVersion',
    'modeset', 'nvidiaMajor',

    'engine', 'cache', 'load',

    'rows',

    'replies',

    'mode',

    'direction',

    'window',

    'legacyWidgetCount',

    'focusItems', 'todayItems', 'totalItems',

    'nextItems', 'inboxItems', 'listKind', 'available',

    'collectionBytes',

    'action', 'focusCount', 'timerPhase', 'timerRunning',

    'operation', 'tasks', 'projects', 'sections', 'areas', 'checklistItems', 'standaloneTasks',


    'format', 'artifactKind',

    'retryAfterMs', 'view',

    'status',


    'family', 'boldFace',

    'rnState', 'backupTasks', 'sqliteTasks', 'mergedTasks', 'tasksFromBackup',


    'stage', 'type', 'providerReady', 'dataReady', 'disabled',
    'code',
    'fileCount', 'candidateCount', 'attachedCount', 'skippedCount',


    'source', 'play', 'badge', 'notice', 'diagnostics', 'channel', 'request', 'optedOut',

    'installer',

    'captureRun', 'captureAttempt', 'phase', 'appliedInset', 'avoidanceEnabled',
    'expanded', 'autoRecord', 'inputMounted', 'focusTracked',
    'windowWidth', 'windowHeight', 'screenWidth', 'screenHeight',
    'imeVisible', 'imeMetricsX', 'imeMetricsY', 'imeMetricsWidth', 'imeMetricsHeight',
    'imeEventX', 'imeEventY', 'imeEventWidth', 'imeEventHeight',
    'inputX', 'inputY', 'inputWidth', 'inputHeight', 'inputBottom',

    'waitMs',

    'attachmentId',

    'taxonomyKind',

    'heldMs',

    'overWork',
    'published', 'downloaded',
    'dueLeadMinutes', 'startLeadMinutes',

    'repaired', 'ms',

    'migrated', 'fossBuild', 'credentialCopy',
    'sentRows', 'totalRows', 'deletedRows', 'purgedGoneRows', 'vanishedLiveRows',
    'retryAfterMs', 'nextRetryMs', 'baselineTrimmed', 'readPosition',
    'panel', 'focusLanded', 'focusTo', 'afterMs',
    'itemsAtTop', 'desktopWindow', 'desktopPointer',
    'writer',
    'rule', 'monthCount',
    'typedActions', 'checklistActions', 'projectDatesSet', 'projectAttachments', 'conversion', 'keptRows', 'keptRemoved', 'deleted', 'keptLive', 'sealed', 'failed',
    'hashed',
    'errorName',
    'interface', 'pathStatus', 'expensive', 'constrained', 'reused', 'privateAddress', 'suppressed', 'queuedMs',
    'side',
    'strategy',
    'ask',
    'files', 'bytesRead',
    'ownFileName',
];

describe('release diagnostics field names', () => {
    it('preserves the month-limited recurrence receipt', () => {
        const receipt = { releaseCheck: 'v1.4.1/recurrence-only-in-months', rule: 'monthly', monthCount: '4', outcome: 'advanced' };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });
    it('preserves the OpenAI-compatible provider split receipt', () => {
        for (const credentialCopy of ['copied', 'skipped', 'failed', 'kept-for-speech']) {
            const receipt = { releaseCheck: 'v1.4.0/ai-openai-compatible-split', migrated: 'true', fossBuild: 'false', credentialCopy };
            expect(sanitizeLogContext(receipt)).toEqual(receipt);
        }
    });
    it('preserves the v1.4.0 encryption leftover and settings restore receipts', () => {
        for (const receipt of [
            { releaseCheck: 'v1.4.0/encryption-retry-leftovers', operation: 'change-passphrase', keptAside: '1', openedAsTarget: '2', rewrappedWithOriginalName: '3' },
            { releaseCheck: 'v1.4.0/sync-opted-out-settings-restored', restored: '6', groups: 'device-local,appearance,language,savedFilters' },
        ]) {
            expect(sanitizeLogContext(receipt)).toEqual(receipt);
        }
    });
    it('preserves the content-free widget launch acknowledgement and recovery receipts', () => {
        for (const stage of ['acknowledged', 'fallback', 'cancelled']) {
            const receipt = { releaseCheck: 'v1.3.8/widget-launch-destination', stage, outcome: 'preserved-draft' };
            expect(sanitizeLogContext(receipt)).toEqual(receipt);
        }
    });
    it('preserves the saved taxonomy persistence proof without token content', () => {
        const receipt = { releaseCheck: 'v1.3.7/saved-taxonomy', taxonomyKind: 'context', operation: 'create', outcome: 'persisted' };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });
    it('preserves the content-free iOS File Sync attachment pass receipt', () => {
        const receipt = { releaseCheck: 'v1.3.9/ios-file-sync-attachments', phase: 'post-merge', outcome: 'updated', published: '1', downloaded: '2' };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });
    it('preserves the content-free iOS background sync hold receipt', () => {
        const started = { releaseCheck: 'v1.3.7/ios-background-sync-hold', source: 'app-left' };
        const ended = { releaseCheck: 'v1.3.7/ios-background-sync-hold', outcome: 'expired', heldMs: '29000' };
        expect(sanitizeLogContext(started)).toEqual(started);
        expect(sanitizeLogContext(ended)).toEqual(ended);
    });
    it('preserves the content-free windowless sync timer receipt', () => {
        const receipt = {
            releaseCheck: 'v1.3.7/windowless-sync', documentVisibility: 'hidden', delayMs: '900000',
            latenessMs: '25000', runtimeActive: 'true', editorPause: 'false', outcome: 'requested',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });
    it('preserves the bounded WebDAV setup probe receipt', () => {
        const receipt = {
            releaseCheck: 'v1.3.5/webdav-setup-probe', phase: 'compatibility', outcome: 'failed',
            reason: 'http', requireStrongEtag: 'false', httpStatus: '401',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });
    it('preserves the content-free start-only recurrence receipt', () => {
        const receipt = { releaseCheck: 'v1.3.5/start-only-recurrence', outcome: 'generated', count: 1 };
        expect(sanitizeLogContext(receipt)).toEqual({ ...receipt, count: '1' });
    });

    it.each(['deleted', 'restored'])('preserves content-free Inbox bulk Trash %s acknowledgement fields', outcome => {
        const receipt = { releaseCheck: 'v1.3.5/ios-inbox-bulk-trash', count: 2, outcome };
        expect(sanitizeLogContext(receipt)).toEqual({ ...receipt, count: '2' });
    });

    it('preserves the content-free native Pomodoro SQL confirmation', () => {
        const receipt = { releaseCheck: 'v1.3.5/ios-pomodoro-credit', outcome: 'confirmed' };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });
    it('preserves the fixed iOS legacy secret retirement receipt', () => {
        const receipt = { releaseCheck: 'v1.3.5/ios-legacy-secret-retirement', operation: 'legacy-secret-retirement', outcome: 'delivered' };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves the fixed iOS device storage delivery receipt', () => {
        const receipt = { releaseCheck: 'v1.3.5/ios-device-storage', operation: 'device-storage', outcome: 'delivered' };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves the closed native Board geometry numeric records and fractional precision', () => {
        const finite = { validity: 'finite', x: 0.125, y: 12.0000001, width: 342.5, height: 53.25 };
        const missing = { validity: 'missing', x: 0, y: 0, width: 0, height: 0 };
        const nonfinite = { ...missing, validity: 'nonfinite' };
        const context = {
            releaseCheck: 'v1.3.9/ios-board-drag-geometry', reason: 'geometry-area',
            originalViewport: finite, currentViewport: finite, originalArea: finite, currentArea: finite,
            originalRow: missing, currentRow: nonfinite,
            rebaseReason: 'not-recorded', columnOrdinal: -1, originalColumn: missing, currentColumn: missing,
        };
        for (const reason of [context.reason, 'geometry-scroll-roundoff-rebased', 'geometry-scroll-height-roundoff-rebased']) {
            const exported = sanitizeLogContext({ ...context, reason });
            expect(exported?.releaseCheck).toBe(context.releaseCheck);
            expect(exported?.reason).toBe(reason);
            for (const field of ['originalViewport', 'currentViewport', 'originalArea', 'currentArea', 'originalRow', 'currentRow', 'originalColumn', 'currentColumn'] as const) {
                expect(JSON.parse(exported?.[field] ?? 'null')).toEqual(context[field]);
            }
            expect(exported?.rebaseReason).toBe('not-recorded');
            expect(exported?.columnOrdinal).toBe('-1');
        }
        const rejected = sanitizeLogContext({ ...context, rebaseReason: 'column-size', columnOrdinal: 2,
            originalColumn: finite, currentColumn: { ...finite, height: 53.25000000000001 } });
        expect(rejected?.rebaseReason).toBe('column-size');
        expect(rejected?.columnOrdinal).toBe('2');
        expect(JSON.parse(rejected?.currentColumn ?? 'null').height).toBe(53.25000000000001);
    });

    it.each(['created', 'already-created', 'destination-unavailable', 'invalid-destination'])('preserves capture destination %s evidence', outcome => {
        const receipt = { releaseCheck: 'v1.3.9/android-capture-destination', kind: 'audio', destination: 'area', outcome };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves content-free sync encryption upgrade reconciliation diagnostics', () => {
        const mismatchReceipt = {
            releaseCheck: 'v1.4.0/sync-encryption-upgrade-reconcile',
            outcome: 'reconciliation-required',
            publishMode: 'strict',
            reason: 'document-mismatch',
            canPublishTrustedLocal: 'true',
            localOnlyTasks: '2',
            remoteOnlyTasks: '1',
            differingTasks: '3',
            localOnlyProjects: '0',
            remoteOnlyProjects: '0',
            differingProjects: '0',
            localOnlySections: '0',
            remoteOnlySections: '0',
            differingSections: '0',
            localOnlyAreas: '0',
            remoteOnlyAreas: '0',
            differingAreas: '0',
            localOnlyPeople: '0',
            remoteOnlyPeople: '0',
            differingPeople: '0',
            settingsDiffer: 'true',
        };
        expect(sanitizeLogContext(mismatchReceipt)).toEqual(mismatchReceipt);
        const upgradedReceipt = {
            releaseCheck: 'v1.4.0/sync-encryption-upgrade-reconcile',
            outcome: 'upgraded',
            publishMode: 'trusted-local',
        };
        expect(sanitizeLogContext(upgradedReceipt)).toEqual(upgradedReceipt);
    });

    it('preserves the content-free kept remote attachments upgrade receipt', () => {
        const receipt = {
            releaseCheck: 'v1.4.1/encryption-upgrade-keeps-remote-attachments',
            outcome: 'upgraded',
            publishMode: 'trusted-local',
            remoteOnlyAttachments: '1',
            unverifiedAttachments: '0',
            unreferencedAttachments: '0',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves the content-free resumed encryption upgrade receipt', () => {
        const receipt = {
            releaseCheck: 'v1.4.1/encryption-upgrade-resume-finished',
            outcome: 'finished-remote-upgraded',
            hadJournal: 'true',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves the content-free encryption transition read retry receipt', () => {
        const receipt = { releaseCheck: 'v1.4.1/encryption-transition-read-retry', kind: 'artifact', attempt: '2' };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves Linux WebKit DMABUF startup diagnostics', () => {
        const receipt = {
            releaseCheck: 'v1.4.0/linux-webkit-dmabuf',
            outcome: 'dmabuf-enabled',
            reason: 'nvidia-kms-ready',
            modeset: 'true',
            nvidiaMajor: '620',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves the read-check direct stable JSON comparison receipt', () => {
        const receipt = {
            releaseCheck: 'v1.4.1/sync-read-check-json-compare',
            backend: 'webdav',
            outcome: 'unchanged',
            hashed: 'false',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves the iOS sync yields core receipt', () => {
        const receipt = {
            releaseCheck: 'v1.4.1/ios-sync-yields-core',
            command: 'syncStored',
            outcome: 'yielded',
            reads: '5',
            writes: '1',
            maxWaitMs: '12',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves the iOS delivered 1.3.x reminder cleanup receipt', () => {
        const receipt = {
            releaseCheck: 'v1.4.1/ios-rn-delivered-reminder-cleanup',
            outcome: 'retired',
            count: '2',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves the iOS background due badge refresh receipt', () => {
        const receipt = {
            releaseCheck: 'v1.4.1/ios-background-due-badge',
            source: 'background-sync',
            outcome: 'applied',
            count: '2',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('preserves the calendar push comparison receipt', () => {
        const receipt = {
            releaseCheck: 'v1.4.2/calendar-push-unchanged',
            mode: 'full', unchanged: '12', updated: '1', created: '0', removed: '0', failed: '1', unlisted: '0',
            differs: 'end,notes',
            error: 'The host operation timed out; CANCELLED: Calendar push was cancelled',
        };
        expect(sanitizeLogContext(receipt)).toEqual(receipt);
    });

    it('survive the log sanitizer intact', () => {
        const probe = Object.fromEntries(RELEASE_CHECK_FIELD_NAMES.map((name) => [name, 'probe-value']));
        const sanitized = sanitizeLogContext(probe) ?? {};
        const redacted = RELEASE_CHECK_FIELD_NAMES.filter((name) => sanitized[name] !== 'probe-value');
        expect(redacted).toEqual([]);
    });

    it('fails for a name the sanitizer redacts by substring', () => {
        expect(sanitizeLogContext({ skippedPasses: 'a,b' })?.skippedPasses).toBe('[redacted]');
    });
});
