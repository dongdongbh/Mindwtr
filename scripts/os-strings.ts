import { readFileSync } from 'fs';
import { en } from '../packages/core/src/i18n/locales/en';

type Dictionary = Record<string, string>;
type CatalogEntry = readonly [catalogKey: string, coreKey: string];
type Catalog = { path: string; kind: 'strings' | 'phrases' | 'infoPlist'; plist?: string; entries: readonly CatalogEntry[] };

const LIST_NAMES: CatalogEntry[] = [
    ['Inbox', 'nav.inbox'],
    ['Focus', 'agenda.title'],
    ['Waiting', 'status.waiting'],
    ['Someday', 'status.someday'],
    ['Projects', 'nav.projects'],
    ['Review', 'nav.review'],
    ['Calendar', 'nav.calendar'],
    ['Next', 'status.next'],
];

const APP_INTENTS: CatalogEntry[] = [
    ...LIST_NAMES,
    ['Add Task', 'nav.addTask'],
    ['Opens Mindwtr quick capture.', 'os.intent.openQuickCaptureDescription'],
    ['Open Task', 'os.intent.openTask'],
    ['Opens a Mindwtr task.', 'os.intent.openTaskDescription'],
    ['Mindwtr List', 'os.intent.listType'],
    ['List', 'os.intent.list'],
    ['Task', 'taskEdit.title'],
    ['Note', 'os.intent.note'],
    ['Tags', 'taskEdit.tagsLabel'],
    ['Project', 'taskEdit.projectLabel'],
    ['Due date', 'os.intent.dueDate'],
    ['Start date', 'os.intent.startDate'],
    ['Capture to Mindwtr', 'os.intent.captureTitle'],
    ['Captures a task into the Mindwtr Inbox for later processing.', 'os.intent.captureDescription'],
    ['Capture ${task}', 'os.intent.captureSummary'],
    ['Tell Mindwtr what to capture.', 'os.intent.captureEmpty'],
    ['Review it in Mindwtr.', 'os.intent.captureDone'],
    ['Open Mindwtr List', 'os.intent.openListTitle'],
    ['Opens a Mindwtr GTD list or workflow view.', 'os.intent.openListDescription'],
    ['Open ${list}', 'os.intent.openSummary'],
    ['Opening %@ in Mindwtr.', 'os.intent.openingList'],
    ['Saved List', 'os.intent.savedList'],
    ['Open Mindwtr Saved List', 'os.intent.openSavedListTitle'],
    ['Opens a saved Focus filter, including context filters. Save the filter and open Mindwtr once to refresh the available lists.', 'os.intent.openSavedListDescription'],
    ['That saved list is unavailable. Open Mindwtr to refresh it, then choose a saved list again.', 'os.intent.savedListUnavailable'],
    ['Opening your saved list in Mindwtr.', 'os.intent.openingSavedList'],
    ['Tell Mindwtr what to add.', 'os.intent.addEmpty'],
    ['Mindwtr could not save the task. Open the app and try again.', 'os.intent.addFailed'],
    ['Add to Mindwtr', 'os.intent.addTitle'],
    ['Silently adds a task to Mindwtr without opening the app. It can file into a project. The item appears the next time Mindwtr opens.', 'os.intent.addDescription'],
    ['Add ${task} to Mindwtr', 'os.intent.addSummary'],
    ['Added to Mindwtr.', 'os.intent.added'],
    ['Mindwtr Task List', 'os.intent.taskListType'],
    ['Get Mindwtr Tasks is off while App Lock is on. Turn off App Lock in Mindwtr Settings to use it.', 'os.intent.getTasksLocked'],
    ['Mindwtr Task', 'os.intent.taskType'],
    ['%lld tasks', 'os.intent.taskCount'],
    ['%@ · Due %@', 'os.intent.taskSubtitleDue'],
    ['Get Mindwtr Tasks', 'os.intent.getTasksTitle'],
    ['Reads up to 50 tasks from a Mindwtr list, as of the last time Mindwtr was open. When Project is set, it is read instead of the list. Never opens the app.', 'os.intent.getTasksDescription'],
    ['Get tasks from ${list}, overridden by ${project} if set', 'os.intent.getTasksSummary'],
    ['That project is not in the current Mindwtr snapshot. Open Mindwtr to refresh it.', 'os.intent.projectMissing'],
    ['More than one project has that name. Open Mindwtr and choose the project there.', 'os.intent.projectAmbiguous'],
    ['No tasks found. Open Mindwtr to refresh this list.', 'os.intent.noTasks'],
    ['Found %lld task(s).', 'os.intent.found'],
    ['Found %lld task(s) in a stale snapshot. Open Mindwtr to refresh it.', 'os.intent.foundStale'],
    ['Found %lld task(s); %lld eligible task(s) from this list were omitted by the snapshot limit.', 'os.intent.foundOmittedList'],
    ['Found %lld task(s); %lld eligible task(s) from this project were omitted by the snapshot limit.', 'os.intent.foundOmittedProject'],
    ['Found %lld task(s) in a stale snapshot; %lld eligible task(s) from this list were omitted. Open Mindwtr to refresh it.', 'os.intent.staleOmittedList'],
    ['Found %lld task(s) in a stale snapshot; %lld eligible task(s) from this project were omitted. Open Mindwtr to refresh it.', 'os.intent.staleOmittedProject'],
    ['Found %lld task(s) at the snapshot limit. This list may contain more tasks.', 'os.intent.foundLimitList'],
    ['Found %lld task(s) at the snapshot limit. This project may contain more tasks.', 'os.intent.foundLimitProject'],
    ['Found %lld task(s) at the limit in a stale snapshot. This list may contain more tasks. Open Mindwtr to refresh it.', 'os.intent.staleLimitList'],
    ['Found %lld task(s) at the limit in a stale snapshot. This project may contain more tasks. Open Mindwtr to refresh it.', 'os.intent.staleLimitProject'],
    ['Capture Task', 'os.shortcut.captureTask'],
    ['Open List', 'os.shortcut.openList'],
    ['Open Mindwtr to use reminders. This action requires App Lock to be off.', 'os.reminderIntent.unavailable'],
    ['Mindwtr supports creating Inbox tasks and changing their due dates.', 'os.reminderIntent.unsupported'],
    ['Enter a title for the Mindwtr task.', 'os.reminderIntent.invalidTitle'],
    ['Give Mindwtr a complete due date.', 'os.reminderIntent.invalidDate'],
    ['The Mindwtr task list has changed. Choose the task again.', 'os.reminderIntent.stale'],
    ['That task is unavailable. Open Mindwtr to find it.', 'os.reminderIntent.missing'],
    ['Mindwtr couldn\'t search all tasks. Choose the task in Mindwtr.', 'os.reminderIntent.incomplete'],
    ['More than one Mindwtr task matches that name. Choose the task in Mindwtr.', 'os.reminderIntent.ambiguous'],
    ['Mindwtr could not finish the request. Open the app and try again.', 'os.reminderIntent.failed'],
    ['Mindwtr couldn\'t confirm the save. Check the task in Mindwtr before trying again.', 'os.reminderIntent.unconfirmed'],
    ['Standard', 'os.reminderIntent.standardList'],
    ['Arrive', 'os.reminderIntent.arrive'],
    ['Depart', 'os.reminderIntent.depart'],
    ['Location', 'taskEdit.locationLabel'],
    ['Create Mindwtr Reminder', 'os.reminderIntent.createTitle'],
    ['Creates a task in the Mindwtr Inbox with an optional due date.', 'os.reminderIntent.createDescription'],
    ['Added to the Mindwtr Inbox.', 'os.reminderIntent.created'],
    ['Change Mindwtr Reminder Due Date', 'os.reminderIntent.changeDueTitle'],
    ['Sets or clears the due date of a Mindwtr task.', 'os.reminderIntent.changeDueDescription'],
    ['Updated the Mindwtr task’s due date.', 'os.reminderIntent.changedDue'],
];

