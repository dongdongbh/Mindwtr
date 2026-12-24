# Android native client

The native client is a Kotlin and Jetpack Compose app in `apps/android-native`. It replaces the React Native (RN) app in `apps/mobile` and must match it screen for screen. Every label on screen comes from core (`packages/core`), so the English labels below are the values in `packages/core/src/i18n/locales/en.ts`.

Every alert (questions, notices and errors) uses `ThemedAlert`, the native copy of RN's themed alert (`apps/mobile/components/themed-alert.tsx`): the same card, RN's button order, red for destructive buttons, tint for the last plain button, and buttons stacked when there are three. A tap outside the card or Back closes it, as RN's cancelable alert does.

## Launch for testing

- **Dev identity.** The debug build installs as `tech.dongdongbh.mindwtr.nativeclient.dev`. It has its own database (`mindwtr-native-dev.db`) and its own link scheme, `mindwtr-native-dev`. It never reads or replaces the RN app on the same phone.
- **Build.** From the repo root run `bun install --frozen-lockfile`, then `node apps/android-native/scripts/build-bundle.mjs`, then `./gradlew :app:assembleDebug --offline` in `apps/android-native/android`. The checks install the play debug APK from the Gradle output folder unless you pass an APK path.
- **One shared phone.** All device checks run on one shared test phone. Each script takes the adb serial as its first argument: `node apps/android-native/scripts/check-<name>-device.mjs <adb-serial> [apk]`.
- **The lock.** Each check first runs itself again under `flock` on a lock file for that serial (`apps/android-native/scripts/device-lock.mjs`). So two runs never share the phone. A second run prints "waiting for another run" and waits up to 4 hours.
- **Batch runner.** `node apps/android-native/scripts/run-device-batch.mjs [check names] [--no-build] [--detach] [--log <dir>]` runs a batch. It builds the bundle and the Gradle variants, takes a batch-wide lock, clears the dev and upgradetest libraries before every check (then passes the welcome sheet), runs each check with a 1-hour timeout, and runs `check-upgrade-device` last. So no check depends on what the check before it left behind. The last line of `summary.txt` in the log folder is `VERDICT PASS n/n` or `VERDICT FAIL`.
- **Clean start.** Before the first check, the runner runs `pm clear` on the two disposable test packages, `tech.dongdongbh.mindwtr.nativeclient.dev` and `tech.dongdongbh.mindwtr.upgradetest`, and grants their permissions again. It does the same after a check fails, so one failure does not break the checks after it. It never clears any other package. After each clear, and once more after the last check, `past-onboarding-device.mjs` opens the dev app and skips the welcome sheet, so the next run (also an older runner on another branch) finds the dev library past onboarding. When the empty library opens the welcome sheet, `waitFor` in `device.mjs` taps "Skip for now". `check-onboarding-device` turns that off with `keepWelcome`.
- **Known-stale checks.** `KNOWN_STALE` in `run-device-batch.mjs` lists the checks whose own assertion is wrong while the app works. Each entry has a date, the reason, the check line that misreads the app (`file.mjs:line`), and `proof /path` to a log or screenshot that shows the feature works. "Fails on `main` too" is not proof, and a real app bug never goes on the list. The runner refuses to start when an entry lacks any of these. The runner still runs them. A failure prints a `KNOWN-STALE FAILED` line and does not turn the verdict to FAIL. A pass prints `KNOWN-STALE PASSED`, which means you can take the check off the list.
- **Upgrade harness.** `build-upgrade-harness.mjs` always signs with `/home/dd/.mindwtr-harness/upgradetest.keystore` and reads the RN APKs from `/home/dd/.mindwtr-harness/apks`, even when `MINDWTR_HARNESS_DIR` points elsewhere. So every harness folder has one signer.
- **Who has the phone.** `node apps/android-native/scripts/phone-queue.mjs` lists the run that holds the lock and the runs that wait.
- **Selectors.** Compose `testTag` values show up as the resource id. `apps/android-native/scripts/device.mjs` finds a node by the last part of its resource id (`tagged`), or by English text from `en.ts` (`button`, `tab`).
- **Keyboard.** Checks type through the phone's own keyboard. They stop with exit 3 unless the layout is English. Set `MINDWTR_KEYBOARD_OK=1` only after you checked the keyboard yourself.
- **Fault switches.** Debug builds read `debug.mindwtr.native.*` system properties (for example `fail_commit`, `journal_stop`, `language`). Release builds never read them.

## Inbox

- Reach: Tab bar › Inbox. The list header has Sort, Group, Filters, the Mind Sweep pill, and the "All areas" line.
- Shortcuts: Swipe a row right for Done or Focus. Swipe left for Organize, Dates…, Delete. Pull down to sync. Link `mindwtr-native-dev:///inbox`.
- Selectors: `task-row`, `swipe-done`, `read-retry`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/InboxScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/InboxViewModel.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TaskRowView.kt`
- Checks: `apps/android-native/scripts/check-toolbars-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/RowStatusControlTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ListViewStateTest.kt`
- Notes: The Group choice stays after a restart, on this device only (`mindwtr:view:inbox:groupBy:v1`, as on iOS; RN forgets it; RememberedGroupByTest).
- Notes: In landscape, the tab top bar (Inbox, Focus, the quick-access tab) moves the area switcher, title and Search clear of a side camera cutout, as RN's header does. The list rows keep the full width.
- Notes: With Settings › General › Show task age on, a row shows core's age line (hourglass and "3 weeks old", muted, test tag `task-age`) at the bottom where the list shows details: Focus with details on, Waiting For, Someday with details on, Contexts, Review lists and saved searches. Done and Reference rows never show it, and Inbox and History rows show no details, as on iOS and in RN. Unit check: `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/RowAgeTest.kt`.
- Notes: These lists read 50 rows at a time from core and load the next 50 by themselves when the end comes into view (a spinner shows; no More button), so they scroll on like RN's: Inbox, Waiting For, Someday/Maybe, Reference, History (Done and Archived), Contexts, Trash, Review, the Weekly and Daily Review lists, saved searches, and widget lists. These still show a **More** button: Focus sections, a project's task list, Board columns, and the More chips in pickers and filter collections. Selection and Select all cover the whole list, loaded or not. A row has no Done button, as in RN: completion is the swipe tray's Done or the status menu.
- Checks: `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/WindowLoadTest.kt`, `apps/android-native/scripts/check-list-window-device.mjs` (Benchmark build, 5k library; a row tapped in selection mode while a window loads keeps that window); its spinner has the test tag list-next-window.

## Task row swipe actions

- Reach: Any task list row.
- Shortcuts: Swipe right on an open task: Done, Focus (or Remove from focus). A row that shows its star button (Focus and the Daily Review focus step) swipes right to Done only; its star is the Focus action. Long press Done in that tray to pick a past completion time. Swipe left: Organize, Dates…, Delete. A done task swipes right to Restore to Inbox. A reference task swipes right to Next. Tap the open row to shut the tray.
- Selectors: `swipe-done`, `swipe-focus`, `dates-sheet`, `dates-startTime`, `dates-dueDate`, `dates-save`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TaskRowView.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/InboxViewModel.kt`, `packages/core/src/native-host-contract-task-swipe.ts`, `packages/core/src/task-row-swipe-actions.ts`
- Checks: `apps/android-native/scripts/check-swipe-tray-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/SwipeTrayTest.kt`, `packages/core/src/native-host-contract-task-swipe.test.ts`
- Notes: Core builds each tray, the same table RN reads. A row that shows its star reads the `<status>:rowStar` tray (`SwipeTrays.of(..., rowShowsFocusStar)`), which has no Focus (SwipeTrayTest). Each tray button's test tag is `swipe-<action id>` (done, focus, organize, dates, delete, restore, next). Organize opens the status and Move menu. Dates… opens the Task dates sheet; Save writes once. Swipes are off during bulk selection.

## Grouped list chips

- Reach: Inbox, Someday/Maybe, Reference, Done, Archived or Focus › Group › Project, Area, Context or Tags.
- Code: `packages/core/src/task-row-meta.ts`, `packages/core/src/task-group-sections.ts`, `packages/core/src/native-host-contract.ts`, `packages/core/src/native-host-contract-menu-views.ts`, `packages/core/src/native-host-contract-inbox-view.ts`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TaskRowView.kt`
- Checks: `packages/core/src/native-host-contract-grouped-row-chips.test.ts`, `packages/core/src/native-host-contract-focus-controls.test.ts`
- Notes: Core leaves out the row part that repeats the group heading: the project under its project (a task in a section keeps a section-only part in the same style), the area under its area, and only that group's context or tag, so the next context or tag moves up and its +N count drops by one (#1703). Rows in "No …" groups and ungrouped lists keep every part. `TaskRowItem` draws whatever parts core sends, so the Kotlin code did not change.

## Add to checklist

- Reach: An Inbox row whose task is only a title › its status control › Destination › Add to checklist…. Pick an open task; the search narrows by title.
- Selectors: `checklist-target-search`, `checklist-target`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TaskRowView.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/InboxViewModel.kt`, `packages/core/src/native-host-contract-checklist-move.ts`, `packages/core/src/task-checklist-move.ts`
- Checks: `apps/android-native/scripts/check-checklist-target-device.mjs`, `packages/core/src/native-host-contract-checklist-move.test.ts`, `packages/core/src/task-checklist-move.test.ts`
- Notes: The title becomes one unchecked item on the target and the Inbox item goes to Trash, in one write. The toast "Added to checklist" has Undo, which brings the item back and removes only its line. Targets with a checklist come first and show their n/m progress. A task with notes, dates, tags, a project or any other detail does not offer it, as in RN.

## Task row checklist

