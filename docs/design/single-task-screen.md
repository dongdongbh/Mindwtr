# Design note: one task screen on the phones

**Goal:** Open a task on one screen that both shows and edits it, without the Preview and Edit tabs, on native iOS and native Android ([#1562](https://github.com/dongdongbh/Mindwtr/issues/1562), Discussion #1302 item B2.4).

**Status:** Phase 1 (core field split) is built. Phase 2 on Android is built: one screen, More fields, and the "Open tasks in" setting removed in the same commit. Phase 2 on iOS is still to do; the core contract change that removes the setting's reads (`openMode`, `taskOpenTab`) lands with it, because iOS checks those keys exactly. dd approved on 2026-12-15: build it now, ship it last in its own release candidate, and remove the "Open tasks in" setting.

Words used here:

- **Draft:** the unsaved copy of the task that the screen edits. Save writes it. Discard drops it.
- **At rest:** how a field looks before you tap it.
- **Main fields:** the fields shown on the screen when it opens. All other visible fields are folded under one "More fields (n)" row.
- **Feature flag:** a setting that turns a whole optional feature on or off (for example Priorities).

---

## 1. Decisions

1. **Every change joins the draft.** A checklist tick, an added checklist item and every field edit change the draft. Save appears in the header once the draft has a change. Close on a changed draft asks Save / Discard / Cancel, as today. This is today's rule on both phones: a tick on Preview already joins the draft (iOS `editTaskChecklist` in `CoreModel.swift`, `taskDirty`; Android `editChecklist` → `editDraft` in `InboxViewModel.kt`, `dirty` in `TaskEditor.kt`). So the save path does not change, and Save and Cancel keep their meaning, as dd promised in #1562.
2. **No "tick saves at once" path in the first release candidate.** It would add a new write from inside an open editor. It would give one tap two behaviors, and Discard would no longer undo a tick. A later option: when the only changes are ticks or new checklist items, Close saves them without the prompt, through the normal Save.
3. **Filled fields first, empty fields folded.** The screen lists the fields that hold a value, in the user's field order, with no section headers. The empty fields sit under one row, "More fields (n)". Inside it they keep today's sections (Scheduling, Organization, Details).
4. **The split is fixed when the task opens.** A field filled from More fields stays there until the next open. A cleared field stays where it is. Nothing on the screen jumps.
   - The main set only grows during a visit. A field that gets a value from an action outside More fields while More fields is closed joins the main screen at once, in form order. Examples: Status › Waiting sets the person; an AI suggestion sets contexts, tags or a project. The user always sees a new value where they are.
5. **Three fields always stay on the main screen:** Status (it always has a value), Description (one grey line "Add notes…" when empty) and Checklist (one grey line "+ Add item" when empty, the #1692 request). A field the user hid in Settings, or that a feature flag turns off, shows nowhere, not even under More fields. A hidden field that still holds a value shows, as in today's form. A hidden Status shows no Status row and no Mark Done, as on Preview today (`task-view-model.ts` adds the status row only when the Status field shows).
6. **More fields remembers its state on this device.** It starts open for a task opened from the Inbox screen (today's Automatic rule) and closed elsewhere. It replaces the "Open tasks in" setting.
7. **Read-only tasks keep the old Preview look** (archived project, Trash). The Preview renderer stays for them in the first release candidate.
8. **One column on every screen size** in the first release candidate, capped near 600 points wide. iPad and foldables get no second column yet.
9. **Both phones ship together** with the same layout, order, labels and icons.

## 2. Core: the main-fields split (Phase 1)

- `getTaskEditorMainFields(input)` in `packages/core/src/task-editor-model.ts` returns the main fields in the form's order. A field is a main field when it is visible and holds a value, or when it is Status, Description or Checklist. A project or an area counts as one filled destination, so the phones' existing "first of Project or Area" row rule still holds.
- `getTaskEditorModel({ id, mainFields: true })` adds `layout.mainFields`. Without the flag the read keeps its exact keys. This matters because iOS checks the exact keys of core reads (`native-host-contract-editor-display-values.test.ts` freezes the shape).
- The phones ask for the split once, when the task opens. They keep it with the draft, so a restored draft after a restart shows the same split. They intersect it with the fields that are visible now: a field that stops being visible (for example Section after the project is cleared) leaves the screen.
- Hidden fields, feature flags and Reference tasks follow the existing `isVisible` rule in `getTaskEditorFieldLayout`. Tests: `packages/core/src/task-editor-model.test.ts` ("single task screen" block).

## 3. Layout

Top to bottom:

1. **Header:** Close, More (⋯), and Save only when the draft has a change. No Preview/Edit switch. No second bar.
2. **Title:** bold text, up to 6 lines, no label, no box. The Focus star stays at the right. A tap edits it in place.
3. **Description:** formatted text (Markdown, links, pasted pictures) with no box. Empty: the grey line "Add notes…". A tap on a link opens the link. A tap anywhere else swaps to the text editor with the format toolbar above the keyboard. When focus leaves, it shows formatted text again.
4. **Main field rows:** today's one-line rows (label left, value right), only for the main fields. The same pickers, menus and sheets as today.
5. **Contexts and Tags:** one row of chips. A tap expands it in place to today's token field (input and Browse). A long-press on a chip offers "Open @home".
6. **Checklist:** label with n/m and one ⋯ menu (Reorder, Reset, Reset on repeat). Rows look like Preview rows: circle and text. The "+ Add item" line sits under the list. "Hide done (N)" sits under that, only when an item is done.
7. **Attachments:** the list of files and links, only when filled, with one "Add" row that opens a menu (Link, File, Photo).
8. **More fields (n):** one row. It opens in place and shows the empty fields under today's section headers.

Opening a task focuses no field, so the keyboard stays down. The focused field scrolls above the keyboard with the existing code (Android `focusRevealBottom`, iOS editor scroll rules). Dragging the sheet down hides the keyboard, as today.

## 4. Where each Preview-only feature goes

| Today on Preview | On the one screen |
|---|---|
| Checklist tick | The circle in the checklist row. The tick joins the draft. It addresses the item by id or full-list index, never by visible position, so Hide done (#1690) cannot hit the wrong item. |
| Add checklist item (#1692) | The "+ Add item" line under the list, or the grey line on a task with no checklist. Return adds the item and keeps the cursor there. The More menu entry "Add checklist item…" stays and focuses this line. |
| Hide done (N) / Show done (N) (#1690) | Same button, same device choice, under the checklist. Every edit addresses the full list. |
| Rendered notes, links, pictures | Description at rest. A link tap opens the link. On a changed draft both phones ask Save / Discard / Cancel, then open the link. Android does this today (`linkAfterLeave`). iOS refuses today (`guard !taskDirty`); Phase 2 changes iOS to ask, as Android does. |
| Project, context and tag links | Project row: a small arrow at the right opens the project; a tap on the row edits it. Chips: long-press offers "Open". |
| Mark Done | At the right of the Status row, wrapping below when space is tight. It saves the whole draft as Done and closes, as today. Long-press on Android picks a completion time, as today. |
| Attachments list | Attachments row group, with one Add menu. A row opens the file. |
| Next repeat date, "Mindwtr reminders off" row | The Repeat row's second line, and a read-only row. |
| Long checklist paging | Kept for the checklist at rest. |
| Conflict and sync banners, the failure banner with Retry | Unchanged, under the header. |
| Captured time line | Unchanged, the last line of the screen. |

## 5. Task kinds

- **Editable task:** the one screen.
- **Done task:** the one screen. Mark Done is hidden, as today, and Status can move it back.
- **Archived task** (status Archived, opened from Archive): the one screen, as today's form. Mark Done is hidden, and the Focus star is hidden, as today.
- **Reference task:** the one screen. Reference keeps its own field set (core already hides action fields such as Due and Priority) and calls its checklist "List".
- **Read-only task** (archived project, Trash): the old Preview renderer, with no editing, as today.
- **Projected repeat** (a future copy that does not exist yet): no Mark Done, as today.

## 6. Large text, screen readers, iPad and foldables

- At accessibility text sizes the rows stack label over value (exists: iOS `isAccessibilitySize`, Android `rowStacks`). Mark Done wraps under Status. Chips wrap. "More fields (n)" and Save wrap instead of cutting off.
- The checklist ⋯ and the project arrow keep 44-point touch targets.
- VoiceOver and TalkBack read each row as "label: value". The note at rest has the hint "Double-tap to edit".
- iPad and unfolded phones: one column, about 600 points wide, inside one half of a folding screen. Two columns are a later option.

## 7. The removed setting

- **What goes:** Settings › GTD › Task editor layout › "Open tasks in" (Automatic, Preview, Edit). Its value lives only on the device: the key `mindwtr:view:taskOpenMode:v1` (Android `SharedPreferences`, iOS device preferences). It never syncs. So no other device can send a value this app no longer knows. There is nothing to merge.
- **No data migration.** The apps stop reading the key and leave the stored value in place. A user who goes back to 1.4.x keeps the choice. The RN import on iOS (`NativeRNStartupPreferences`) stops importing the key.
- **Stored tab values are read and ignored.** Once the tabs go, the apps still meet old tab values and must not fail on them:
  - the Android draft state's `tab` (a restored draft after an update);
  - the Android session-restore route tab (`openEditor(id, routeTab)`);
  - entry links that open a task "on its View tab" (`EntryPoints.kt`, core `resolveNativeEntryPoint`);
  - the iOS `taskOpenTab` read and its explicit-edit flag.
  Each opens the one screen. A route that asked for the Form tab opens with More fields open.
- **Core:** the native contract stops sending `openMode` in the task editor settings read, drops the `taskOpenMode` edit and the `taskOpenMode` input of `getGtdSettings`, and removes `getTaskOpenTab`. The core GTD settings model keeps `openMode` for the React Native settings screen and its parity fixtures; RN ships no 1.4.x builds.
- **One commit with the screen.** The reads, the settings row, the contract change and the iOS key checks (`CoreHost.swift`, the task editor settings key set) go in the same Phase 2 commit as the tab removal. A build with the setting gone but the tabs still present would open every non-Inbox task on Preview for a user who chose Edit.
- **What users get:**
  - "Preview" users get a screen that is shorter than Preview, with nothing focused on open. Every change is a draft, and Close offers Discard.
  - "Edit" users open More fields once. The app remembers it on this device.
  - "Automatic" users see no change in where the editing controls start: More fields starts open for Inbox tasks.

## 8. Checks

- **Core:** `packages/core/src/task-editor-model.test.ts`, `packages/core/src/native-host-contract-editor-display-values.test.ts`.
- **Phase 2, Android:** JVM tests for the frozen split and the More fields state; `check-editor-device.mjs` and the checklist and editor-menu device scripts on the test phone.
- **Phase 2, iOS:** host gates, the task editor and task view UI test classes on the Mac, and the link-on-a-changed-draft prompt.
- **Both:** the two example tasks (title only; title, note, two contexts, due date, four-item checklist) at default and largest text, measured on the S23 and the iPhone.