const APP_PHRASES: CatalogEntry[] = [
    ['Capture in ${applicationName}', 'os.phrase.captureIn'],
    ['Add to ${applicationName}', 'os.phrase.addTo'],
    ['Create a task in ${applicationName}', 'os.phrase.createTask'],
    ['Open ${applicationName}', 'os.phrase.open'],
    ['Open a list in ${applicationName}', 'os.phrase.openList'],
    ['Show ${applicationName}', 'os.phrase.show'],
    ['Add a task in ${applicationName}', 'os.phrase.addTask'],
    ['Open quick capture in ${applicationName}', 'os.phrase.openQuickCapture'],
];

const APP_INFO_PLIST: CatalogEntry[] = [
    ['Add task', 'os.quickAction.addTask'],
    ['Add task to Inbox', 'os.quickAction.addTaskSubtitle'],
    ['Focus', 'agenda.title'],
    ['Open Focus view', 'os.shortcut.focusLong'],
    ['Calendar', 'nav.calendar'],
    ['Open Calendar view', 'os.shortcut.calendarLong'],
    ['NSMicrophoneUsageDescription', 'os.permission.microphone'],
    ['NSRemindersUsageDescription', 'os.permission.reminders'],
    ['NSRemindersFullAccessUsageDescription', 'os.permission.reminders'],
    ['NSCalendarsUsageDescription', 'os.permission.calendars'],
    ['NSCalendarsFullAccessUsageDescription', 'os.permission.calendars'],
    ['NSFaceIDUsageDescription', 'os.permission.faceId'],
];