- Reach: Any task list row whose task has a checklist (not the Inbox, as in RN) › the checklist badge (n/m) under the title.
- Shortcuts: Tap the badge to show or fold the items. Tap an item to tick or untick it. Type in + Add Item and press Done to add one; the field clears and keeps the keyboard up, scrolled above it, for the next item (#1692). Tap Hide done (N) under the items to hide the ticked ones, and Show done (N) to bring them back. Ticks made within 200 ms go out as one write.
- Look (#1692): the same as on iPhone. The badge shows the list icon, n/m and an up or down arrow. Each item is a checkbox and 14 sp text that wraps, at least 48 dp tall; + Add Item is a plain 14 sp line, 48 dp tall; Hide done (N) is 48 dp tall.
- Selectors: `row-checklist-toggle`, `row-checklist-item`, `row-checklist-add`, `row-checklist-hide-done`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TaskRowView.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/RowChecklist.kt`, `packages/core/src/native-host-contract-task-row-checklist.ts`, `packages/core/src/task-row-checklist.ts`
- Checks: `apps/android-native/scripts/check-row-checklist-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/RowChecklistTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ChecklistHideDoneTest.kt`, `packages/core/src/native-host-contract-task-row-checklist.test.ts`, `packages/core/src/task-row-checklist.test.ts`
- Notes: A tick changes the item by its id on the latest task. A list-mode task completes when its last item is ticked. A Reference item's list ticks, but the reference never completes or enters Focus. Rows in an archived project show the items read-only. Selection mode hides + Add Item. Open lists fold when the screen or tab changes, as RN's rows reset. While an action waits for Retry, ticks are off. A tick on a task deleted elsewhere is dropped without a message, as in RN. An added item that could not be saved comes back to the + Add Item field, but only when the saved list and the waiting writes do not have it, and only into an empty field. Several come back one after the other, in the order they were typed; text typed meanwhile stays and goes first. Hide done (#1690) is one choice for every checklist on this device, kept after a restart (view pref `mindwtr:view:checklist:hide-done:v1`, never synced). It shows only when an item is done; N counts the done items, and the n/m badge still counts every item. With every item done and hidden, only Show done (N) stays.

## Selection mode and Bulk organize

- Bulk organize can set or clear a person or priority independently while keeping each task’s status. Priority requires priorities to be enabled.
- Bulk organize lists its sections in RN's order: Status, Priority, Time estimate, Project, Area, Person, dates, Contexts, Tags. Every input locks while a change is saving.
- With Time Estimates enabled, open Contexts › Filters › Time estimate › No estimate. Select tasks › Bulk organize › Time estimate to keep, set or clear their estimates. Setting an estimate removes the task from this filter.
- Bulk organize status includes Inbox for returning tasks to processing; existing project, notes, tags and dates stay unchanged unless explicitly edited.

- Reach: Long-press a row in Inbox, Waiting For, Someday/Maybe, Reference, or Done. The bulk bar shows the count, statuses, Add tag, Remove tag, Delete, and Bulk organize (Inbox only).
- Selectors: `organize-create`, `organize-picker-search`, `organize-create-failed`, `destination-search`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/BulkBar.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ListActions.kt`
- Checks: `apps/android-native/scripts/check-toolbars-device.mjs`, `apps/android-native/scripts/check-sweep-saved-device.mjs`
- Notes: The bar has **Select all**, which RN lacks (a deliberate difference). Core refuses Select all if the rows changed since it was shown.

## Process Inbox

- During Inbox project conversion, Project name and Next action are separately editable. Back restores the task title from before conversion.
- In task editing (via the inline 48 dp list icon inside the Contexts or Tags input) and Inbox processing (via Browse beside the input), open Browse to search or toggle multiple saved and in-use values. An empty search shows the full list. As in RN, each row shows the value with a check at the end, a selected row is tinted, and No matches is announced.
- Reach: Inbox › Process Inbox (N). The header switches between Guided and Quick and has Skip and Close. The Quick/Guided switch shows only on the decision steps, where it changes the step; the filing steps (Someday, Start later, Incubate, Waiting, one-action and File) have none.
- Selectors: `process-inbox`, `process-title`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ProcessInbox.kt`
- Checks: `apps/android-native/scripts/check-process-inbox-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ProcessInboxHeaderTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ProcessInboxScrollTest.kt`
- Captured time: below the item's title, a muted line such as "Captured 2 days ago" (core's `capture.captured` in the step view) shows when the task was created. TalkBack reads the line with the exact date and time. A task without a valid `createdAt` shows no line. Selector: `task-captured`. Check: `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/CapturedLineTest.kt`, core `native-host-contract-inbox.test.ts`.
- Notes: The count shows 99+ above 99, but TalkBack reads the exact count. After a process death the app lands on the Inbox and resends the owed answer in the background. The project chips follow the Projects view order (areas in order, then each project's order), with Someday / Waiting projects after a heading (`process-inbox-deferred-projects`).

- Notes: The processing count includes Inbox tasks and due Someday reviews. Area appears before Projects, with the selected project’s inherited Area and indented Section controls. Browse projects offers All areas, No area and named Areas without changing task assignment; search remains global.

## Mind Sweep

- Reach: Inbox › Mind Sweep pill. An empty Inbox shows Mind Sweep in place of Process Inbox. The Weekly Review links to it too.
- Selectors: `mind-sweep`, `mind-sweep-start`, `mind-sweep-input`, `mind-sweep-add`, `mind-sweep-back`, `mind-sweep-close`, `mind-sweep-group-title`, `mind-sweep-summary`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MindSweep.kt`
- Checks: `apps/android-native/scripts/check-sweep-saved-device.mjs`
- Notes: Back and Next go to the step core put on the button, so a fast double tap moves one step (RN moves two). Text typed while Add is pending stays in the box.

## Quick capture popup

- Reach: Tab bar › center + button. The popup has the title, visible Destination, More (note, Focus, due time, contexts, area, project, priority, dates, Import .txt), Add another, Save & edit, and Save.
- Shortcuts: Link `mindwtr-native-dev:///open-feature?feature=capture`.
- Selectors: `quick-capture`, `capture-title`, `capture-note`, `quick-add-preview`, `capture-scroll`, `capture-import-text`, `capture-processing`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CaptureScreen.kt`
- Checks: `apps/android-native/scripts/check-capture-device.mjs`, `apps/android-native/scripts/check-keyboard-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/TokenCommitTest.kt`
- Notes: Several lines ask core's question first. Create tasks writes a recovery snapshot, then one task per line in one write. Close discards the draft, as in RN. Create as one task (#1686) asks core (`captureOneTask`) to split the text: the first line, or the text before `/note:`, becomes the title, and the rest is added to the note; then it saves one task as Save does.
- Destination shows the contextual project/section, default Area, or None. Explicit choices override title syntax without changing status. Unavailable targets remain visible and prevent saving. Local `@`, `+`, `#` suggestions replace the complete token at the caret, with project choices retaining their IDs.
- Saving one HTTP(S) URL keeps its link and then looks up the page title, as in RN (#1606). The capture screen and shared links use the same lookup. Save & edit skips the lookup, so the open editor never goes stale. Settings › General › Privacy › Look up page titles turns the requests off. The lookup sends the User-Agent `Mindwtr (Android; +https://github.com/dongdongbh/Mindwtr)`, because Wikipedia refuses OkHttp's default with HTTP 403.
- The title field stays 44 dp tall and scrolls a long title inside, as RN's does.
- More keeps RN's Area and Project chips next to the Destination chip, in RN's order: Focus, due time, Contexts, Area, Project, Priority. The due time chip shows the picked time, or "Change time" before one is picked. The Project picker's Create row makes a new project, as in RN.

## Capture screen

- Reach: Opens from a capture link, a share, an assistant note, the widget's quick capture, or the "Add task with details" app shortcut. The card has the title, the description, Save & edit, Save, and Cancel.
- Shortcuts: Links `mindwtr-native-dev:///capture?title=…` and `mindwtr-native-dev:///capture-quick`.
- Selectors: `capture-modal`, `capture-modal-title`, `capture-modal-description`, `capture-modal-save`, `capture-modal-save-edit`, `capture-modal-cancel`, `capture-modal-attachment`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CaptureModal.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CaptureModalModel.kt`
- Checks: `apps/android-native/scripts/check-capture-modal-device.mjs`, `apps/android-native/scripts/check-keyboard-device.mjs`
- Notes: The draft survives rotation and process death. A capture link with no title shows the toast "Capture shortcut unavailable" and opens nothing.
- The Destination picker preserves the opening context/default and explicit None through draft restoration and prepared-write retries. A missing destination keeps the draft editable rather than assigning a different project or Area.

## Voice capture

- Reach: Capture popup › microphone (Start recording, Stop recording). It needs speech to text on in Settings › Advanced › AI assistant.
- Selectors: `capture-mic`, `capture-recording`, `voice-alert-ok`, `ai-speech-card`, `ai-speech-enabled`, `ai-speech-base-url`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CaptureVoice.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/VoiceRecorder.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/HostVoice.kt`, `apps/android-native/bundle/host-voice.ts`
- Checks: `apps/android-native/scripts/check-voice-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/CaptureVoiceTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/VoiceRecorderTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/HostVoiceTest.kt`
- Notes: Closing the popup while recording saves nothing and leaves no file. A refused microphone permission shows an alert and records nothing.
- Notes: Smart parse never creates a project: a spoken project name joins an existing active project only when the task has no project and no destination was chosen; any other spoken project name is added to the description as `+Name`, and the task gets no project (`buildTaskUpdatesFromSpeechResult` in `packages/core/src/task-speech.ts`).

## Local Whisper

- Reach: Settings › Advanced › AI assistant › Speech to text › Offline (Whisper) › Offline model › Download or Delete. A ready model transcribes the capture popup's recordings and the widget's voice captures on the device.
- Selectors: `ai-speech-provider-whisper`, `ai-whisper-status`, `ai-whisper-action`, `ai-whisper-busy`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/HostWhisper.kt`, `apps/android-native/android/whisper` (JNI and CMake), `apps/android-native/android/third_party/whisper.rn` (vendored whisper.cpp), `apps/android-native/bundle/host-whisper.ts`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AISettings.kt`
- Checks: `apps/android-native/scripts/check-whisper-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/HostWhisperTest.kt`, `apps/android-native/bundle/host-whisper.test.ts`, `apps/android-native/bundle/host-voice.test.ts`, `apps/android-native/bundle/host-widget-audio.test.ts`
- Notes: The model file is RN's: `files/whisper-models/ggml-<model>.bin`, with RN's size and SHA-256. A download goes to the cache folder first and moves into place only when its size and hash match. Only a 16 kHz mono WAV reaches the engine; an m4a fallback recording keeps its attachment and is not transcribed.

## Focus

- Reach: Tab bar › Focus. A cold start opens Focus, as RN does.
- Shortcuts: Pull down to sync. Link `mindwtr-native-dev:///open-feature?feature=today`. Long press a Review Due row for Mark reviewed and Review in 1 week. Long press a starred or Next row for Start Date: Today (hidden when it already starts today), Tomorrow, Next week (hidden past the due date), and Custom… (a date picker from tomorrow to the due date). A row that cannot start tomorrow (due today or earlier) has no long press and no TalkBack long-press action, as in RN.
- Selectors: `task-row`, `task-edit-focus-star`, `themed-alert`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/FocusScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/FocusModel.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/FocusControls.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/FocusRowMenu.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/PullSync.kt`
- Checks: `apps/android-native/scripts/check-focus-device.mjs`, `apps/android-native/scripts/check-focus-small2-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/FocusViewSameShownTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/FocusLongPressTest.kt`, `packages/core/src/native-host-contract-task-swipe.test.ts`
- Notes: Starred rows in Focus sections outside Today's Focus (Today, Review Due, Next Actions, Upcoming) have the theme accent at 10% (12% in dark themes, 6% in Catppuccin) over the row color and a 1 dp accent border; rows inside Today's Focus stay plain because every row there is starred (#1689). E-ink draws no tint and a 2 dp border (`MindwtrTheme.focusRowBg`, `focusRowEmphasized`; FocusRowEmphasisTest). (#1302)
- Notes: The section toggle ("Focus only") folds every other section and stays on across restarts (`focusOnly` in `mindwtr:view:focus:v1`); while it is on, a section that holds overdue or due-today tasks shows open (core's `keepsOpen`, from `holdsOverdueOrDueTodayWork`), including work that comes due later. A section header tap still folds that section and ends Focus only; a second toggle tap opens every section (`FocusViewState`; FocusOnlyFoldTest). (#1302)
- Notes: View options › Sort and Group save to synced settings (`focusSort` and `focusGroup` menu commands, core's `setFocusSortBy` and `setFocusGroupBy`), so both survive a restart and reach other devices; a synced sort shows on the next Focus read without a restart; the write is journaled like other menu commands (WriteJournalTest). (#1302)
- Notes: Sort and Group offer Energy while a task has an energy level, ordered High, Medium, Low, then No energy; the task-list Sort offers it too, while Done and Archived sort never do (`LIST_VIEW_SORT_OPTIONS`, checked by `check-boot-gates.mjs`); check: `apps/android-native/bundle/host-energy-sort.test.ts` (#1702).
- Notes: The active-filter chips under the header fit their text, as RN's do in that horizontal strip (no 104 dp minimum). Long-pressing a saved Focus filter chip when there are 2 or more saved filters opens Move left, Move right, and Delete (and TalkBack exposes Move left and Move right as custom actions) (#1571).
- Notes: Sections, titles, and totals are core's, in core's order: Today's Focus, Today (schedule), Review Due, Next Actions, Upcoming, then Projects to review. On the reorder screen only the dragged row moves (RN also slides the others); the stored order is the same.
- Notes: Core decides which rows get a long press and builds both menus (`focusRowMenus` read, core's `getFocusRowMenus`): the options, the date-only start each writes, the custom picker bounds, and RN's toast words ("Defer until Nov 18, 2026"). The defer and its Undo save through core's `taskDatesSave` in defer mode: only the start date changes, a starred non-Next task is unstarred, and Undo stars it again, as RN's Undo does. The Start Date toast shows only after core reads back the new date. Mark reviewed and Review in 1 week run core's `markTaskReviewed`; the toast has the task title, "Marked reviewed" or "Next review in 1 week", and Undo, as RN. Both menus are the themed alert RN shows.
- Notes: Focus task dates show Today, Tomorrow, or a full localized weekday for the next six days, with explicit times retained. Start uses an arrow and Due a calendar; accessible labels retain the field and exact date. Past dates and dates at least seven days away stay exact. Labels refresh at local midnight and when the app returns to the foreground. Review Due also surfaces Waiting For tasks whose due date is today or earlier (#1658).

## Eisenhower matrix

- Reach: Settings › GTD › Features › Eisenhower matrix (shown while Priorities is on; stored as `features.matrix`). Then Tab bar › Focus › View options › Group › Eisenhower matrix.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/FocusScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/FocusControls.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TaskEditor.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SettingsScreen.kt`, `packages/core/src/native-host-contract.ts`, `packages/core/src/priority-labels.ts`
- Checks: `packages/core/src/native-host-contract-focus-grouping.test.ts`, `packages/core/src/native-host-contract-gtd-workflow.test.ts`, `packages/core/src/focus-matrix.test.ts`
- Notes: Same core reads as iOS (Urgent = Important and urgent, High = Important, not urgent, Medium = Urgent, not important, Low = Neither; a task without a priority is Urgent, not important when core `isTodayScheduleCandidate` holds, and Neither otherwise). Focus groups (ids `matrix:importantUrgent`, `matrix:importantNotUrgent`, `matrix:urgentNotImportant`, `matrix:neither`, axis `matrix`) carry a `description` shown under the heading; empty groups are left out; folds save under `focus-next`. The task editor's priority menu reads `priorityChoices` from the editor model. The tablet and unfolded grid is not built yet (#1179).
## Pomodoro

- Accounting: linked active work is preserved at pause, task completion, task switch, reset, preset change and work/break transitions. Pauses and breaks do not count; sub-minute remainders carry per task. Completion pauses the linked work timer and leaves completed-Pomodoro counts unchanged unless the work block finished. A linked task that moves to Reference or is no longer on the device does not pause the timer; the panel unlinks it and keeps the timer running, as on mobile.

- Reach: Focus › Pomodoro card at the top of the list, when core shows it.
- Selectors: `pomodoro-card`, `pomodoro-clock`, `pomodoro-primary`, `pomodoro-picker`, `pomodoro-task`, `pomodoro-done`, `pomodoro-fold`, `pomodoro-event`, `pomodoro-link`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/Pomodoro.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/PomodoroAlarms.kt`
- Checks: `apps/android-native/scripts/check-notifications-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/PomodoroClockTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/PomodoroAlarmBookTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/PomodoroPlanGateTest.kt`
- Notes: The end alarm is armed even if the app is closed. A tap on the alert opens the app and removes the alert.

## Task editor

- Reach: Tap a task row. One screen shows and edits the task (#1562); there are no Preview and Edit tabs, and the "Open tasks in" setting is gone. The screen lists the fields that hold a value, plus Status, Description and Checklist, in the user's field order. The other visible fields sit under one "More fields (n)" row (`task-more-fields`); inside it they keep their section headings and section help. The split is fixed when the task opens. A field filled while More fields is closed (an AI suggestion, Status › Waiting) joins the main screen at once and stays there. More fields starts open for a task opened from the Inbox screen or by a route that asked for the Form; elsewhere it starts as this device left it (`mindwtr:view:taskMoreFields:v1`). Read-only tasks (archived project, Trash) keep the Preview renderer. Opening a task focuses nothing. The top bar has Close at the left and the ⋯ menu at the far right; Save shows just left of ⋯ only when the draft has a change, so ⋯ never moves.
- At rest (#1562): the title is bold text with no label or box; a tap edits it. The description shows formatted Markdown with no box (grey "Add notes..." when empty); a tap outside a link opens the text editor with the expand button, and leaving the field shows formatted text again. The checklist shows Preview rows (tick, + Add Item, Hide done); its pencil (`task-checklist-edit`) opens the full checklist editor (rename, drag, reorder, Reset, Reset on repeat), and Done (`task-checklist-done`) returns. A tap on the Destination chip or a context or tag chip edits it; a long-press shows a one-item menu, "Open project ..." or "Open context ..." or "Open tag ..." in the app language (`task-field-open-<field>`), that opens the project or list, as on iOS (the screen reader offers the same action). A link tapped on a draft with changes asks Discard, Save or Cancel; Save saves, then opens the link.
- Header (2026-12-22): the title row is the completion circle, the title and the focus star. Under it the status line (`task-header-chips`) holds the Status chip and the project chip; it wraps at large text. Then come the context and tag chips, the scheduling chips, the time, energy and priority chips (#1562), the notes and the card. Status and Destination always sit in the header, whatever the field order, so the card and More fields never list them (`HEADER_FIELDS`, `cardShowsField` in `TaskEditor.kt`). Both chips use the Material 3 filter-chip style with a trailing dropdown arrow: 32 dp tall, 8 dp corners, a 48 dp touch target, filled when they hold a value and outlined when empty. The Status chip (`editor-row-status`) shows the status icon and name in the status color and opens the status menu (with Completion time); TalkBack reads "Status: <status>" as a drop-down list. The project chip (`editor-row-destination`) shows the folder icon and the project or area name, cut off at half the width (full width at large text), and opens the Destination picker; a long-press offers "Open project". With no project it is an outlined "+ Destination" chip. A field hidden in Settings has no chip; with Status hidden there is no circle either. The read-only Preview's Status card keeps its STATUS label and Mark Done.
- Selectors: `task-preview-mark-done`, `task-editor`, `task-screen`, `task-editor-title`, `task-more-fields`, `editor-row-`, `editor-sheet-`, `editor-sheet-done`, `markdown-toolbar`, `task-description-fullscreen`, `task-description-preview`, `markdown-reference-suggestions`, `editor-waiting-for`, `monthly-custom`, `monthly-custom-interval`, `editor-destination-search`
- Paste (#1684): in the description (inline and full screen), Paste with a picture from another app on the clipboard saves each picture as a task attachment, then inserts `![Image](mindwtr://attachment/<id>)` on its own line at the caret, as the desktop app does. Only `content://` pictures from another app with an `image/*` type become attachments; a `file://` clip or one of Mindwtr's own files pastes as plain text, as before. A clip with HTML text (for example a selection copied in Chrome or Gmail) goes through core's HTML converter (`htmlPaste` read, `packages/core/src/html-paste.ts`, the same one desktop uses): links, bold, italic, lists, headings and quotes become Markdown, a web picture becomes an `[alt](url)` link, and an embedded picture is left out; nothing is downloaded. HTML with nothing beyond plain text pastes as plain text. The description at rest and the read-only Preview show each pasted picture, at most 320 dp tall; a missing file shows its alt text. Selectors: `task-editor-note`, `markdown-image-` (+ attachment id). Code: `NotePaste.kt` (`NotePasteClipboard`, `NotePaste`), `AttachmentsModel.addPasted` and `NoteImage` in `Attachments.kt`, `MarkdownBlocks` in `TaskView.kt`. Checks: `NotePasteTest.kt` (insertion, marker, clip filter, new attachment id), `apps/android-native/bundle/host-html-paste.test.ts`, `packages/core/src/markdown-blocks.test.ts`.
- Chips (#1562): under the title, the selected contexts and tags show as chips, then a `+` chip (`task-chip-add`, "Add contexts or tags"). `+` or a tap on a chip opens one bottom sheet, "Contexts and tags" (`editor-sheet-tokens`), with the search, browse and suggestions for both fields. There the selected tokens show as chips with an × (`editor-token-remove`, "Remove context: …" / "Remove tag: …"), and the input holds only the word being typed; the chips leave that word out. A comma, Done on the keyboard, leaving the field, or closing the sheet makes the typed word a token. The screen joins the chips and the typed word into the one comma-separated draft core reads (`joinTokens`, `typedTokens`, `typedEdit` in `TaskEditor.kt`), keeps the typed word in saved state, and leaves the draft and core unchanged. A long-press on a top chip keeps its one-item open menu. The form has no Contexts or Tags section. Under them, a scheduling row (`task-chips-schedule`) shows the start, due and review dates and the recurrence that are set as chips that wrap (`task-chip-startTime`, `task-chip-dueDate`, `task-chip-reviewAt`, `task-chip-recurrence`, for example "Due Tomorrow" or "Due Dec 23", from `chipText`; the sheet rows keep the full date), then a `+` chip (`task-chip-add-schedule`, "Scheduling"; icon only once something is set). `+` opens one bottom sheet, "Scheduling" (`editor-sheet-schedule`), with a row per field (`schedule-row-`) showing its value; a tap opens that field's controls in place and closes the other, so several can be set before Done. A chip opens the same sheet with its row open. The title and Done (`editor-sheet-done`) stay at the top of this sheet; only the rows scroll. The sheet ends with the Scheduling help (`schedule-help`). An overdue due date is red with a warning icon. The form has no date or recurrence rows, so a Scheduling section with no other fields does not show. A time estimate, energy or priority with a value shows as a chip in one row (`task-chip-timeEstimate`, `task-chip-energyLevel`, `task-chip-priority`) that opens the field's menu, and has no row in the form; the time estimate stays a row while its custom minutes or time spent show. Every chip and × is at least 48 dp with a TalkBack label. Selectors: `task-chips-tokens`, `task-chips-values`, `task-chip-token`.
- Suggestion rows: each row in markdown-reference-suggestions is tagged markdown-reference-task:<id> or markdown-reference-project:<id>.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TaskEditor.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TokenBrowsePicker.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MarkdownToolbar.kt`
- Checks: `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/EditorRowsTest.kt`, `apps/android-native/scripts/check-editor-device.mjs`, `apps/android-native/scripts/check-task-chips-device.mjs`, `apps/android-native/scripts/check-date-chips-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/TaskChipsTest.kt`, `apps/android-native/scripts/check-monthly-repeat-device.mjs`, `apps/android-native/scripts/check-month-limit-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/MonthLimitTest.kt`, `apps/android-native/scripts/check-keyboard-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/EditorNavigationTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/TaskEditorMainFieldsTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/EditorActionSaveTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/PreviewCompletionTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/MarkdownDraftTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/MonthlyCustomTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/TaskEditorFocusRevealTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/DestinationMatchesTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/MarkdownAssistTest.kt`, `apps/android-native/bundle/host-markdown-references.test.ts`
- Typing help: With Settings › Editor typing help on, the description (inline and full screen) pairs `[`, `(` and a backtick typed at a plain caret (Backspace right after the pair appears removes the closer, and a second Backspace removes the opener, as in RN), wraps selected text in the Markdown mark typed over it, continues a list on Enter, turns a URL pasted over selected text into a link, and lists up to six tasks and projects after `[[` (the edited task is left out). Core's `markdownTextChange` and the bundle's `markdownReferences` read do the work. The suggestion card sits above the keyboard, or above the typed line when the space below it is too small; it never covers the typed line. A rewrite lands only if the editor is still open and the text and caret are still the ones it was computed for.
- Notes: Closing with unsaved changes asks "Discard unsaved changes?" in RN's themed alert, with three stacked buttons: Cancel, Discard (red), Save. The draft survives rotation and process death. If a save was in flight at a death, the relaunch sends that same save again and closes the editor. Destination lists None, Areas, active Projects, then Someday / Waiting projects under their own heading, preserving existing order within each group and direct project selection. Destination has RN's search field: it filters projects and areas by title, ignoring case and outer spaces.

- Default layout (#1302): Description is the first Basic field, right under the title, for new installs and the Simple, Standard and Full presets. Loading moves an untouched or preset order to the new default; a saved custom order keeps Description in Details. The order comes from core's editor model; the read's keys did not change. For one-line rows, core also returns `displayValues` (text and tone per single-value field; a set Start, Due or Review date also has `chipText`, a short label such as "Today", "Tomorrow 14:00", "Dec 22" or "Jan 4, 2027" for date chips (#1562), from `formatTaskEditorChipDate` in `packages/core/src/task-editor-schedule.ts`) when a caller passes `displayValues: true` to `getTaskEditorModel` or `editTaskDraft` (the host `editDraft` JSON passes it through; host `editorModel(id)` is unchanged); without the flag the reads keep their exact keys (`packages/core/src/native-host-contract-editor-display-values.test.ts`). For the single task screen (#1562), `getTaskEditorModel({ id, mainFields: true })` and `editTaskDraft({ ..., mainFields: true })` also return `layout.mainFields`: the visible fields that hold a value (in the draft or the saved task), plus Status, Description and Checklist, in the form's order. Android passes it on every `editDraft` (`CoreHost.editTaskDraft`) and freezes the open-time list in the draft state (`TaskEditor.main`) (`getTaskEditorMainFields` in `packages/core/src/task-editor-model.ts`, design `docs/design/single-task-screen.md`). Code: `packages/core/src/task-editor-layout.ts`, `packages/core/src/store-load-migrations.ts`. Checks: `packages/core/src/task-editor-layout.test.ts`, `packages/core/src/store-load-migrations.test.ts`.

- One-line grouped rows (#1302): Status, Destination, Section, Start Date, Due Date, Review Date, Repeat, Priority, Energy, Time Estimate and Assigned To render as 48 dp one-line grouped rows with inset hairline dividers, capped at 480 dp width (single-column above 600 dp). Choice fields open a Material 3 DropdownMenu (Status includes Completion time); Destination and Section open their pickers directly; dates, Repeat and Assigned To open a ModalBottomSheet with Done (`editor-sheet-done`). Notes sit directly under the title as a growing one-line field with no heading, Contexts and Tags use an inline 48 dp list-icon Browse button, and font scales at or above 1.5x stack label above value without truncation. Values and overdue tones come from core `editDraft(..., displayValues: true)`.

- Repeat only in chosen months (#1664): task editor › Repeat row (`editor-row-recurrence`) › sheet. For Daily, Weekly or Monthly, tap the "Only in these months" chip; 12 month chips appear, announced by their full name ("July"), with the task's due month, else start month, else this month, on. Tap months to add or remove them. Tapping the last chosen month keeps it and shows "Choose another month before removing this one." under the chips. Yearly hides the option unless an imported rule already has months. The Repeat row reads "Weekly · Only in Jul". Core builds the chips (`fields.recurrence.monthLimit`) and applies the edits (`editDraft` recurrence kinds `limitMonths` and `month`); Kotlin only sends them (`monthLimitToggle`, `monthTap` in TaskEditor.kt). Checks: `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/MonthLimitTest.kt`, `apps/android-native/scripts/check-month-limit-device.mjs`, the #1664 cases in `packages/core/src/native-host-contract.test.ts`.

- Completion circle (2026-12-22): a 24 dp ring in a 48 dp target at the left of the title (`task-preview-mark-done`, TalkBack "Mark Done" button). It shows only when core sends `completeLabel`: not for Done, Reference, Archived, projected repeats or read-only tasks, and not with Status hidden. Its slot is held from the first frame for an open status (`completionSlotReserved`), so the title never shifts when the circle appears. A tap saves the draft if it has changes, closes the editor, and completes the task the way a list row does (`EditorMenuModel.completeAfterSave`): a "Marked done" toast with Undo for about 5 s, the next repeat created once, and the next-action prompt. Undo restores the status the task had and removes that next repeat.
- Mark Done: the button in the Status card of the read-only Preview (`MarkDoneButton` in `TaskView.kt`). Long-press it or the circle to choose a completion time; that queues pending checklist text before draft Done, then sends one normal owned Save. The draft queue and retained save request survive recovery; a refused draft edit cancels queued completion. Repeat taps, draft changes and Close are blocked during completion. A failed save retains the draft and existing Retry; acknowledgement precedes closing. Reference, terminal, Trash, projected and read-only/archived-project previews have no action.

## Task checklist

- Reach: Task screen › Checklist. At rest it shows ticks, + Add Item and Hide done (N) / Show done (N); the pencil opens the editor with reorder by drag and Reset checklist.
- Shortcuts: Drag a checklist row by its two-bar handle. The row follows the finger and the rows in between shift to show the drop slot, as in RN (#1483). Release commits the move; a cancelled drag puts every row back. Tap a handle for its row actions.
- Selectors: `task-view`, `view-checklist-add`, `view-checklist-hide-done`, `checklist-add-item`, `checklist-item-input`, `checklist-drag-` (+ item index), `checklist-reset`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TaskView.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ChecklistDrag.kt`
- Checks: `apps/android-native/scripts/check-checklist-drag-device.mjs`, `apps/android-native/scripts/check-settings-editor-device.mjs`, `apps/android-native/scripts/check-editor-menu-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/TaskEditorChecklistTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/TaskEditorChecklistAddTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ChecklistDragTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ChecklistHideDoneTest.kt`
- Notes: The checklist at rest shows the + Add Item field on every editable task that is not done, also one with no checklist (#1692), unless the editor layout hides the checklist; tap a task, tap + Add Item, type, and Done adds the item and keeps the field above the keyboard for the next one. Save keeps the items. `check-row-checklist-device.mjs` step (e) checks this path. Hide done is the same device choice as on task rows (#1690); the checklist editor always shows every item, and a tick at rest changes the item by its id.
- Captured time: the last line of the task screen and of the read-only Preview is a muted "Captured 2 days ago" (core's `captured` in the editor model, selector `task-captured`). TalkBack reads it with the exact date and time. It is read with the editor model and does not tick while the editor stays open.

## Task editor menu

- Reach: Editor › ⋯ menu. In order: Copy Mindwtr link, Copy task ID, Share, Duplicate, Create project (promote to project), Convert to action (Reference tasks), Convert to section (tasks in a project), Add checklist item…, Editor layout help, Skip this occurrence, Cancel task, and Delete.
- Selectors: `editor-menu`, `editor-more`, `promote-dialog`, `promote-title`, `promote-confirm`, `promote-expand`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/EditorMenu.kt`
- Checks: `apps/android-native/scripts/check-editor-menu-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/EditorMenuTest.kt`
- Notes: Duplicate opens the copy, not the original. Delete and Cancel task each show a toast with Undo. Editor layout help (2026-12-22) shows the same alert the old ? beside the title showed; it is hidden for read-only tasks.
- Add checklist item… (#1692) is the second way to add checklist items, also to a task with none: it focuses the checklist's + Add Item field with the keyboard up (#1562), leaving the checklist editor if it was open. Done on the keyboard adds the item and keeps the field for the next one. It is hidden for read-only tasks and when Settings › GTD › Task editor layout hides the checklist. Code: `EditorMenu.kt` (`EditorMenuAction.Checklist`), `revealChecklist` in `InboxViewModel.kt`, `ChecklistAddInput` in `TaskView.kt`. Check: `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/EditorMenuTest.kt`.

## Next action prompt

- Reach: Finish the last next action of a project. The prompt "What's the next action?" offers candidates, Add next action, Save & edit, Skip, and Complete project.
- Selectors: `next-action-prompt`, `next-action-candidate`, `next-action-input`, `next-action-add`, `next-action-save-edit`, `next-action-skip`, `next-action-complete-project`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/NextActionPrompt.kt`
- Checks: `apps/android-native/scripts/check-next-action-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/NextActionPromptModelTest.kt`
- Notes: Skip writes nothing. Add next action uses the quick-add grammar, so typed tokens set fields.

## Completion time

- Reach: Tap the completion date on a done row (History › Done or Archived), or long-press Done in the row actions or Mark Done in the task preview. A date dialog opens, then a time dialog.
- Selectors: `row-completed-at`, `completed-at-card`, `completed-at-timestamp`, `completed-at-minutes`, `completed-at-save`, `completed-at-cancel`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CompletedAtFlow.kt`
- Checks: `apps/android-native/scripts/check-backdate-device.mjs`, `apps/android-native/scripts/check-toolbars-device.mjs`
- Notes: Core stores the picked local day and time as a whole minute. Moving the date keeps a finished task done. When opened by long-press, the clock uses the selected 12/24-hour preference. When Time Spent is shown, its summary uses the selected date and time formats. Tap the timestamp to change it while keeping the entered duration. Dismissing either picker during a correction returns to the last reviewed timestamp.

## Global search

- Reach: Header › search button. It has the field, Clear, the filter sheet, project and task results, Mark Done, and Save Search.
- Shortcuts: Link `mindwtr-native-dev:///global-search?q=…`.
- Selectors: `global-search`, `search-result`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SearchScreen.kt`
- Checks: `apps/android-native/scripts/check-search-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ProjectReturnTest.kt`
- Notes: A task result opens the editor over the search. Its row on the list beneath is outlined for 3.5 seconds. A project result opens the project; Back returns to the search with its query, results and scroll position, as in RN. Closing a task result's editor keeps the scroll position too. This return survives rotation and process restore.

## Saved searches

- Reach: Search › Save Search. Open one from Menu (the saved searches list). Delete is the red trash in its header.
- Selectors: `saved-search-delete`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SavedSearchScreen.kt`
- Checks: `apps/android-native/scripts/check-sweep-saved-device.mjs`, `apps/android-native/scripts/check-search-device.mjs`
- Notes: A deleted saved search shows core's empty line, with Inbox and Back.

## Area switcher

- Reach: Header › left side (the area label, for example "All areas"). A tap opens the area sheet.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AreaSwitcher.kt`
- Checks: `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/MenuAreaFilterTest.kt`
- Notes: No device check selects an area here; the language check only reads the "All areas" line.

## Menu (More sheet)

- Reach: Tab bar › Menu. The sheet has Trash, Board, History, Settings, the saved searches, and six tiles (Waiting For, Someday/Maybe, Review, Reference, Contexts, Calendar, or Projects).
- Shortcuts: Drag down, tap the backdrop, press Back, or tap Menu again to close it.
- Selectors: `more-sheet`, `menu-screen`, `menu-sync-dot`, `menu-dialog-field`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MoreSheet.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MenuModel.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MenuWidgets.kt`
- Checks: `apps/android-native/scripts/check-menu-device.mjs`
- Notes: The quick-access tab (Review by default) moves Projects into the sheet. A Menu screen opens full screen over the tabs; Back returns to the tabs.

## Tablet and foldable layout

- Reach: Open the app in a window 600 dp or wider with at least 480 dp of usable height (a tablet, an unfolded foldable, or `adb shell wm density 200` on the S23, then `wm density reset`). The rules are in `docs/design/large-screens.md` (#1192).
- Navigation: The bottom tabs become an icon rail on the start edge. From 1100 dp the rail becomes a sidebar 240 dp wide with labels, the Menu entries and the saved searches. The button at the top hides the sidebar and shows the rail; the choice is stored on the device. The rail or sidebar stays visible on every screen, also over a project, Search, Settings and Process Inbox.
- Panes: With at least 640 dp left for content (more at a large font, up to 1.35x), a list screen shows the list and the task side by side. The list takes 40% of the content, between 320 and 400 dp. With no open task the second pane says "Choose a task." Board, Calendar and Settings use the full width; an open task takes 400 dp at the end side, or covers the screen when less than 480 dp would remain. Process Inbox, Daily Review, Weekly Review and Mind Sweep stay one centered column, at most 640 dp wide.
- Open task: The list marks the open task and says "selected" to TalkBack. Tapping another row, or running a list action on the open task, saves the open draft first. Save and Try again keep the task open beside the list, now clean; X, Escape and Back close it, and Save in the X dialog saves and closes. Where the task covers the list, Save closes it, as on a phone. A clean task is read again after a sync. Going to another screen or project, or Back out of a project, saves the draft, closes the task and then goes. If the save is refused, the task stays with its error and nothing else happens. Filters, sorting, folding a section and capture do not close the task. A link, widget or notification follows the same rule while the task sits beside a list; while the task covers the list, it waits, as on a phone.
- Fold: A flat fold is ignored. A half-open vertical fold gives the list and the task one half each. A half-open horizontal fold keeps the app in the larger half when the window is 600 dp or wider. In a narrower window (a flip phone) the list and the open task keep the full height and run across the fold; the More sheet opens below the fold, and dialogs and the capture sheet open above it. A drop-down list opens on one side of the fold. The Calendar day panel stays below the fold, and moves above it while the keyboard is open. Dialogs and sheets are centered cards, at most 560 dp wide, and stay inside one half; a dialog of the task is centered on the task's pane.
- Toasts: A message shows at the bottom of the list pane, above the keyboard and off a bent fold (a message that would land on a flip phone's fold moves above it). Search shows it there too. While the task covers the list, it shows in the task pane. With the More card open beside the rail, the message draws above the card, so its Undo works. With the capture sheet open, only the sheet shows it.
- Shortcuts: The rail has the same five items in the same order as the tab bar (Focus, Inbox, +, quick-access tab, Menu), at the bottom of the rail, where a thumb reaches them on a tablet held in the hand. In a desktop-style window (a floating window at least 64 dp smaller than the display on both sides, as in Android desktop windowing, DeX or Samsung pop-up view), or while an external mouse or touchpad is connected, the items sit at the top of the rail instead, like the desktop app's sidebar (#1672). The rail moves live when a mouse is connected or removed. Menu opens the More sheet as a card beside the rail, at most 420 dp wide, at the bottom of the window, or at the top when the rail items sit at the top.
- Keyboard: Up and Down move through the task rows and Board cards, Return opens the focused task, and Escape closes the open task (it asks Save, Discard or Cancel first when the task has unsaved edits). The row keeps its focus while its task is open beside the list. From a text field, press Tab first.
- Selectors: `tab-rail`, `tab-sidebar`, `sidebar-toggle`, `task-placeholder`, `more-sheet`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AdaptiveShell.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AdaptiveWindow.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/PaneSettle.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/FieldFocus.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/WindowScrim.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/RailPlacement.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MainActivity.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MoreSheet.kt`
- Checks: `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/AdaptiveWindowTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/PaneSettleTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/FieldFocusTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/RailPlacementTest.kt`
- Notes: The rail is 88 dp (104 dp above 1.15x font). In RTL the rail sits on the right. Folding, rotating and resizing keep the open task, its unsaved text, the focused field with its cursor, the list position, the screen and the open dialog.
- Desktop windows (#1672): the same rules follow a resizable window (Android desktop windowing, Samsung pop-up view, DeX). Each resize recreates the activity and keeps the screen, scroll, open editor draft and open dialog. To try it on the S23: `settings put global enable_freeform_support 1`, `settings put global force_resizable_activities 1`, `wm density 160`, `am start --windowingMode 5 -n <package>/.MainActivity`, then `am task resize <taskId> <left> <top> <right> <bottom>`; undo with `settings delete global enable_freeform_support`, `settings put global force_resizable_activities 0`, `wm density reset`. With a keyboard, Tab and Shift+Tab move through the tabs, the header buttons and the rows; a focused tab has a tint ring, and a tab under a mouse pointer has a tint wash.

## Waiting For

- Reach: Menu › Waiting For. Person chips (All, each person, Clear) narrow the list.
- Shortcuts: Link `mindwtr-native-dev:///waiting`.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/WaitingScreen.kt`
- Checks: `apps/android-native/scripts/check-menu-device.mjs`, `apps/android-native/scripts/check-next-action-device.mjs`
- Notes: Parked projects show here too. Swipe a parked project right to make it active.

## Someday/Maybe

- Reach: Menu › Someday/Maybe. The list menu has Filters, Sort, Group, Details, and New section…
- Shortcuts: Link `mindwtr-native-dev:///open-feature?feature=someday`.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SomedayScreen.kt`
- Checks: `apps/android-native/scripts/check-someday-projects-device.mjs`, `apps/android-native/scripts/check-menu-device.mjs`
- Notes: A row's status menu adds Move to section…, and its toast has Undo. Someday projects show as parked rows with no Projects block above the list.

## Reference and History

- Reach: Menu › Reference. Menu › History › Done or Archived tab. Archived has Tasks and Projects chips, search, Select, Restore, and Delete.
- Shortcuts: On Archived, swipe right to Restore and left to Delete.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/StatusListScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ArchiveScreen.kt`, `packages/core/src/native-host-contract-menu-views.ts`
- Checks: `apps/android-native/scripts/check-menu-device.mjs`, `apps/android-native/scripts/check-journal-device.mjs`, `apps/android-native/scripts/check-toolbars-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/RememberedGroupByTest.kt`, `packages/core/src/completed-date-filter.test.ts`
- Notes: Restore puts a task back in the Inbox. History keeps its open tab through rotation and process death. Filters on Done and Archived show Completed date presets (Any time, Today, Yesterday, Last 7 days, Last 30 days, This month, Last month) from core instead of future Task dates.

## Contexts

- Reach: Menu › Contexts (or the quick-access tab when set to Contexts). Chips: All, No context, each context and tag, and an All/Any switch.
- Shortcuts: Swipe a row right for Done or Focus, and left for Organize, Dates…, Delete.
- Selectors: `contexts-list`, `list-search`, `token-picker-list`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ContextsScreen.kt`
- Checks: `apps/android-native/scripts/check-review-device.mjs`, `apps/android-native/scripts/check-review-organize-device.mjs`
- Notes: The bulk bar here adds Add context and Remove context. While a saved filter is selected, the list uses that filter's sort. A sort change then lasts only until another saved filter is chosen or saved, and does not change the global sort. Back from the Contexts screen clears the selected saved filter and its sort, as in RN; switching quick-access tabs keeps them. A filter saved here stores no sort, so it follows the global sort (#1485). The saved-filter chips fit their text, as RN's do. To save the current contexts as a filter, open Filters › Save, as in RN. The name starts as the selected contexts joined by " + ". Cancel and Save return to the Filters sheet.

## Trash

- Reach: Menu › Trash. It has Select, Clear Trash, and the retention hint.
- Shortcuts: Swipe a row right to Restore and left to Delete permanently.
- Selectors: `trash-list`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/TrashScreen.kt`
- Checks: `apps/android-native/scripts/check-review-device.mjs`
- Notes: Clear Trash sends the revision its question showed, so core refuses it if Trash changed in between.

## Review, Weekly Review, and Daily Review

- Reach: Tab bar › Review (the default quick-access tab) › Start Review › Weekly or Daily. Rows due for review have Mark reviewed and Review in 1 week. The toolbar row has Expand, the scope chip, and Start Review, as RN; the chip opens a menu with Due for review, All open tasks (each with its one-line meaning), and Done.
- Weekly Review: Expand a Someday section to see its tasks and parked projects, including empty projects. Future review dates appear under Not due yet. The Waiting For step lists Waiting projects above waiting tasks, with Reactivate; a project with a future review date appears under Not due yet. At Review Complete, open the weekly recap details to see task titles and counts by project or Area for the displayed dates.
- Selectors: `weekly-review-recap`, `weekly-review-recap-range`, `weekly-someday-section-` (+ section id), `weekly-someday-scheduled-` (+ section id), `review-list`, `review-scope`, `review-scope-` (+ due or all), `review-scope-done`, `weekly-review`, `daily-review`, `review-step-indicator`, `review-step-title`, `review-step-scroll`, `review-complete-project-prompt`, `review-share-card-button`, `share-card`, `share-card-preview`, `share-card-style-` (+ reflection, minimal or ripple), `share-card-reflection`, `share-card-export`, `share-card-close`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ReviewScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ReviewOrganize.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/WeeklyReviewScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/DailyReviewScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ShareCard.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ShareCardSvg.kt`, `apps/android-native/bundle/host-share-card.ts`
- Checks: `apps/android-native/scripts/check-review-device.mjs`, `apps/android-native/scripts/check-review-organize-device.mjs`, `apps/android-native/scripts/check-weekly-complete-device.mjs`, `apps/android-native/bundle/host-share-card.test.ts`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ShareCardSvgTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ShareCardStateTest.kt`, `packages/core/src/native-host-contract-review-organize.test.ts`
- Notes: Close keeps the review step on the device, and Finish deletes it. Organize on Review sends the task revisions it showed, so a stale write is refused. In Weekly Review's Projects step, an open project card has Complete under Open project; it asks first while the project has unfinished tasks, and the step stays after the last project is completed.
- Notes: The last step's Share my reflection opens RN's share card screen: core's card image (`renderShareCardSvg`, through the `shareCard` menu read), the style choice, and a reflection of up to 140 characters. Kotlin draws core's SVG on an Android canvas at 1080 × 1080 px. Share writes `cache/exports/mindwtr-share-card.png` (overwritten on each share) and opens Android's share sheet through the diagnostics FileProvider.

## Calendar

- Reach: Menu › Calendar (or the quick-access tab). Modes: month, week, day, and schedule. The header has two rows: ‹, the title with a Today pill beside it, and ›; then the Month / Day / Week / Schedule switch and a check-in-circle icon button for Completed (described by its hint, selected when on).
- Shortcuts: Swipe sideways on the month or day to move one period. Tap the day timeline to open the composer at that time. In Month, a tap on a day opens the day panel: drag its handle to resize it, and close it with the X, Back, or a drag down. TalkBack has Expand, Collapse and Close on the handle. Back closes the composer or the item sheet first, then the day panel, and then leaves the Calendar. Link `mindwtr-native-dev:///calendar`.
- Selectors: `calendar`, `calendar-title`, `calendar-previous`, `calendar-next`, `calendar-today`, `calendar-mode-` (plus the mode: `month`, `day`, `week`, `schedule`), `calendar-show-completed`, `calendar-details-handle`, `calendar-details-close`, `calendar-add`, `calendar-composer`, `calendar-composer-query`, `calendar-composer-save`, `calendar-sheet`, `calendar-block`, `calendar-timeline`, `calendar-search`, `calendar-schedule`, `calendar-more-days`, `calendar-all-day-more`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CalendarScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CalendarModel.kt`
- Checks: `apps/android-native/scripts/check-calendar-board-device.mjs`, `apps/android-native/scripts/check-calendar-header-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/CalendarVisitTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/DayPanelTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/WeekStartScrollTest.kt`
- Notes: The Calendar's place, sheet, and composer draft survive rotation and process death. Schedule shows the first 45 days or 18 days with items. Show more days (`calendar-more-days`), after the last day and before the planning list, asks core for the next block (`scheduleBlocks`, up to 8); Today, a mode change, or a new period starts over at one block.

## External calendars

- Reach: Settings › Advanced › External Calendar. It has calendar URL subscriptions (Add, Test), Device calendar, and the push to a Mindwtr calendar (Delete Mindwtr calendar). Include start dates sits under the calendar color, with RN's row spacing (#1325). A hint under the push switch says to turn push on for one device only when calendars sync between devices. Push also runs after background work with the app closed: a capture or widget check-off, a reminder's Done, a background sync. It pushes only the tasks that work changed.
- Selectors: `calendar-url`, `calendar-device`, `calendar-device-body`, `calendar-grant`, `calendar-push`, `calendar-push-device-copies-hint`, `calendar-push-include-start-dates`, `calendar-delete-confirm`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CalendarSettings.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/HostCalendars.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/CalendarPushWrites.kt`, `apps/android-native/bundle/host-calendar.ts`
- Checks: `apps/android-native/scripts/check-calendar-feeds-device.mjs`, `apps/android-native/scripts/check-calendar-push-device.mjs`, `apps/android-native/scripts/check-upgrade-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/HostCalendarsTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/CalendarPushWritesTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/CoreJobTest.kt`, `apps/android-native/bundle/host-calendar-push.test.ts`
- Notes: A subscription URL is never written to the journal, the log files, or logcat. Feed requests carry no Origin header.

## Board

- Reach: Menu › Board. Five status columns, a search box, Clear, and Filters.
- Shortcuts: In the stacked layout, swipe a card right past half to duplicate it; left past half to delete it. As in the other lists, there is no question, and "Task deleted" shows with Undo. Hold a card 180 ms to drag it to another column. With a hardware keyboard, Tab reaches each card and Enter or Space opens it; a focused card has a tint ring, and a card under a mouse pointer has a tint wash.
- Selectors: `board`, `board-search`, `board-filters`, `board-column`, `board-card`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/BoardScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/BoardModel.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/BoardLayout.kt`
- Checks: `apps/android-native/scripts/check-calendar-board-device.mjs`, `apps/android-native/scripts/check-review-organize-device.mjs`, `packages/core/src/native-host-contract-board.test.ts`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/BoardLayoutTest.kt`
- Notes: A drop sends one move, so only the moved card is written. A card dropped on Done, or sent there by TalkBack's Move to, is completed like a row's Done: the message has Undo, a repeating task gets its next task, and the last next action of a project asks for the next one. Filters has RN's rows in RN's order: Due date, Task dates (Any time or one of seven date presets), Contexts & tags, and Projects. Task dates goes through core's board filter as `setAnyDateRange`.
- Wide windows (dd 2026-12-11, a planned difference from RN): when the board's hinge-free area is at least 600 dp wide (more with large text) and 480 dp tall, as on tablets and unfolded foldables, the columns sit left to right. Each column is at least 260 dp wide (down to 234 dp when that fits all columns with no sideways scroll), scrolls on its own and keeps its header fixed; the board scrolls sideways when the columns do not fit and stops with a column edge at the start of the screen. Phones in either orientation and folded cover screens keep the vertical stack. A half-open book fold gives one column per pane with the fold in the gap between them, and the board steps one pane at a time; a tabletop fold keeps the board in the larger pane. In this layout a sideways drag anywhere, cards included, scrolls the board, so cards have no swipe actions: Duplicate and Delete stay in the editor's menu and the TalkBack actions. Hold a card to drag it; it drops on the column under its center (by X), the target column gets a colored border, and the board scrolls near the left and right edges and the column scrolls near the top and bottom. Rotation keeps the search, loaded cards, the board's sideways scroll and each column's scroll.

## Projects

- Reach: Tab bar › quick-access tab when set to Projects; otherwise Menu › Projects. The top field adds a project. The field and the Tag filter row form a fixed header with a bottom border, as in RN; only the list below it scrolls. The Tag filter row shows or hides tag chips (All tags, each project tag, No tags); a chip shows only the projects that carry it, and the row names the chosen tag. The choice lasts while the screen lives, as in RN. Projects has no Manage areas button and area headings have no "…": areas are managed only in Settings › Manage (#1302, dd 2026-12-03). A project row's "…" opens Move up, Move down and Area (Move to area). The Area picker (here and in Project details) starts with New Area, which opens a form for one area (name and color) and moves the project into the new area on Save. A name another area uses (any case) keeps Save off. In a project, a long press on a task enters selection: the bar above the list moves the picked tasks to a status, organizes, tags, removes tags or deletes them, and Reorder opens project task Reorder. Back leaves selection before the project.
- Selectors: `projects-list-controls`, `projects-tag-filter-section`, `projects-tag-filter-toggle`, `projects-tag-filter-option`, `project-area-new-sheet`, `project-area-new-name`, `project-area-new-color-`, `project-area-save`, `project-row-menu-`, `project-row-menu-sheet`, `project-area-move-sheet`, `project-area-move-new`, `project-area-picker-`, `project-area-new`, `project-reorder-list`, `project-actions-menu-button`, `project-actions-sheet`, `project-add-task-button`, `project-completed-heading`, `project-task-filter-button`, `project-task-view-options-button`, `project-view-options-sheet`, `project-view-reorder-option`, `project-task-reorder-toggle`, `project-task-reorder-row`, `project-task-drag-handle`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ProjectsScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/NewAreaSheet.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/BulkBar.kt`
- Checks: `apps/android-native/scripts/check-projects-device.mjs`, `apps/android-native/scripts/check-project-tagfilter-device.mjs`, `apps/android-native/bundle/host-project-tag-filter.test.ts`, `packages/core/src/native-host-contract-project-filter.test.ts`, `apps/android-native/scripts/check-projects-menus-device.mjs`, `apps/android-native/scripts/check-project-select-device.mjs`, `packages/core/src/native-host-contract-project-bulk-android.test.ts`, `apps/android-native/bundle/host-area-rename.test.ts`, `packages/core/src/native-host-contract-area-rename.test.ts`, `apps/android-native/scripts/check-onboarding-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ProjectMovesTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/NewAreaTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ProjectReorderAnchorTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/StaleMoveTest.kt`
- Notes: On a phone a project opens full screen, without the tab bar; on a wide window the rail or sidebar stays; Back, the system back gesture, and the header's back arrow leave it. The header draws the back arrow, title and Actions button where RN draws them (arrow 24 dp from the edge, title text at 68 dp, a 38 dp Actions button 16 dp from the right edge); both buttons keep a 48 dp touch target. In a sequential project the next available task has RN's blue highlight; the words "Available next action" are only in the row's spoken label, as in RN. Archived projects show as closed. A project opened from the editor returns to the project on Close. Back from a project returns to the screen it was opened from (Someday, Review, Focus, a menu list); a project opened from the Projects list returns to the list.
- Open tasks in the project list (#1116): tap the task count on an Active Projects row (`project-row-tasks-<id>`) to list that project's open tasks under it, in the order of the project page (sections, then the project's own sort); tap it again to fold them. Expand projects and Collapse all at the right of the Active Projects heading (`projects-expand-all`) do the same for every listed project. Tap a listed task (`project-open-task-<id>`) to open it in the task editor over the list, as on iOS. Rows start folded, and the state is not saved. Core's `projectOpenTasks` menu read (`getProjectOpenTasks`) lists the tasks with `isTaskActionable` and `compareTasksByProjectOrder`, like desktop; it runs only while a row is open. Checks: `ProjectOpenTasksTest.kt`, `packages/core/src/native-host-contract-project-open-tasks.test.ts`.

- Notes: Task rows in a project, Contexts, Review (daily and weekly), Focus's Review Due, saved searches and widget lists show a status symbol in the status color (20 dp in a 44 dp target) instead of a text status label, as iOS does. Each status has its own symbol, shared with the task editor (`statusIcon` in `TaskRowView.kt`): Inbox a tray, Next an arrow, Waiting a pause circle, Someday an up-arrow circle, Done a check, Archived and Cancelled an archive box. So statuses differ without color, also in E-ink and for color-blind users (dd 2026-12-17, a planned difference from RN's text label). Reference rows have no status control. TalkBack still reads the status ("Change status. Current status: Next"); RowStatusIconTest. (#1302)

## Project details

- Add Task keeps the current project open while the capture form is visible. Each project section heading collapses or expands its tasks. The folds stay per project after the project closes or the app restarts, in RN's store (`mindwtr:view:group-collapse:all:v1`, axis `project:<id>`). The section's Add button ("Add task to <section>", as in RN) opens capture with that section selected, including when the section is folded or empty. Archived projects allow folding and hide Add Task. With Show completed on in a parallel project with sections, done tasks sit at the bottom of their own section, as in RN (#1631). Show completed also brings back cancelled tasks: each row's status badge reads Cancelled, and the Completed group heading reads Completed / Cancelled while it holds one. Cancelled tasks are not reorder rows (#1691). The No section heading uses RN's plain section heading: muted title and a bare count at the end.
- View options (dd 2026-12-21): the sliders button at the start of the row under the project title (`project-task-view-options-button`, Lucide Settings2, the Focus › View options icon; tinted while Sort, Show completed or Reorder is active) opens Filters, Sort, Show completed and Reorder. The … button beside the title (`project-actions-menu-button`) opens project actions.

- Reach: Projects › a project › Details. It holds status, area, dates (Review date), a repeat interval (Repeat every N days, weeks, months or years after completion, with Save), scope (Sequential, Parallel), notes with Preview, tags, sections (including Move to project… with Undo, #1632, and Convert to project with Undo, #1288), and attachments. The Color row is the last field, after the dates, as on iOS (#1302). It shows Use Area color, or the project's own color with a swatch, as in RN; tapping it opens the Area sheet, which holds the color choices. The ⋯ sheet has Duplicate, Archive, Convert to section, and Delete.
- Project notes: when a project has notes, the Notes block sits under the project title, above Details, and shows the first 3 lines of the rendered notes; longer notes fade out. Tap anywhere on the 3 lines, links included, or the Notes heading to open the full notes in place (edit, Preview and full screen as before); links work once the notes are open. A project without notes shows nothing there, and Notes stays in Details. Open notes stay where they were opened until closed. Reorder mode hides the block. Same on iOS (#1302). Selectors: `project-notes-peek`, `project-notes-toggle`.
- Shortcuts: Link `mindwtr-native-dev:///open?project=<id>`.
- Selectors: `project-title-input`, `project-details-toggle`, `project-details-status`, `project-color-picker`, `project-area-sheet`, `project-notes-input`, `project-notes-preview`, `project-tag-input`, `project-section-manager`, `project-section-title-input`, `project-section-heading-`, `project-section-add-`, `project-section-move-project-`, `project-section-move-sheet`, `project-section-convert-project-`, `project-details-attachments`, `project-convert-sheet`, `project-delete-button`, `project-repeat-after-count`, `project-repeat-after-unit`, `project-repeat-after-save`, `project-repeat-error`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ProjectDetails.kt`, `packages/core/src/native-host-contract-project-edit.ts`, `packages/core/src/store-projects/project-actions.ts`
- Checks: `apps/android-native/scripts/check-project-details-device.mjs`, `packages/core/src/native-host-contract-section-to-project.test.ts`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ProjectDetailsTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ProjectColorValueTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ProjectDetailsOrderTest.kt`, `apps/android-native/bundle/host-project-repeat.test.ts`, `packages/core/src/native-host-contract-project-lifecycle.test.ts`
- Notes: Typing help follows RN: inline notes only continue lists; full-screen notes also pair `[`, `(` and a backtick (Backspace right after the pair appears removes the closer first), wrap a selection and link a pasted URL; both list `[[` task and project suggestions in a card that never covers the typed line. Preview shows the typed notes and stores nothing. Leaving the app stores the typed title and notes, so they survive when Android ends the process; a section name or tag that is still being typed is not stored. Review date stores the picked hour and minute with seconds at 0. Completing a repeating project (⋯ › Complete, or Weekly Review) archives it and saves one next run that starts the interval later, as in RN; a replay saves no second run. Each unit option has the selector `project-repeat-after-unit-` plus the unit (day, week, month, year). Saving a repeat interval is refused while an active task in the project repeats.

## Sandbox

- Reach: Settings › Data & Sync › Open sandbox › Enter sandbox. The app restarts on fictional sample data. An amber banner on every screen has Reset and Exit. Settings shows the Sandbox page: Reset sample data, Exit sandbox, the task editor preset, Show task age, week start, date format and time format (kept only in the sandbox).
- Selectors: `sandbox-open`, `sandbox-workspace-banner`, `sandbox-reset-button`, `sandbox-exit-button`, `sandbox-switching`, `sandbox-settings`, `sandbox-settings-reset`, `sandbox-settings-exit`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/Sandbox.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/Workspace.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ProcessCoreHost.kt`
- Checks: `apps/android-native/scripts/check-sandbox-device.mjs`, `apps/android-native/bundle/host-sandbox.test.ts`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/WorkspaceTest.kt`
- Notes: The sandbox lives in memory; its scratch files sit under `no_backup/sandbox`, which the next real start removes. A crash or kill inside it comes back to the real workspace. Alarms, widgets, sync, Gmail, backups and shares stay with the real workspace; a real reminder still posts, and its tap waits for Exit. Open sandbox is disabled while a sync, backup or switch runs, and Enter waits up to 15 s for a sync that starts meanwhile. A capture made while the sandbox is open stays in the real queue and lands after Exit.

## Attachments

- Reach: Editor › Attachments › Add file, Add photo (Take photo or Choose from library), or Add link. Project › Details › attachments. A row opens the file in another app or removes it. Take photo captures directly into app attachment storage via the system camera without requiring a gallery copy (#1633).
- Selectors: `attachment-add-file`, `attachment-link-sheet`, `attachment-link-input`, `attachment-link-save`, `attachment-row`, `attachment-image-preview`, `attachment-audio`, `project-attachment-add-link`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/Attachments.kt`, `apps/android-native/bundle/host-attachments.ts`
- Checks: `apps/android-native/scripts/check-attachments-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/DraftAttachmentsTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/AttachmentLogTest.kt`
- Notes: Files are copied into the app and named by their IDs. Remove soft-deletes the attachment (it sets deletedAt).
- A file the sync server refused 3 times shows "Not synced: the server refused this file" under its title in the editor and project rows and under its View tile, photos included (core's `refused` row flag and View `note`, from `packages/core/src/attachment-upload-refusal.ts` (`isNeverUploadedAttachmentRefusedHere`)). It goes away when the upload succeeds, the sync settings change, or the app restarts.
- A bare URL added in the task editor gets its page title as the link label after Save, unless Look up page titles is off (#1606).

## Missing attachment files

- Reach: Settings › Sync, after a sync location change: "Some attachment files are missing" › Continue without these files, or Cancel.
- Selectors: `sync-missing-files-continue`, `sync-missing-files-cancel`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SyncSettings.kt`
- Checks: `apps/android-native/scripts/check-continue-without-files-device.mjs`
- Notes: After Continue the attachment stays live and shows as missing. Remove then soft-deletes it.

## Share to Mindwtr

- Reach: Another app › Share › Mindwtr. Text, images, audio, video, and files are accepted. The capture screen opens with the shared content.
- Selectors: `capture-modal`, `capture-modal-attachment`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SharedFileStager.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/EntryPoints.kt`
- Checks: `apps/android-native/scripts/check-share-files-device.mjs`, `apps/android-native/scripts/check-entry-points-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/SharedFileStagerTest.kt`
- Notes: A file over 50 MiB is skipped, and no copy is left. Cancel stores nothing.

## Links, app shortcuts, and assistant notes

- Reach: Long-press the launcher icon for app shortcuts: Capture, Add task…, Focus, Search, Calendar. Search opens an empty search with the keyboard up. Open a `mindwtr-native-dev://` link. Ask Google Assistant to make a note.
- Shortcuts: Links `/inbox`, `/waiting`, `/calendar`, `/open-feature?feature=today|someday|capture`, `/open?task=<id>`, `/open?project=<id>`, `/global-search?q=…`, `/capture?title=…`, `/capture-quick`, `/widget-list`, `/settings?settingsScreen=<screen>` (RN's screen names: general, notifications, ai, calendar, advanced, gtd and its gtd-* pages, manage, sync, data, about; gtd-time-estimates opens gtd; an unknown name opens Settings; `onboardingHandoff=1` shows the onboarding hand-off on Sync and Data, as RN).
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/EntryPoints.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/EntryQueue.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/EntryLifecycle.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/UpNoteLink.kt`, `apps/android-native/scripts/build-shortcuts.mjs`
- Checks: `apps/android-native/scripts/check-entry-points-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/EntryQueueTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/EntryLifecycleTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/UpNoteLinkTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/SettingsDeepLinkTest.kt`
- Notes: The dev build uses the `mindwtr-native-dev` scheme; a release uses `mindwtr`. Do not send `mindwtr://` links in a dev check: they reach the RN app.

## Home-screen widgets and Quick Settings tile

- Android Tasks widget: select a context directly, then tap the header to open Contexts with that context selected.

- Notes: Queued text/audio captures use the configured default area at ingestion; explicit area/project choices take precedence.
- Reach: Home screen › Widgets › Mindwtr (Tasks, Compact, Quick capture). Quick Settings › the Mindwtr capture tile (RN's tile class).
- Shortcuts: Tap a widget row's ring to complete it. The widget header opens the app or a widget list. Tap the Tasks widget's arrow to switch lists or change **Group by** for the current list. Today keeps its built-in sections.
- Code: `apps/android-native/android/widget/src/main/java/tech/dongdongbh/mindwtr/androidwidget/CaptureSyncHeadlessService.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/HostWidgets.kt`, `apps/android-native/bundle/host-widgets.ts`, `apps/android-native/scripts/build-widgets.mjs`, `apps/mobile/modules/android-widget`
- Checks: `apps/android-native/scripts/check-widgets-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/WidgetRefreshGateTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/WidgetAudioDrainTest.kt`, `apps/android-native/android/widget/src/test/java/tech/dongdongbh/mindwtr/androidwidget/CaptureSyncHeadlessServiceTest.kt`
- Notes: The widget chooser requests fresh published options on open and updates them without clearing search or pending choices. The built-in compact list is named Today; saved Focus filters use the shared Focus task sections.
- Notes: The widget code is RN's module, compiled as is. A ring tap is queued and completed by a background job, even if the app was killed first. Rings tapped in a row keep every row in place until three seconds after the last tap, the same as RN (#1211).

## Widget list

- Reach: A widget's list link opens the list full screen. Back leaves it.
- Shortcuts: Link `mindwtr-native-dev:///widget-list`.
- Selectors: `swipe-done`, `swipe-focus`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/WidgetListScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MenuModel.kt`
- Checks: `apps/android-native/scripts/check-widget-list-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/WidgetContextsFilterTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/WidgetSavedListTest.kt`, `apps/android-native/bundle/host-android-linktitle-widget.test.ts`
- Notes: A saved filter that is gone shows "No results" with no rows. A saved Contexts filter link opens the Contexts screen with that filter selected and editable, as in RN (#1485).
- A saved Focus filter link opens Focus with that filter, but the Today widget keeps the main Focus filter. Leaving Focus, tapping the Focus tab, or opening the Today widget's Focus link brings back the main Focus filter (#1485).

## Automation capture

- Reach: Settings › GTD › Capture defaults › Automation capture. When on, the card shows the token and Copy token.
- Shortcuts: Other apps send the capture intent (`tech.dongdongbh.mindwtr.action.CAPTURE`) with the token. Context automation broadcasts activate or deactivate a context.
- Selectors: `android-capture-intent-switch`, `android-capture-intent-token`, `android-capture-intent-copy`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CoreWork.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CoreJob.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/contextautomation/ContextAutomationReceiver.kt`
- Checks: `apps/android-native/scripts/check-runner-device.mjs`, `apps/android-native/scripts/check-bgsync-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/CoreJobTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/contextautomation/ContextTriggerTest.kt`
- Notes: Off, or a wrong token, queues and stores nothing. Each capture is stored once by the background job, with no screen shown.

## Settings and General

- Reach: Menu › Settings. The menu has a search field and General, GTD, Manage, Data, Notifications, Sync, Advanced, and About. General has Theme, Language, Week starts on, the quick-access view, App lock, and Look up page titles.
- Tasks and Compact widget settings: choose a transparent text mode and adjust Background opacity from 0% to 100% per widget.
- Notes: E-Ink uses monochrome identity accents and readable review-state labels on a light fill. Menu and Settings sync indicators use refresh/check/warning glyphs with translated accessible status labels. Stored colors and picker swatches stay unchanged. Android widgets share RN's per-widget foreground handling for transparent text modes.
- Selectors: `settings-search`, `settings-picker`, `settings-field-sheet`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SettingsScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SettingsModel.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/Labels.kt`
- Checks: `apps/android-native/scripts/check-settings-editor-device.mjs`, `apps/android-native/scripts/check-language-device.mjs`
- Notes: A new language reloads every label at once. The language check sets the debug property `debug.mindwtr.native.language`, so it never changes the phone's language.
- Task editor layout (dd 2026-12-22): Settings › GTD › Task Editor Layout lists Status, Project and Area first, in one card, because the editor always shows them in its header. Each reads "In header" (or "Hidden"), has its eye button to hide it, and opens no sheet, so it cannot move to another section or change place. Core builds this: `gtdSettings` with `pinHeaderFields: true` returns them as `taskEditor.headerFields` and leaves them out of the groups, so the group counts and the Move up and Move down neighbours skip them (`TASK_EDITOR_HEADER_FIELDS`, `buildTaskEditor` in `packages/core/src/gtd-settings-model.ts`). The stored field order keeps their places, and desktop does not change. Code: `GtdTaskEditor`, `FieldRow` in `SettingsScreen.kt`. Selectors: `settings-editor-field-<id>`. Check: `packages/core/src/native-host-contract-settings-gtd.test.ts` (pins Status, Project and Area).
- Theme: Material 3 (Light) and Material 3 (Dark) take their colors from the wallpaper on Android 12 and later (`dynamicLightColorScheme`/`dynamicDarkColorScheme`, `wallpaperColorsApply` in `Theme.kt`); Android 11 and earlier keep the fixed Material 3 palette. Surfaces, text, borders, the accent, filled buttons, row and Focus tints, chips, dialogs and the system bars follow the wallpaper. Status, priority, context and tag colors stay fixed. Danger, success and warning keep their Material 3 tones (light success darkens to #0B6E36 for AA contrast on wallpaper rows) unless the wallpaper accent is within 25 CIELAB units of one; that color then switches to a second tone of the same hue (`awayFrom` in `Theme.kt`, `wallpaperWarning` for widgets), so a red, green or orange wallpaper never makes Delete look like Save. A wallpaper change recreates the screen with its state. Widgets, the widget quick capture and task peek read the wallpaper tones when they draw (`WidgetPayload.resolvedPalette`); the app process redraws widgets from the stored payload when the wallpaper tones change (`MindwtrApplication.onConfigurationChanged`), with Mindwtr in the background too; if the process is not running, widgets update at their next refresh. Widget overdue text uses the Material 3 warning tone (#8C5A00 light, #F2C16E dark) for AA contrast. Widget surfaces come from the system tonal palette, so they are close to the app's surfaces but not identical. Checks: `WallpaperColorThemeTest`, `WidgetWallpaperPaletteTest`. (#1302)

## Manage

- Reach: Settings › Manage. Core's five sections include areas, people, contexts, and tags. A row opens the editor dialog. Areas is the only place to rename, recolor, delete or order areas (#1302, dd 2026-12-06): each area row's … menu has Move up, Move down and Color: None, and the Sort menu above the list has Sort A–Z and Sort by color. Color: None clears the area's color and repaints its projects that have no color of their own. The order sets the Projects list's area groups.
- Selectors: `manage-editor`, `manage-editor-name`, `manage-editor-save`, `manage-area-add`, `manage-area-more-`, `manage-area-up-`, `manage-area-down-`, `manage-area-color-none-`, `manage-area-sort`, `manage-area-sortName`, `manage-area-sortColor`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SettingsScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AreaOrder.kt`, `packages/core/src/native-host-contract-area-order.ts`
- Checks: `apps/android-native/scripts/check-settings-editor-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/AreaOrderMovesTest.kt`, `packages/core/src/native-host-contract-area-order.test.ts`
- Notes: A new area named like a live one shows the taken-name line, and Save writes nothing.

## App lock

- Reach: Settings › General › App lock. Require unlock sets the relock delay.
- Selectors: `app-lock`, `app-lock-message`, `app-lock-unlock`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AppLock.kt`
- Checks: `apps/android-native/scripts/check-app-lock-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/AppLockRelockTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/EntryLockHoldTest.kt`
- Notes: The check runs on a phone with no screen lock and never sets one. A link that arrives while locked waits in the entry queue until unlock.

## System search

- Reach: Settings › General › Expose to system search.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/HostAppSearch.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/AppSearchIndex.kt`, `apps/android-native/bundle/host-app-search.ts`
- Checks: `apps/android-native/scripts/check-app-search-device.mjs`
- Notes: Mark Done removes a task from the index. Turning the setting off empties the index.

## Sync

- Reach: Settings › Sync. Backends: WebDAV, self-hosted cloud, and File Sync (Select Folder). It has Test connection, Allow insecure connections (HTTP), Save, Sync now, sync history, and Recovery snapshots.
- Shortcuts: Pull down on a list to sync.
- Selectors: `sync-url`, `sync-username`, `sync-token`, `sync-save`, `sync-now`, `sync-status`, `sync-error`, `sync-select-folder`, `sync-history`, `recovery-snapshots-disclosure`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SyncSettings.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/HostSyncLock.kt`, `apps/android-native/bundle/host-sync.ts`
- Checks: `apps/android-native/scripts/check-sync-device.mjs`, `apps/android-native/scripts/check-bgsync-device.mjs`, `apps/android-native/scripts/check-file-sync-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/PullSyncFailureTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/HostSyncLockTest.kt`
- Notes: The password is sealed in secure storage and never logged. Background sync runs every 15 minutes and skips during a failure cooldown.

## Dropbox sync

- Reach: Settings › Sync › Dropbox › Connect Dropbox. Dropbox sign-in opens in a Custom Tab (the plain browser when no Custom Tabs browser is installed); the redirect `mindwtr://redirect` (`mindwtr-native-dev://redirect` in the dev build) returns to the app, which saves the tokens and syncs at once. The panel also has Test connection, Sync now and Disconnect Dropbox. Play builds only, and only when the build has a `DROPBOX_APP_KEY`; the FOSS build hides Dropbox, as RN's does.
- Selectors: `sync-dropbox-connect`, `sync-test`, `sync-now`, `sync-status`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/DropboxAuthorization.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SyncSettings.kt`, `apps/android-native/bundle/host-ios-dropbox.ts`, `apps/android-native/bundle/host-sync.ts`
- Checks: `apps/android-native/bundle/host-android-dropbox.test.ts`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/DropboxAuthorizationTest.kt`, `apps/android-native/scripts/check-dropbox-device.mjs`, `apps/android-native/scripts/capture-dropbox-parity.mjs` (RN vs native panel pair)
- Notes: Tokens live in the same secure store RN used (`mindwtr_dropbox_tokens`), so an RN user keeps the sign-in after the upgrade. Closing the browser without signing in cancels the connect. A debug build reads `debug.mindwtr.native.dropbox_origin` to send every Dropbox request to a local fake; release builds ignore it.

## Sync encryption

- Reach: Settings › Sync › Encryption › Enable encryption. It also has Disable, Show passphrase, and the locked state that asks for the passphrase. When a newly selected sync location holds unencrypted data while encryption is on, the location is saved without writing to it, and the card offers Encrypt this sync location and Turn off encryption.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SyncSettings.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/HostCrypto.kt`
- Checks: `apps/android-native/scripts/check-encryption-device.mjs`, `apps/android-native/scripts/check-encryption-dry-run.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/PassphraseFieldsTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/HostCryptoTest.kt`
- Notes: Argon2id key derivation never blocks the engine: a tap during it still answers. After a restart the phone syncs the encrypted folder with no passphrase typed.
- Upgrade: Settings › Sync › Encryption › Upgrade sync encryption opens an explicit current-passphrase confirmation. Update every device first; older clients cannot read the result. The service uses a verified durable local copy, checks `data.json.enc` before downloading attachments, and stops on mismatches or unavailable storage. When `data.json.enc` differs from the local copy, it reports a count-only difference summary and offers **Upgrade using this local library** to archive the legacy remote files and publish the local library in format 2 so other devices can merge on normal sync; missing/invalid remote files or attachment hash mismatches still refuse. Keep the upgrade passphrase for retained encrypted recovery archives, even after changing the active passphrase. An interrupted format upgrade can retry; other unfinished encryption transitions do not expose this action. The action shows only until this device confirms that the server uses the current format: turning encryption on, changing the passphrase or finishing an upgrade hides it. It shows again when sync reports an old-format file or when this device has lost its saved key. A device that only unlocked, or that upgraded before this rule existed, still shows it; running it there changes nothing on an already upgraded server and then hides it (#1673). No upgrade runs automatically during unlock.

## Data: backup, import, and recovery

- Reach: Settings › Data. It has Export Backup, Merge Backup, Import from Todoist, Mindwtr CSV import, and Getting Started content. Recovery snapshots are under Settings › Sync.
- Selectors: `data-transfer-export`, `data-transfer-merge`, `backup-disclosure`, `import-disclosure`, `import-guide-link`, `add-getting-started-content`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/DataTransfer.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/BackupOperations.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/RecoverySnapshots.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/DataChannel.kt`
- Checks: `apps/android-native/scripts/check-data-device.mjs`, `apps/android-native/scripts/check-data-deadlines-device.mjs`, `apps/android-native/scripts/check-data-deadlines2-device.mjs`, `apps/android-native/scripts/check-data-large-import-device.mjs`, `apps/android-native/scripts/check-data-no-undo-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/DataFilesTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/BackupOperationsTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/RecoverySnapshotsTest.kt`
- Notes: The four small scripts each run one part of `check-data-device.mjs` through the `D1C_PART` variable. An import toast has Undo that brings the old library back.

## Archive retention

- Reach: Settings › Data › Archive retention. The card is folded, as RN; its subtitle shows the current setting. Open it, pick days or Never, then Save, review, and Apply or Cancel. Learn more opens docs.mindwtr.app data lifecycle in the app language.
- Selectors: `archive-retention-disclosure`, `archive-retention-current`, `archive-retention-guide-link`, `archive-retention-days`, `archive-retention-never`, `archive-retention-save`, `archive-retention-review`, `archive-retention-apply`, `archive-retention-cancel`, `archive-retention-save-failed`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SettingsScreen.kt`
- Checks: `apps/android-native/scripts/check-archive-retention-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ArchiveRetentionRunTest.kt`
- Notes: Apply stores the days and removes nothing by itself. The purge runs later, only after a sync in that session.
- Notes: Android and native iOS ask the `dataSettings` read for `archiveRetentionGuide`; without the flag the read keeps its exact keys.

## Diagnostics log

- Reach: Settings › Data › Debug logging, Share log, and Clear log. Data also holds the analytics question.
- Selectors: `settings-share-log`, `settings-clear-log`, `analytics-keep`, `analytics-disable`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SettingsScreen.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/DiagnosticsLogFile.kt`
- Checks: `apps/android-native/scripts/check-log-device.mjs`
- Notes: Share log opens the system share sheet; Back sends nothing. With logging off, the app writes no log file.

## Notifications and reminders

- On Android 8 or later, Settings › Notifications › Reminder sound and vibration opens the Mindwtr reminders channel in Android Settings.

- Reach: Settings › Notifications. It has Task reminders, Daily digest, Weekly review (day and time), and Quick capture in notification bar.
- Shortcuts: A reminder notification has Snooze. A tap opens the task.
- Selectors: `exact-alarm-notice`, `exact-alarm-allow`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/NotificationsSettings.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/Reminders.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/CoreNotifications.kt`, `apps/android-native/bundle/host-reminders.ts`
- Checks: `apps/android-native/scripts/check-notifications-device.mjs`, `apps/android-native/scripts/check-reminders-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ReminderPlanTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ReminderJobTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ReminderStartTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/NotificationsTimeTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/PersistentCaptureTest.kt`
- Notes: A force-stop drops every alarm, as a reboot does; the app remakes them in the background. A task with only date-only dates gets no alarm.

## AI assistant

- In Clarify or the inline task-editor suggestions, tap the suggested Area to apply it to an unassigned draft.
- Reach: Settings › Advanced › AI assistant › Enable AI assistant. It has the provider, model suggestions, and the API key. AI also shows in Process Inbox (clarify) and Weekly Review.
- Selectors: `ai-enabled`, `ai-provider-openai-compatible`, `ai-base-url`, `ai-extra-body`, `ai-picker`, `ai-consent-agree`, `ai-consent-cancel`, `ai-answer`, `ai-applied`, `ai-apply-all`, `ai-alert-ok`, `process-ai-clarify`, `review-ai-run`, `review-ai-suggestion`, `review-ai-apply`, `review-ai-error`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AISettings.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AIActions.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AIRules.kt`, `apps/android-native/bundle/host-ai.ts`, `packages/core/src/native-host-contract-ai.ts`
- Checks: `apps/android-native/scripts/check-ai-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/AIRulesTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/AISettingsViewTest.kt`, `apps/android-native/bundle/host-ai-provider-split.test.ts`, `packages/core/src/native-host-contract-ai.test.ts`
- Notes: Turning AI on, or picking a new provider, asks for consent first, and nothing is written while the question is open. The key is never stored in plain text.
- Notes: Turning speech to text on with a cloud provider (OpenAI, including a custom transcription server, or Gemini), or switching to one while speech to text is on, asks first with the provider's recording disclosure; Cancel changes nothing. On-device Whisper and Parakeet ask nothing. The question comes every time, and nothing is stored, so a device that already uses cloud speech is not asked until speech is turned on again or the provider changes (`speechConsentFor` in `packages/core/src/ai-settings-model.ts`).
- Notes: The providers are OpenAI (the official API), Gemini, Anthropic and OpenAI-compatible (a server at your own base URL, such as llama.cpp, Ollama, LM Studio or OpenRouter). A FOSS build offers only OpenAI-compatible. The base URL and Extra request parameters rows show only for OpenAI-compatible. Switching to official OpenAI hides them but keeps the stored base URL, so switching back shows it again. OpenAI-compatible has its own API key slot.
- Notes: At each start, after the data loads, the app runs core's OpenAI-compatible device step once (`runNativeAIProviderSplit` in `host-ai.ts`). A device that used OpenAI with a custom base URL, or a FOSS build on OpenAI, moves to OpenAI-compatible and gets its OpenAI key copied into the new slot. A failed secure store read leaves the step for the next start and never blocks startup.

## Gmail capture

- Reach: Settings › GTD › Capture defaults › Gmail section. It has the enabled status, the label picker, and the error and notice lines. Until Google approves the Gmail sign-in, the section is hidden (#1326). It shows only when `GMAIL_CAPTURE_RELEASED` in `GmailCapture.kt` is `true`, or when this device already has a connected Gmail account; that device keeps the section until you leave the screen, so a disconnect can finish and show its notice. The settings search finds Gmail only when `GMAIL_CAPTURE_RELEASED` in `packages/core/src/gmail-capture.ts` is `true`. To reach the section in a test, set both switches to `true`.
- Selectors: `gmail-capture-section`, `gmail-enabled-status`, `gmail-expand`, `gmail-label-picker`, `gmail-label-sheet`, `gmail-notice`, `gmail-error`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/GmailCapture.kt`, `apps/android-native/android/app/src/play/java/tech/dongdongbh/mindwtr/pilot/GmailAuthorization.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/HostGmailReceipts.kt`, `apps/android-native/bundle/host-gmail.ts`
- Checks: `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/GmailCycleTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/GmailSectionTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/HostGmailReceiptsTest.kt`, `apps/android-native/android/app/src/testPlay/java/tech/dongdongbh/mindwtr/pilot/GmailFailureCodeTest.kt`
- Notes: Only the play flavor can sign in to Gmail; the foss flavor has a stub. No device check covers this feature.

## About and feedback

- Reach: Settings › About. It shows the version, links (website, terms, privacy, license), the update alert, and Send feedback.
- Selectors: `about-version`, `about-alert-action`, `about-alert-cancel`, `feedback-modal`, `feedback-message`, `feedback-email`, `feedback-send`, `feedback-github`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/AboutSettings.kt`, `apps/android-native/bundle/host-about.ts`
- Checks: `apps/android-native/scripts/check-about-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/AboutEndpointsTest.kt`
- Notes: The app sends at most one heartbeat a day. Diagnostics never hold the feedback message or email.

## Onboarding and Getting Started

- Reach: First start › welcome sheet with Start, Sync, and Skip onboarding. Start opens the Getting Started project.
- Selectors: `welcome-sheet`, `welcome-start`, `welcome-sync`, `startup-prompt`, `getting-started-actions`, `mobile-onboarding-start-fresh-handoff`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/StartupPrompts.kt`
- Checks: `apps/android-native/scripts/check-onboarding-device.mjs`
- Notes: Skip stops the sheet for good. A handoff closes it for that run only, so the next start opens it again.

## Session restore

- Reach: Leave the app on Someday/Maybe, History, a saved search, or a project, then start it again within 25 minutes.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/SessionRestore.kt`
- Checks: `apps/android-native/scripts/check-session-restore-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/SessionRestoreTest.kt`
- Notes: Settings, the reviews, Mind Sweep, widget lists, and search are never stored, so a death there reopens the screen beneath.

## Startup and splash

- Reach: Launch the app. The start screen shows until the first list is drawn.
- Selectors: `boot-failure`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MainActivity.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/MindwtrApplication.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/StartOrder.kt`
- Checks: `apps/android-native/scripts/check-startup-device.mjs`, `apps/android-native/scripts/check-splash-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/StartOrderTest.kt`
- Notes: The startup check uses the benchmark package (`tech.dongdongbh.mindwtr.nativeclient.dev.benchmark`) and the budgets in `docs/performance/budgets.md`. The splash check fails if a progress bar shows.

## Safe writes and Try again

- Reach: Any failed write shows its message with Try again. The message is in the app language: a translated reason shows as is, any other error shows "Couldn't complete this action. Try again." with the reason in parentheses, and never a code such as `SAVE_FAILED`. Short messages at the bottom follow the same rule (`ErrorMessage.kt`). Try again sends the exact same request.
- Selectors: `owed-retry`, `read-retry`, `themed-alert`
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/WriteJournal.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/WriteQueue.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/CoreHost.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/HeldPublication.kt`
- Checks: `apps/android-native/scripts/check-journal-device.mjs`, `apps/android-native/scripts/check-lifecycle-device.mjs`, `apps/android-native/scripts/check-owed-draft-device.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/WriteJournalTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/WriteQueueTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/RefusedCommandTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/FailureBannerSlotTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/ErrorMessageTest.kt`
- Notes: Every write is saved to a journal before the engine sees it, so a write cut off by a process death is sent again once at the next start. A capture keeps its capture UUID, so a resend never makes a duplicate.

## Upgrade from the React Native app

- Reach: Install a release build over the RN app. The native app opens RN's database and settings.
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/LegacyRnStoreGuard.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/RnKeyValue.kt`, `apps/android-native/scripts/build-upgrade-harness.mjs`
- Checks: `apps/android-native/scripts/check-upgrade-device.mjs`, `apps/android-native/scripts/check-variant-identity.mjs`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/LegacyRnStoreGuardTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/LegacyPreflightTest.kt`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/RnKeyValueTest.kt`
- Notes: The check uses the throwaway package `tech.dongdongbh.mindwtr.upgradetest` over a real RN build. A guard blocks the start, with no capture field, when RN's data cannot be read safely.

## Device harness

- Reach: No user screen. These checks prove the app's JavaScript engine host: network fetch, secure storage, and Intl date formats.
- Code: `apps/android-native/scripts/device.mjs`, `apps/android-native/scripts/device-lock.mjs`, `apps/android-native/scripts/run-device-batch.mjs`, `apps/android-native/scripts/phone-queue.mjs`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/HostNetwork.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/IcuDateTimeFormat.kt`
- Checks: `apps/android-native/scripts/check-net-device.mjs`, `apps/android-native/scripts/check-intl-device.mjs`, `apps/android-native/scripts/run-device-batch.test.mjs`, `apps/android-native/scripts/check-boot-gates.mjs`
- Notes: The net check needs `debug.mindwtr.native.net_check=<port>` and ends by stopping the host on purpose. It then stops the host over an open task, Add Task and Process Inbox and checks that the warning shows while you type and that Restart (`host-restart`, on the Mindwtr stopped responding warning) opens each again with its typed text; it ends Process Inbox the way Android does and checks that it comes back (`WaitingDrafts.kt`, WaitingDraftsTest). A reopened draft keeps the values it was typed over, so another device's changes stay (`TaskEditor.restore`, RestoredDraftTest). The intl check compares the phone's output with RN's Hermes baseline in `apps/android-native/scripts/intl-hermes-baseline.json`.

## Capture reminder syntax (#1545)

- Reach: Quick capture or task capture title, then Save.
- Syntax: `/due:tomorrow 5pm /remind-due:1d` and `/start:tomorrow 9am /remind-start:30m`. Positive leads require the matching explicit date command with an explicit time. Units are integer `m`, `h`, `d`, `w`; due accepts 0–10080 minutes and start accepts only 0/5/15/30/60. `0m` turns the advance reminder off. Invalid tokens remain visible, show a warning and refuse save. Existing task reminder policy and device notification settings apply.
- Code: `packages/core/src/quick-add.ts`, `packages/core/src/quick-add-preview.ts`, `packages/core/src/capture.ts`
- Checks: `packages/core/src/quick-add-reminders.test.ts`, `packages/core/src/task-reminder-policy.test.ts`, `packages/core/src/native-host-contract-prepared-capture.test.ts`, `packages/core/src/native-host-contract-prepared-lines.test.ts`, `apps/mobile/components/quick-capture-sheet.save.test.tsx`

### Selective task reminders (#1547)

- Path: task editor → start/due reminders → Start only or Due only. The selected date needs an explicit time or an enabled date-only reminder default; its advance reminder replaces the ordinary alert. Repeat reminders are hidden and inactive in these modes; hidden values are preserved when switching back to Send.
- Ownership: `packages/core/src/task-reminder-policy.ts`, `packages/core/src/schedule-utils.ts`, `packages/core/src/task-editor-schedule.ts`; each platform consumes the shared reminder model and plan.
- Checks: `packages/core/src/selective-reminders.test.ts`; confirm old alarms are withdrawn after changing modes, completion, or permission revocation. Review reminders remain separate.
- Compatibility: older clients skip these selective reminders and cannot edit or preserve the new policy reliably. Update every device before using the new modes.

## Project calendar reference

- Reach: Projects › open a Project › expand Details › the calendar card (first in Details, as in RN) › Link calendar event, Replace linked event, or Unlink calendar event. The picker opens inside the card. Search the upcoming 90-day events by event title or calendar name.
- Selectors: `project-calendar-reference`, `project-calendar-link`, `project-calendar-unlink`, `project-calendar-search`, `project-calendar-cancel`, `project-calendar-title`, `project-calendar-date`, `project-calendar-status`, `project-calendar-picker-status`, `project-calendar-save-failed`; each picker row is `project-calendar-event-` plus its index
- Code: `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/ProjectDetails.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/CoreHost.kt`, `apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/WriteJournal.kt`, `packages/core/src/native-host-contract-project-calendar-reference.ts`
- Checks: `packages/core/src/native-host-contract-project-calendar-reference.test.ts`, `apps/android-native/bundle/host-project-calendar-reference.test.ts`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/core/WriteJournalTest.kt`, `apps/android-native/scripts/check-project-calendar-device.mjs` (phone: link from a local ICS stub, the stored event at once after a restart, "start – end", unlink)
- Notes: One read-only ICS event reference belongs to the Project. Linking creates no task and changes no calendar event. If only the device calendar read fails, the picker reports that source and still offers identifiable events from successfully loaded subscriptions. Ambiguous identities and unqualified incomplete reads yield no candidates. Unavailable feeds show last-known details. Opening a Project reads the stored link first with `summary: true`, which never downloads feeds. Feeds download only when a link exists (to refresh it) or the picker is open, on core's own `projectCalendar` feed slot, so the Project never cancels a Calendar-screen load. Dates show "start – end"; an all-day end moves back one day. Archived Projects are read-only. Explicit unlink persists a null marker. Native writes freeze the selected candidate and Project snapshot before journaling, retain exact retries, and acknowledge only after durable storage.

## Date-only task reminders (#1570)

- Reach: Settings › Notifications › Date-only start reminders / Date-only due reminders. Each offers Off or a local reminder time; both default to Off. Tapping either row first shows an alert with Off, Choose time and Cancel, as in the RN app; Choose time opens the time picker. Task editor › start/due reminders shows the effective default and retains Skip, advance and configured repeat controls.
- Behavior: Only notification timing changes. Task dates, all-day calendar placement, availability and overdue calculations stay unchanged. Explicit task times take precedence; Review reminders are unchanged. Changing or disabling a default replaces pending reminders without replaying past alerts.
- Code: `packages/core/src/schedule-utils.ts`, `packages/core/src/notifications-settings-model.ts`, `packages/core/src/task-editor-schedule.ts`
- Checks: `packages/core/src/task-editor-schedule.test.ts`, `apps/android-native/android/app/src/test/java/tech/dongdongbh/mindwtr/pilot/NotificationsTimeTest.kt` (alert choices and order); validate independent defaults, explicit-time precedence, Skip, advance reminders and pending notification replacement.