const WIDGETS: CatalogEntry[] = [
    ['Add Task', 'nav.addTask'],
    ['Open quick capture', 'os.widget.openQuickCapture'],
    ['Open Mindwtr quick capture', 'os.openQuickCapture'],
    ['Opens Mindwtr quick capture.', 'os.intent.openQuickCaptureDescription'],
    ['Compact', 'os.widget.compact'],
    ['A compact Mindwtr Focus list', 'os.widget.compactDescription'],
    ['Focus', 'agenda.title'],
    ['Current focused task', 'os.widget.focusDescription'],
    ['List', 'os.intent.list'],
    ['Mindwtr List', 'os.intent.listType'],
    ['Choose the Mindwtr list this widget shows.', 'os.widget.listDescription'],
    ['Open Task', 'os.intent.openTask'],
    ['Opens a Mindwtr task.', 'os.intent.openTaskDescription'],
    ['Complete Mindwtr Task', 'os.widget.completeTitle'],
    ['Queues a Mindwtr task for completion.', 'os.widget.completeDescription'],
    ['Undo Mindwtr Task Completion', 'os.widget.undoTitle'],
    ['Cancels a queued Mindwtr task completion.', 'os.widget.undoDescription'],
    ['Focus tasks and quick capture', 'os.widget.focusTasksDescription'],
    ['Today\'s Focus', 'agenda.todaysFocus'],
    ['Inbox', 'nav.inbox'],
    ['Today', 'quickDate.today'],
    ['No tasks', 'board.noTasks'],
    ['Quick capture', 'widget.capture'],
    ['Complete', 'os.notification.complete'],
    ['Undo', 'common.undo'],
];

const WATCH: CatalogEntry[] = [
    ['Capture', 'os.shortcut.captureShort'],
    ['Send recording', 'os.watch.sendRecording'],
    ['Retry recording', 'os.watch.retryRecording'],
    ['Speak to Capture', 'os.watch.speakToCapture'],
    ['What’s on your mind?', 'os.watch.capturePrompt'],
    ['Type', 'os.watch.type'],
    ['Edit capture', 'os.watch.editCapture'],
    ['Resend capture', 'os.watch.resendCapture'],
    ['Focus is clear', 'os.watch.focusClear'],
    ['Choose Focus tasks on your iPhone.', 'os.watch.chooseFocusTasks'],
    ['Focus', 'agenda.title'],
    ['These details are too large for the Watch. Open this task on your iPhone.', 'os.watch.detailsTooLarge'],
    ['Checklist', 'taskEdit.checklist'],
    ['Complete', 'os.notification.complete'],
    ['Tomorrow', 'quickDate.tomorrow'],
    ['Task', 'taskEdit.title'],
    ['Break', 'pomodoro.phaseBreakShort'],
    ['watch.pomodoroFocus', 'pomodoro.phaseFocusShort'],
    ['Pause', 'common.pause'],
    ['Start', 'common.start'],
    ['Reset', 'common.reset'],
    ['Ready to capture', 'os.watch.readyToCapture'],
    ['Focus timer', 'os.watch.focusTimer'],
    ['Break timer', 'os.watch.breakTimer'],
    ['Mindwtr Focus', 'os.watch.widgetName'],
    ['See your current Focus timer or next Focus task.', 'os.watch.widgetDescription'],
    ['Capture in Mindwtr', 'os.watch.captureTitle'],
    ['Opens Mindwtr for dictation or audio capture.', 'os.watch.captureDescription'],
    ['Mindwtr is ready to capture.', 'os.watch.captureReady'],
    ['Start Mindwtr Focus Timer', 'os.watch.startTimerTitle'],
    ['Starts the current Mindwtr Pomodoro timer.', 'os.watch.startTimerDescription'],
    ['Starting the Mindwtr focus timer.', 'os.watch.startingTimer'],
    ['Start Focus Timer', 'os.shortcut.startFocusTimer'],
    ['Connect to your iPhone to continue.', 'os.watch.connectIphone'],
    ['Couldn’t save this item. Please try again.', 'os.watch.saveFailed'],
    ['Couldn’t start recording.', 'os.watch.recordingStartFailed'],
    ['Delivered', 'os.watch.delivered'],
    ['Mindwtr timer finished', 'os.watch.timerFinished'],
    ['Please shorten this capture before sending.', 'os.watch.shortenCapture'],
    ['Ready to focus?', 'os.watch.readyToFocus'],
    ['Recording is waiting for iPhone confirmation.', 'os.watch.recordingWaiting'],
    ['Recording saved for delivery', 'os.watch.recordingSavedDelivery'],
    ['Recording saved. It will retry when the connection changes.', 'os.watch.recordingSavedRetry'],
    ['Recording stopped unexpectedly.', 'os.watch.recordingStopped'],
    ['Saved for delivery', 'os.watch.savedDelivery'],
    ['Sent', 'os.watch.sent'],
    ['Time for a break.', 'os.watch.breakTime'],
    ['This checklist changed. Open Mindwtr on your iPhone.', 'os.watch.checklistChanged'],
    ['Saved on iPhone', 'os.watch.savedOnIphone'],
];

const WATCH_PHRASES: CatalogEntry[] = [
    ['Capture in ${applicationName}', 'os.phrase.captureIn'],
    ['Open ${applicationName} capture', 'os.phrase.openCapture'],
    ['Start a focus timer in ${applicationName}', 'os.phrase.startFocusTimer'],
    ['Start ${applicationName} focus', 'os.phrase.startFocus'],
];

const IOS_CATALOGS: Catalog[] = [
    { path: 'apps/ios-native/Localization/App/Localizable.xcstrings', kind: 'strings', entries: APP_INTENTS },
    { path: 'apps/ios-native/Localization/App/AppShortcuts.xcstrings', kind: 'phrases', entries: APP_PHRASES },
    { path: 'apps/ios-native/Localization/App/InfoPlist.xcstrings', kind: 'infoPlist', plist: 'apps/ios-native/App/Info.plist', entries: APP_INFO_PLIST },
    { path: 'apps/ios-native/Localization/Widgets/Localizable.xcstrings', kind: 'strings', entries: WIDGETS },
    { path: 'apps/mobile/targets/watch/Resources/Localizable.xcstrings', kind: 'strings', entries: WATCH },
    { path: 'apps/ios-native/Localization/Watch/AppShortcuts.xcstrings', kind: 'phrases', entries: WATCH_PHRASES },
    {
        path: 'apps/ios-native/Localization/Watch/InfoPlist.xcstrings', kind: 'infoPlist', plist: 'apps/mobile/targets/watch/Resources/Watch-Info.plist',
        entries: [['NSMicrophoneUsageDescription', 'os.permission.watchMicrophone']],
    },
];

const ANDROID_RESOURCES: Record<string, string> = {
    shortcut_add_task_long: 'os.shortcut.captureLong',
    shortcut_add_task_short: 'os.shortcut.captureShort',
    shortcut_add_task_details_long: 'os.shortcut.addTaskDetailsLong',
    shortcut_add_task_details_short: 'os.shortcut.addTaskDetailsShort',
    shortcut_open_focus_long: 'os.shortcut.focusLong',
    shortcut_open_focus_short: 'agenda.title',
    shortcut_open_search_long: 'os.shortcut.searchLong',
    shortcut_open_search_short: 'search.title',
    shortcut_open_calendar_long: 'os.shortcut.calendarLong',
    shortcut_open_calendar_short: 'nav.calendar',
    quick_settings_capture_tile_label: 'os.shortcut.captureShort',
    quick_settings_capture_tile_description: 'os.openQuickCapture',
    mindwtr_widget_description: 'os.widget.tasksDescription',
    mindwtr_quick_capture_widget_label: 'os.widget.quickCaptureLabel',
    mindwtr_quick_capture_widget_description: 'os.widget.quickCaptureDescription',
    export_backup_chooser_title: 'os.exportBackupChooser',
    kvaesitso_title: 'os.launcherSearch.title',
    kvaesitso_message: 'os.launcherSearch.message',
    kvaesitso_allow: 'settings.exactAlarmsAllow',
    kvaesitso_turn_off: 'os.launcherSearch.turnOff',
    kvaesitso_home_first: 'os.launcherSearch.homeFirst',
    kvaesitso_expose_first: 'os.launcherSearch.exposeFirst',
    kvaesitso_app_lock_on: 'os.launcherSearch.appLockOn',
    kvaesitso_task: 'search.resultTask',
    kvaesitso_project: 'search.resultProject',
};

export const ANDROID_OS_STRINGS_PATH = 'apps/android-native/scripts/os-strings.generated.json';

const FORMAT_TOKEN = /%(?:lld|@)|\$\{\w+\}/g;
const SLOT = /\{\{(\w+)\}\}/g;

function englishOf(coreKey: string): string {
    const value = en[coreKey];
    if (typeof value !== 'string') throw new Error(`os-strings: ${coreKey} is not in en.ts`);
    return value;
}

function toAppleFormat(entry: CatalogEntry, text: string): string {
    const [catalogKey, coreKey] = entry;
    const tokens = catalogKey.match(FORMAT_TOKEN) ?? [];
    const slots = [...englishOf(coreKey).matchAll(SLOT)].map((match) => match[1]);
    if (slots.length !== tokens.length) throw new Error(`os-strings: ${coreKey} has ${slots.length} slots but "${catalogKey}" has ${tokens.length}`);
    const positional = tokens.filter((token) => token.startsWith('%')).length > 1;
    return text.replace(SLOT, (whole, name: string) => {
        const index = slots.indexOf(name);
        if (index < 0) throw new Error(`os-strings: ${coreKey} uses an unknown slot ${whole}`);
        const token = tokens[index];
        return positional && token.startsWith('%') ? `%${index + 1}$${token.slice(1)}` : token;
    });
}

const isExplicitKey = (catalogKey: string) => /^[a-z]+(\.[A-Za-z]+)+$/.test(catalogKey);

function checkEnglish(catalog: Catalog, entry: CatalogEntry) {
    const [catalogKey, coreKey] = entry;
    const english = toAppleFormat(entry, englishOf(coreKey)).replace(/%\d+\$/g, '%');
    if (catalog.kind === 'infoPlist') {
        const plist = readFileSync(catalog.plist!, 'utf8');
        const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const shown = `<string>${escaped(english)}</string>`;
        if (!new RegExp(catalogKey === english ? shown : `<key>${escaped(catalogKey)}</key>\\s*${shown}`).test(plist)) {
            throw new Error(`os-strings: ${catalog.plist} no longer shows "${english}" for ${catalogKey}; update en.ts ${coreKey}`);
        }
        return;
    }
    if (isExplicitKey(catalogKey)) return;
    if (english !== catalogKey) throw new Error(`os-strings: en.ts ${coreKey} reads "${english}" but the Swift source key is "${catalogKey}"`);
    if (catalog.kind === 'phrases' && !catalogKey.includes('${applicationName}')) throw new Error(`os-strings: phrase "${catalogKey}" lacks the app name`);
}

function renderXcstrings(strings: Record<string, unknown>): string {
    const sorted = Object.fromEntries(Object.entries(strings).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return `${JSON.stringify({ sourceLanguage: 'en', strings: sorted, version: '1.0' }, null, 2).replace(/^(\s*"(?:[^"\\]|\\.)*"): /gm, '$1 : ')}\n`;
}

function renderCatalog(catalog: Catalog, translations: ReadonlyMap<string, Dictionary>): string {
    const strings: Record<string, unknown> = {};
    for (const entry of catalog.entries) {
        const [catalogKey, coreKey] = entry;
        checkEnglish(catalog, entry);
        if (catalogKey in strings) throw new Error(`os-strings: ${catalog.path} lists "${catalogKey}" twice`);
        const english = toAppleFormat(entry, englishOf(coreKey));
        const localizations: Record<string, unknown> = isExplicitKey(catalogKey) || (catalog.kind === 'infoPlist' && english !== catalogKey)
            ? { en: { stringUnit: { state: 'translated', value: english } } }
            : {};
        for (const [locale, dictionary] of [...translations].sort(([a], [b]) => (a < b ? -1 : 1))) {
            const translated = dictionary[coreKey];
            if (typeof translated !== 'string') continue;
            const value = toAppleFormat(entry, translated);
            if (catalog.kind === 'phrases' && !value.includes('${applicationName}')) {
                throw new Error(`os-strings: ${locale} ${coreKey} must keep {{appName}}`);
            }
            localizations[locale] = catalog.kind === 'phrases'
                ? { stringSet: { state: 'translated', values: [value] } }
                : { stringUnit: { state: 'translated', value } };
        }
        strings[catalogKey] = { extractionState: 'manual', ...(Object.keys(localizations).length > 0 ? { localizations } : {}) };
    }
    return renderXcstrings(strings);
}

function renderAndroid(translations: ReadonlyMap<string, Dictionary>): string {
    const resources = Object.fromEntries(Object.entries(ANDROID_RESOURCES).map(([name, coreKey]) => [name, {
        en: englishOf(coreKey),
        ...Object.fromEntries([...translations].sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([locale, dictionary]) => [locale, dictionary[coreKey] ?? englishOf(coreKey)])),
    }]));
    return `${JSON.stringify(resources, null, 2)}\n`;
}

export function renderOsStringFiles(translations: ReadonlyMap<string, Dictionary>): Map<string, string> {
    return new Map([
        ...IOS_CATALOGS.map((catalog) => [catalog.path, renderCatalog(catalog, translations)] as const),
        [ANDROID_OS_STRINGS_PATH, renderAndroid(translations)],
    ]);
}
