# Desktop feature map

Source: `apps/desktop/src` (Tauri + React). Labels come from `packages/core/src/i18n/locales/en.ts`.

## Launch for testing

- **Web build (what Playwright uses):** run `bun desktop:web` from the repo root. It starts Vite on `http://localhost:5173` (strict port).
- **Playwright:** run `bun run test:e2e`. `playwright.config.ts` starts `bun desktop:web` itself and reuses a running server outside CI.
- **Native app:** run `bun desktop:dev` (runs `bunx tauri dev`). Tray, global shortcut, app lock, file sync, Local API, and the MCP server work only here.
- **Desktop unit tests:** run `bun --cwd apps/desktop test` (Vitest).
- **Open a view directly:** add `?view=<id>` to the URL, for example `/?view=inbox`. Ids: `agenda` (Focus), `inbox`, `next`, `projects`, `someday`, `waiting`, `reference`, `calendar`, `review`, `contexts`, `board`, `timeline`, `history`, `done`, `archived`, `trash`, `settings`, `obsidian`, `savedSearch:<id>`.
- **Skip onboarding:** set localStorage `mindwtr:desktop:first-run-onboarding:v1` to `dismissed` before load.
- **Seed data:** write a JSON snapshot to localStorage `mindwtr-data` before load. `e2e/seed.ts` has `seedAppData`, `dismissOnboarding`, and `seedTheme`.
- **Stable attributes:** desktop has few `data-testid` values. Specs also use `[data-sidebar-item][data-view="<id>"]`, `[data-task-id="<id>"]`, `[data-project-navigation-item][data-project-id="<id>"]`, `[data-settings-key="<key>"]`, `[data-main-content]`, and `[data-sandbox-banner]`.
- **Keybinding style:** the default style is Vim. Settings › Advanced › Keyboard and window switches it to Standard or Emacs.

## Sidebar navigation

- In the active desktop window, `Alt+Left` and `Alt+Right` revisit destinations, including the selected project. Mouse Back and Forward use the same history.
- Reach: Sidebar sections Focus (Focus, Inbox, Review), Lists (Projects, Next Actions when turned on, Waiting For, Someday/Maybe), Organize (Calendar, Contexts, Reference), More (Obsidian, Board View, Timeline, History, Trash). The area filter sits above the first section, under Add Task (#1302). Settings sits at the bottom. In the native macOS app, choose Mindwtr › Settings… or press `⌘,` to open Settings.
- Shortcuts: Vim and Standard: `g` then `f` Focus, `i` Inbox, `n` Next Actions, `p` Projects, `c` Contexts, `r` Review, `w` Waiting For, `s` Someday/Maybe, `e` Reference, `l` Calendar, `b` Board View, `t` Timeline, `d` Done, `a` Archived, `T` Trash. Emacs: `Alt+I`, `Alt+N`, `Alt+A` (Focus), `Alt+P`, `Alt+C`, `Alt+R`, `Alt+W`, `Alt+S`, `Alt+E`, `Alt+L`, `Alt+B`, `Alt+T`, `Alt+D`, `Alt+Shift+A`, `Alt+Shift+T`. All styles: `Ctrl+B` or `Ctrl+\` toggles the sidebar (`Cmd` on macOS). `Ctrl+Shift+\` toggles focus mode. `F11` toggles full screen (native app only).
- Code: `apps/desktop/src/components/Layout.tsx`, `apps/desktop/src/App.tsx`, `apps/desktop/src/contexts/keybinding-context.tsx`
- Checks: `e2e/app.spec.ts`, `e2e/navigation-submenus.spec.ts`, `e2e/keyboard-ui-compat.spec.ts`, `e2e/sidebar-groups.spec.ts`, `apps/desktop/src/components/Layout.test.tsx`, `apps/desktop/src/App.navigation-layout.test.tsx`
- Notes: Next Actions has a Lists item (after Projects) that is off by default; turn it on in Settings › General › Look & Feel › Sidebar views. It takes dropped tasks like Someday/Maybe. Without it, reach Next Actions with `gn`, `Alt+N`, or `/?view=next`. Obsidian appears only after a vault is set up, and Timeline only after the Timeline feature is on. Settings › General › Look & Feel › Sidebar views can hide items. Sidebar group headings use 0.875rem semibold text in the theme’s foreground color and the same styling for saved searches.

## Focus mode

- Reach: press `Ctrl+Shift+\` (`Cmd+Shift+\` on macOS) in any style. Press it again to leave. There is no setting.
- Behavior: hides the sidebar, narrows the content to 800 px, and shows only each view's title, its count line and the list. Inbox, Next Actions, Waiting For, Someday/Maybe, Reference, Done, Archived, Focus, Contexts, Review and a project hide their toolbars (Filters, Select, Sort, Group, Show details, Focus only), search boxes, saved-filter pills, filter panels, the Inbox Process Inbox and Mind Sweep row, the Inbox quick-add bar and its hint, the Review start buttons, and the project header actions, progress, Getting Started actions, details, Project Notes and search, sort and select row. Inbox hides its All areas pill. A project shows its progress as one line under the title, and the Projects list column folds away; the expand button beside the title opens it for this Focus mode session without changing the saved layout. The Contexts navigation column, the History tabs, Review's Due/All switch, the Pomodoro panel and an open bulk-selection bar stay. Calendar, Board View and Timeline do not change.
- Filters: when a hidden filter or search narrows the list, a chip under the count shows it with a Clear button. Leaving Focus mode shows every control again with its filters unchanged.
- Keyboard: `j`/`k` and arrows still move through tasks and `Enter` opens one. `a` or `Insert` opens quick add (in a project it keeps the project). `Ctrl+K`, `/` (Vim) or `Ctrl+S` (Emacs) opens search. `Ctrl+Shift+D` toggles details. Standard style `x` selects a task. Process Inbox, Mind Sweep, Filters, Sort, Group, Focus only, the per-view search box, Select in Vim and Emacs, leaving Select mode, the Review start buttons and the project Details, More and Project Notes controls have no shortcut; leave Focus mode to use them. Toggling Focus mode while one of those controls has focus moves focus to the main content.
- Selectors: `focus-mode-filter-chip`
- Code: `apps/desktop/src/components/views/list/ViewChrome.tsx`, `apps/desktop/src/components/views/list/ViewHeaderActions.tsx`, `apps/desktop/src/store/ui-store.ts`, `apps/desktop/src/components/Layout.tsx`
- Checks: `e2e/focus-mode-chrome.spec.ts`, `apps/desktop/src/components/views/ListView.test.tsx`, `apps/desktop/src/components/views/AgendaView.test.tsx`, `apps/desktop/src/components/views/ContextsView.test.tsx`, `apps/desktop/src/components/views/ReviewView.test.tsx`, `apps/desktop/src/components/views/projects/ProjectWorkspace.selection.test.tsx`, `apps/desktop/src/components/views/projects/ProjectDetailsHeader.test.tsx`

## Focus

- Reach: Sidebar › Focus. On ordinary launch the app restores a recent visible view or defaults to Focus. If the startup choice is hidden, it opens Inbox. Sections: Today's Focus, Today (schedule), Review Due, Next Actions, Upcoming, then Projects to review. Select › choose tasks › Bulk organize opens the shared organizer.
- Shortcuts: `gf` (Vim, Standard), `Alt+A` (Emacs). Standard style: `S` adds the selected task to Today's Focus.
- Selectors: `todays-focus-section`, `focus-hidden-by-area`
- Code: `apps/desktop/src/components/views/AgendaView.tsx`, `apps/desktop/src/components/views/agenda/AgendaHeader.tsx`, `apps/desktop/src/components/views/agenda/AgendaSections.tsx`, `apps/desktop/src/components/views/agenda/AgendaFiltersPanel.tsx`, `apps/desktop/src/components/views/list/SortableStoreTaskRow.tsx`, `apps/desktop/src/components/FocusStarIcon.tsx`
- Checks: `e2e/app.spec.ts`, `e2e/compact-filters.spec.ts`, `e2e/focus-area-selection.spec.ts`, `e2e/focus-section-order.spec.ts`, `e2e/focus-bulk-selection.spec.ts`, `e2e/saved-focus-filter-toggle.spec.ts`, `e2e/desktop-direct-controls.spec.ts`, `apps/desktop/src/components/views/AgendaView.test.tsx`, `apps/desktop/src/components/views/AgendaView.selection.test.tsx`, `apps/desktop/src/components/views/agenda/AgendaHeader.test.tsx`, `apps/desktop/src/components/FocusStarIcon.test.tsx`
- Notes: Each starred row outside Today's Focus (in Today, Review Due, Next Actions or Upcoming; `data-focus-row`) has the theme accent at 10% (12% in dark themes, 6% in Catppuccin) and a 1 px accent border; rows inside Today's Focus drop that tint and border because every row there is starred, keeping the section's yellow bar and star icon plus each row's star icon (#1689). E-ink and `prefers-contrast: more` draw no tint and a 2 px border, and the row's status pill sits on the plain card color instead of its usual status tint, so its text keeps its contrast (`index.css`). "Focus only" folds the other sections and stays on across restarts (`focusOnly` in the Focus view state); while it is on, Today, Review Due, Next Actions or Upcoming shows open when it holds overdue or due-today tasks (core's `holdsOverdueOrDueTodayWork`), including work that comes due later. A section header tap still folds that section and ends Focus only; Expand sections opens them all. (#1302)
- Notes: The star is the Focus star. Starring an Inbox task clarifies it to next; adding a star obeys the focus cap. An area filter hides Focus rows but they still use focus slots. Select All includes actual tasks in expanded filtered sections and groups, including offscreen rows, once per task ID. Folded sections, folded groups and project review cards are excluded. Selection mode disables task dragging and row quick actions; completing a selected sequential action leaves its newly exposed successor unchanged.
- Notes: Focus task dates show Today, Tomorrow, or a full localized weekday for the next six days, with explicit times retained. Start uses an arrow and Due a calendar; accessible labels retain the field and exact date. Past dates and dates at least seven days away stay exact. Labels refresh at local midnight and when the app returns to the foreground. Review Due also surfaces Waiting For tasks whose due date is today or earlier (#1658).

## Focus grouping by importance and urgency

- Reach: Sidebar › Focus › Group › Importance and urgency (shown while Settings › Features › Priorities is on).
- Selectors: `focus-matrix-grid`
- Code: `apps/desktop/src/components/views/AgendaView.tsx`, `apps/desktop/src/components/views/list/next-grouping.ts`, `packages/core/src/focus-grouping.ts`, `packages/core/src/focus-sections.ts`
- Checks: `apps/desktop/src/components/views/AgendaView.test.tsx`, `packages/core/src/focus-matrix.test.ts`, `packages/core/src/sync-focus-matrix-old-client.test.ts`
- Notes: Today and Next Actions merge into one Next Actions section above Review Due, split into Important and urgent, Important, not urgent, Urgent, not important, and Everything else (core `getFocusMatrixQuadrant`: important = High or Urgent priority; urgent = Urgent priority or core `isTodayScheduleCandidate`). When the Focus column is at least 44rem wide the groups form a 2×2 grid, each group scrolls on its own, and an empty group shows a faint hint (`focus-matrix-empty-<quadrant>`); narrower, they stack and empty groups hide. The value is `gtd.focusGroupBy = "matrix"`; the Next list view does not offer it, and widgets show such a saved filter without groups (#1179).
## Pomodoro timer

- Accounting: linked active work is preserved at pause, task completion, task switch, reset, preset change and work/break transitions. Pauses and breaks do not count; sub-minute remainders carry per task. Completion pauses the linked work timer and leaves completed-Pomodoro counts unchanged unless the work block finished.

- Reach: Settings › GTD › Features › Pomodoro timer (turn on). Then Sidebar › Focus shows the timer panel.
- Code: `apps/desktop/src/components/views/PomodoroPanel.tsx`, `apps/desktop/src/components/views/PomodoroTaskPicker.tsx`, `apps/desktop/src/hooks/usePomodoroAlerts.ts`
- Checks: `apps/desktop/src/components/views/PomodoroPanel.test.tsx`, `apps/desktop/src/hooks/usePomodoroAlerts.test.tsx`
- Notes: The feature is off by default. Seed `settings.features.pomodoro = true` to test it.

## Inbox

- In task editing and Inbox processing, open Browse beside Contexts or Tags to search or toggle multiple saved and in-use values. An empty search shows the full list.
- Reach: Sidebar › Inbox. The badge shows the Inbox count. The list has an "Add Task..." input at the top. Completing an Inbox item reveals a collapsed "Completed in this session" group below the active list.
- Shortcuts: `gi` (Vim, Standard), `Alt+I` (Emacs). `a` or `Insert` focuses the add-task input.
- Selectors: `virtualized-task-list`, `inbox-session-recap`
- Code: `apps/desktop/src/components/views/ListView.tsx`, `apps/desktop/src/components/views/list/ListQuickAdd.tsx`, `apps/desktop/src/components/views/list/ListHeader.tsx`, `apps/desktop/src/components/views/list/GroupedTaskSections.tsx`, `apps/desktop/src/components/views/inbox/InboxSessionRecap.tsx`, `apps/desktop/src/contexts/inbox-session-context.ts`
- Checks: `e2e/app.spec.ts`, `e2e/unified-inbox.spec.ts`, `apps/desktop/src/components/views/ListView.test.tsx`, `apps/desktop/src/components/views/inbox/InboxSessionRecap.test.tsx`
- Search below the Inbox header filters visible tasks by title alongside date and context filters. Process Inbox starts with the full eligible queue, except that it reopens an item whose answers were left unfinished in this window (see Process Inbox).
- Notes: The list, counts, and processing queue ignore the global area filter. `virtualized-task-list` exists only when a long list switches to windowed rendering. The session recap contains read-only titles of items successfully completed through Inbox rows, editors, shortcuts, bulk actions, or Process Inbox. They remain Done and do not affect the Inbox count, queue, or empty state. Reopening, undoing, deleting, or archiving removes an item from the recap. Navigation keeps the recap; switching workspaces or reloading clears it. Recurring successors and completions from other views are excluded.

## Quick Add

- Reach: Sidebar › Add Task. Also any view's add button, the tray menu › Quick Add, and the global shortcut.
- Shortcuts: `a` or `Insert` opens Quick Add when the view has no add-task input. In the dialog: `Enter` saves, `Shift+Enter` saves and keeps the dialog open, `Ctrl+Enter` (`Cmd+Enter` on macOS) is Save & edit, `Esc` closes, `Ctrl+V` (`⌘V`) pastes images.
- Selectors: `quick-add-preview`
- Code: `apps/desktop/src/components/QuickAddModal.tsx`, `apps/desktop/src/components/QuickAddPreview.tsx`, `apps/desktop/src/components/ui/QuickAddSyntaxHint.tsx`, `apps/desktop/src/components/QuickDateChips.tsx`, `apps/desktop/src/lib/link-title.ts`, `apps/desktop/src-tauri/src/link_title.rs`
- Checks: `e2e/unified-inbox.spec.ts`, `e2e/clarify.spec.ts`, `apps/desktop/src/components/QuickAddModal.test.tsx`, `apps/desktop/src/components/Task/TaskInput.test.tsx`, `apps/desktop/src/components/QuickAddModal.preview.test.tsx`, `apps/desktop/src/components/QuickAddModal.paste-hint.test.tsx`, `apps/desktop/src/components/QuickAddPreview.test.tsx`
- Notes: Quick Add is a Capture. A `+Project` that names only an archived project creates a new project. Syntax: `/due:`, `/start:`, `/review:`, `/note:`, `/link:`, `@context`, `#tag`, `+Project`, `!Area`, `%Person`, `/*` (Focus star), and the status commands `/inbox`, `/next`, `/waiting`, `/someday`, `/reference`, `/done`, `/archived` (the list is `QUICK_ADD_STATUS_COMMANDS` in `packages/core/src/quick-add.ts`). Typing `/` opens a command popup; commands whose name starts with the typed text come first, so `/in` + `Enter` picks `/inbox`. The "Quick voice capture" button records audio.
- Pasting several lines, or importing a `.txt` file, asks "Create N tasks?" with Cancel, Create as one task and Create tasks. Create as one task keeps the text together (#1686): the first line is the title and still takes Quick Add syntax, and the other lines become the description with their line breaks. When the text holds `/note:`, the text before it is the title and everything after it, on every line, is the description. Text already typed in the field counts, so `Title /note:` and then a paste works. Core's `planQuickAddOneTask` in `packages/core/src/quick-add.ts` makes the split.
- Saving a single web URL from the dialog or list add field keeps the original URL as a link attachment. With Look up page titles enabled, an available page title replaces the initial URL in the task title after save if the title is still untouched. Pages the browser cannot read keep the original title.
- Destination is always visible and editable. It shows the contextual project, default Area, or None; a picker choice overrides title syntax without changing status. When the destination is a project with sections, a Project section menu shows under it (No Section or a section; opened from a section's +, that section is picked). It is a native `<select>`, so it is never cut off in the small global Quick Add window (#1302). Defaults stay fixed for the draft. An unavailable destination keeps the draft/audio for correction, and audio retry retains a project already created by that capture. Autocomplete replaces the complete token at the caret, including quoted names in the middle of a title.

## Global quick add and tray

- Appearance: macOS uses a transparent monochrome template menu bar icon that follows the system menu bar appearance. Other desktop platforms retain the colored tray icon.
- App icon: on macOS 26 and later the Dock and Finder icon follows the icon style (Default, Dark, Clear, Tinted) through `apps/desktop/src-tauri/icons/macos/Assets.car`, compiled from `Mindwtr.icon` by `scripts/build-macos-app-icon.sh`. Dark and tinted use the iPhone app icon artwork. Check: `scripts/ci/macos-app-icons.test.js` (#1302).
- Reach: Tray icon menu › Quick Add, Show Mindwtr, Lock Mindwtr (only when app lock is on), Quit. Settings › General › Input › Global quick add shortcut. Settings › Advanced › Keyboard and window › Show system tray icon.
- Shortcuts: Default `Ctrl+Alt+M` (Linux), `Ctrl+Option+M` (macOS). Other choices: `Ctrl+Alt+N`, `Ctrl+Alt+Q`, and legacy `Ctrl+Shift+A` (`Cmd+Shift+A` on macOS).
- Record: the Record button next to the shortcut menu takes any key combination with Ctrl, Alt/Option or Super/Cmd (or an F-key alone). `Esc` cancels. A letter, digit or punctuation key needs two modifiers, so the shortcut cannot replace app shortcuts such as Ctrl+C or Cmd+Q. It refuses combinations that type a character (Option+letter on macOS, an AltGr character on Windows) punctuation keys on Windows and Linux, and Cmd+Space, Ctrl+Space and Cmd+Tab on macOS. A recorded value shows as `<shortcut> (custom)` in the menu. If the system or another app already owns the combination, the previous shortcut stays and a toast says so (Windows and Linux X11 only: macOS accepts a duplicate registration without an error). A saved shortcut that is taken at launch stays saved and is tried again at the next launch.
- Code: `apps/desktop/src/lib/global-quick-add-shortcut.ts`, `apps/desktop/src/QuickAddWindowApp.tsx`, `apps/desktop/src/lib/quick-add-window.ts`, `apps/desktop/src/lib/quick-add-window-fit.ts`, `apps/desktop/src/lib/desktop-shell-sync.ts`, `apps/desktop/src-tauri/src/ui.rs`, `apps/desktop/src-tauri/src/quick_add_placement.rs`
- Checks: `apps/desktop/src/components/views/settings/SettingsMainPage.test.tsx`, `apps/desktop/src/components/views/settings/useSettingsMainPage.test.tsx`, `apps/desktop/src/lib/global-quick-add-shortcut.test.ts`, `apps/desktop/src/components/QuickAddModal.fit.test.tsx`, `e2e/quick-add-window-fit.spec.ts`, `apps/desktop/src-tauri/src/ui.rs`, `apps/desktop/src-tauri/src/quick_add_placement.rs`
- Notes: The default is off on Windows and in Flatpak. On Wayland the row description says the shortcut often does not work and points to a desktop shortcut that runs `mindwtr --quick-add`. The native shortcut opens a separate window (`?quickAddWindow=1`) that has no Save & edit. The window opens on the display under the mouse pointer, centered horizontally, with its top a quarter of the way down the free space of its work area (#1302). When the pointer cannot be read or is on no display, it opens on the primary display. The display choice, position, and fitted height clamping (`200`–`min(760, workAreaHeight - 48)` with bottom-overflow move-up) are pure functions in `apps/desktop/src-tauri/src/quick_add_placement.rs`; macOS and Linux place in points, Windows in physical pixels. Quick Add opens at its collapsed height (`620×353`) and fits its height via `fit_quick_add_window` as content (such as Quick Add syntax help) expands or collapses, while keeping the header and action footer pinned outside the scrolling body so buttons never clip even on compositors (such as Wayland tiling compositors) that ignore programmatic resizes of non-resizable windows. On Wayland the compositor decides where the window opens. On macOS it is a panel with 12 px rounded corners and a shadow (`apps/desktop/src-tauri/src/macos_quick_add_focus_bridge.m`). In the web build the same key combo works only while the page has focus.

## Inbox processing

- Reach: Sidebar › Inbox › Process Inbox (n). Modes: Guided and Quick. In Guided, the mode switch shows only on the question steps, not on the filing steps (more than one step, contexts, reference, someday, project, delegate); the one-page Quick panel always shows it. Both modes ask "More than one step?" right after "Is this actionable?" (Quick shows it as No, single action / Yes, make it a project, and hides the two-minute and Do it/Delegate questions for a project). Make it a project shows two groups: Project (name, Area, Due date) and Next action (one or more typed actions; in Quick also contexts, tags, dates, priority, energy, estimate and assignee). Quick relabels the title field Project Name and the description Project Notes. Creating the project moves the item's notes, links and attachments to the project; the typed actions and then the checklist items become its next actions; the item's other details go to the first next action; the item goes to Trash, and the toast has Undo, which restores it exactly. Dates the form did not change stay with the first next action; with no typed action they go to the project. A typed next action is required unless the item has a checklist. Returning incubated items convert too. A name that matches an existing project (an archived or completed one included), or an item whose recurrence, relative start or reminders cannot move to a project, is filed into a project as before, retitled to the typed next action. Shared fields: `apps/desktop/src/components/InboxProjectConversionFields.tsx`; core: `prepareChecklistProjectConversion` with conversion options in `packages/core/src/checklist-project-conversion.ts` (#1675). Settings › GTD › Inbox processing sets the default mode and steps. Unfinished answers survive a reload (#1302): the open item's answers and step are kept in this window's `sessionStorage` (`mindwtr:inbox-processing-draft`), and Process Inbox reopens that item at that step. Finishing or skipping the item or closing Process Inbox drops them, and so does a change to the item since they were typed. Closing the window ends them. Checks: `e2e/process-inbox-reload.spec.ts`, `apps/desktop/src/components/views/inbox/useInboxProcessingController.test.tsx`.
- Code: `apps/desktop/src/components/views/InboxProcessor.tsx`, `apps/desktop/src/components/InboxProcessingWizard.tsx`, `apps/desktop/src/components/InboxProcessingQuickPanel.tsx`, `apps/desktop/src/components/InboxProcessingScheduleFields.tsx`, `apps/desktop/src/components/InboxProcessingSectionField.tsx`, `apps/desktop/src/components/InboxProcessingLinks.tsx`, `apps/desktop/src/components/InboxSimilarTasks.tsx`, `apps/desktop/src/components/InboxNextActionDrafts.tsx`, `apps/desktop/src/components/views/inbox/useInboxProcessingController.ts`
- Checks: `e2e/clarify.spec.ts`, `e2e/inbox-similarity.spec.ts`, `e2e/onboarding.spec.ts`, `packages/core/src/checklist-project-conversion.test.ts`, `apps/desktop/src/components/views/InboxProcessor.test.tsx`, `apps/desktop/src/components/InboxProcessingPanels.test.tsx`, `apps/desktop/src/components/InboxProcessingScheduleFields.test.tsx`, `apps/desktop/src/components/views/inbox/useInboxProcessingController.test.tsx`
- Notes: The queue ignores the area filter, like the Inbox list. Similar-task matches are offline title matches and never change existing tasks.
- Captured time: below the item's title, a muted line such as "Captured 2 days ago" shows when the task was created (`createdAt`), in the app language. Hover it for the exact date and time. A task without a valid `createdAt` shows no line. Code: `apps/desktop/src/components/Task/TaskCapturedLine.tsx`, core `packages/core/src/task-captured-display.ts`. Check: `apps/desktop/src/components/InboxProcessingPanels.test.tsx`.

## Mind Sweep

- Reach: Sidebar › Inbox › Mind Sweep (next to Process Inbox, or the main button of an empty Inbox). Weekly Review also offers it.
- Code: `apps/desktop/src/components/MindSweepModal.tsx`
- Checks: `apps/desktop/src/components/MindSweepModal.test.tsx`
- Notes: Each line written becomes a new Inbox task.

## Next Actions

- Reach: `gn`, `Alt+N`, `/?view=next`, or Sidebar › Lists › Next Actions once it is turned on in Settings › General › Look & Feel › Sidebar views.
- Code: `apps/desktop/src/lib/sidebar-views.ts`, `apps/desktop/src/store/ui-store.ts`, `apps/desktop/src/components/Layout.tsx`
- Data: the sidebar item's on state is kept on this device in its own list of opt-in sidebar views, apart from the hidden-views list, so a stored hidden list never turns it on.
- Checks: `apps/desktop/src/components/Layout.test.tsx`, `apps/desktop/src/store/ui-store.test.ts`, `apps/desktop/src/components/views/settings/SettingsMainPage.test.tsx`
- Notes: The full Next Actions inventory has no task-count warning. Today’s Focus remains a separate shortlist.

- Reach: No sidebar item. Use `gn` (Vim, Standard), `Alt+N` (Emacs), or `/?view=next`.
- Code: `apps/desktop/src/components/views/ListView.tsx`, `apps/desktop/src/components/views/list/next-grouping.ts`
- Checks: `e2e/ui-simplification.spec.ts`, `e2e/task-menu-dates.spec.ts`, `apps/desktop/src/components/views/ListView.test.tsx`

## Projects

- Repeat after completion: In project details, enter the count in `project-repeat-after-count`, choose days, weeks, months, or years in `project-repeat-after-unit`, then use `project-repeat-after-save`. Clear the count and save to turn repeating off. Turn off repeats on active tasks in the project before enabling it. Complete the project to schedule its next run.
- The task completion circle fills on hover or keyboard focus at every density, in projects and in every other task list (Focus, Inbox, Next, Waiting, Contexts, Review, Daily and Weekly Review, Board, person pages, saved searches); only the fill changes, not the ring color or size. Style: `[data-task-complete]` in `apps/desktop/src/index.css`. Check: `e2e/task-completion-alignment.spec.ts`.

- Reach: Sidebar › Projects. The projects panel has New project, Active Projects, Someday / Waiting, and Closed groups, plus a Tag filter. When the panel is collapsed, use Expand projects panel beside the selected project title to reopen it. Select a project to open its workspace (Project Notes, Add Section, Add Task, Columns layout, Complete, Duplicate, Cancel project, Convert to section…).
- Shortcuts: `gp` (Vim, Standard), `Alt+P` (Emacs). `j`/`k` move through the project list when it has focus. `Ctrl+Shift+B` (`Cmd+Shift+B`) collapses or expands the projects panel in every keybinding style; the collapse and expand buttons show it in their tooltips. Outside Projects the same keys keep toggling the main sidebar, like `Ctrl+B`.
- Code: `apps/desktop/src/components/views/ProjectsView.tsx`, `apps/desktop/src/components/views/projects/ProjectsSidebar.tsx`, `apps/desktop/src/components/views/projects/ProjectWorkspace.tsx`, `apps/desktop/src/components/views/projects/ProjectDetailsHeader.tsx`, `apps/desktop/src/components/views/projects/ProjectDetailsFields.tsx`, `apps/desktop/src/components/views/projects/ProjectCalendarReference.tsx`, `apps/desktop/src/components/views/projects/ProjectNotesSection.tsx`, `apps/desktop/src/components/views/projects/ProjectToSectionDialog.tsx`, `apps/desktop/src/components/Markdown.tsx`, `apps/desktop/src/components/MarkdownTable.tsx`, `apps/desktop/src/components/GettingStartedActions.tsx`
- Selectors: `project-calendar-reference`, `data-markdown-table`
- Checks: `apps/desktop/src/components/views/projects/ProjectCalendarReference.test.tsx`, `e2e/navigation-submenus.spec.ts`, `e2e/projects-calm.spec.ts`, `e2e/projects-keyboard.spec.ts`, `e2e/archived-project-reopen.spec.ts`, `e2e/project-color-override.spec.ts`, `apps/desktop/src/components/views/ProjectsView.test.tsx`, `apps/desktop/src/components/views/projects/ProjectsSidebar.test.tsx`, `apps/desktop/src/components/views/projects/ProjectWorkspace.columns.test.tsx`, `apps/desktop/src/components/views/projects/ProjectDetailsHeader.test.tsx`, `apps/desktop/src/components/views/projects/ProjectNotesSection.test.tsx`, `apps/desktop/src/components/Markdown.test.tsx`, `apps/desktop/src/store/ui-store.test.ts`
- Notes: Details › Link calendar event selects an existing read-only calendar event from the next 90 days as the scheduled next step. Search by event title or calendar name across the full upcoming list; at most 200 matches are displayed. Replace and Unlink change only the reference. Elapsed events invite an outcome review; unavailable calendars preserve last known details. Archived projects cannot change links.
- Notes: Wide windows show a separate projects pane beside global navigation. Its collapse/expand buttons preserve selection; drag its vertical divider to resize (width is remembered). Narrow workspaces use an overlay navigator. Projects without active tasks show a compact, left-aligned placeholder that remains a task drop target. A Deferred project still accepts tasks; an Archived project accepts none. Completing one task in an archived project reopens the project and its section.
- Notes: Project Notes and section notes render Markdown tables (a header row, then a `| --- | :---: |` delimiter row). Cells keep bold, code and links; `\|` puts a pipe in a cell; colons in the delimiter row set the column alignment. A wide table scrolls sideways inside its own frame (`data-markdown-table`), which takes keyboard focus for arrow-key scrolling. Task descriptions render tables in the same frame (#1680).
- Notes: Each project remembers whether its Project Notes (`data-project-notes-disclosure`) were left open or collapsed, so opening the project again, or restarting the app, shows them the same way. A new project starts collapsed. The state is per device and per workspace, not synced: workspace local storage `mindwtr:open-project-notes:v1` lists the open project ids (`openProjectNotes` in `ui-store.ts`), is written only on a click, drops deleted projects, and keeps the 200 most recent (#1681).

## Next action prompt

- Reach: Complete the last next action of an active project from any view (checkbox, `x`, status menu, task menu, editor Mark Done or Status set to Done then Save, Board drag to Completed, sidebar drop on Done, Calendar, Pomodoro). The dialog "What's the next action?" offers existing tasks, Add next action, Save & edit, and Complete project. Undo closes it. Bulk completion and Inbox processing do not open it.
- Code: `apps/desktop/src/components/Task/ProjectNextActionPromptHost.tsx` (mounted once in `apps/desktop/src/components/Layout.tsx`), `apps/desktop/src/components/Task/ProjectNextActionPrompt.tsx`
- Checks: `apps/desktop/src/components/views/project-next-action-prompt-flow.test.tsx`, `apps/desktop/src/components/Task/ProjectNextActionPrompt.test.tsx`, `apps/desktop/src/components/Layout.test.tsx`

## Project sections

- Reach: Sidebar › Projects › (project) › Add Section. Each section heading has a menu with move, Move to project…, Convert to project, notes, and reorder actions.
- Code: `apps/desktop/src/components/views/projects/ProjectSectionActionsMenu.tsx`, `apps/desktop/src/components/views/projects/MoveSectionToProjectDialog.tsx`, `apps/desktop/src/components/views/projects/SectionNotesBlock.tsx`, `apps/desktop/src/components/views/projects/section-dnd.tsx`, `apps/desktop/src/components/views/projects/SortableRows.tsx`, `apps/desktop/src/components/ui/SectionSelector.tsx`
- Checks: `e2e/move-section-to-project.spec.ts`, `e2e/convert-section-to-project.spec.ts`, `apps/desktop/src/components/views/projects/ProjectSectionActionsMenu.test.tsx`, `apps/desktop/src/components/views/projects/MoveSectionToProjectDialog.test.tsx`, `apps/desktop/src/components/views/projects/SectionNotesBlock.test.tsx`, `apps/desktop/src/components/views/projects/useProjectSectionActions.test.tsx`, `apps/desktop/src/components/views/projects/SortableRows.test.tsx`, `apps/desktop/src/components/ui/SectionSelector.test.tsx`
- Notes: A task moved into a project from elsewhere lands at the end of the Unsectioned group. Moving an existing section to another project appends the section to the end of the destination project while preserving its notes, contained tasks, task order, and task fields, with Undo (#1632). Convert to project makes a new project from the section with no confirm step: the section name becomes the title, its notes become the project notes, its tasks move to the top level in the same order, and the project joins the source project's Area with the source project's status. The section is removed. The toast shows the name and task count and has Undo (#1288). When Show completed is on in a parallel project with sections, completed tasks appear at the bottom of their own section; unsectioned parallel projects keep them in the collapsed Completed group at the bottom. Show completed also brings back cancelled tasks. The count beside Show completed in the task toolbar's ⋯ menu includes them, and the group heading reads Completed / Cancelled while it holds one (#1691). Open sections display formatted Markdown section notes under the header (`data-section-notes-body`) capped with a More/Less toggle when long; collapsed sections show a single-line preview (`data-section-notes-preview`). Double-click the note or use the section menu to edit, and press Escape, Ctrl/Cmd+Enter, or Done to return to the formatted view.

## Areas and the area filter

- Reach: Sidebar › Area filter, at the top of the sidebar under Add Task (All areas, each area, No area). Areas are managed only in Settings › Manage › Areas (dd 2026-12-06): add, rename (a name another Area uses merges them), color (None clears it), delete, drag to reorder, Sort A–Z and Sort by color. A project's Area field picks the Area; its + button creates one and assigns it.
- Shortcuts: `1`–`9` select area 1–9, `0` clears the filter. `Shift+A` then a digit does the same.
- Selectors: `area-color-picker-root`, `area-color-picker-menu`, `area-color-picker-panel`, `area-color-picker-surface`, `area-color-picker-hue`, `area-color-picker-preview`, `area-color-picker-custom`
- Code: `apps/desktop/src/components/ui/SidebarAreaFilter.tsx`, `apps/desktop/src/components/views/settings/SettingsManagePage.tsx`, `apps/desktop/src/components/views/projects/AreaColorPicker.tsx`, `apps/desktop/src/components/ui/AreaSelector.tsx`
- Checks: `e2e/focus-area-selection.spec.ts`, `e2e/unified-inbox.spec.ts`, `e2e/project-color-override.spec.ts`, `apps/desktop/src/components/ui/SidebarAreaFilter.test.tsx`, `apps/desktop/src/components/views/settings/SettingsManagePage.test.tsx`, `apps/desktop/src/components/views/projects/ProjectDetailsFields.test.tsx`, `apps/desktop/src/components/views/projects/AreaColorPicker.test.tsx`
- Notes: The filter can include and exclude areas without closing between changes. Its compact summary shows the first area and remaining count for each scope; hover or focus exposes the full selection. The adjacent All areas reset clears both scopes. A task in an area with no project is an Area task.

## Someday/Maybe

- Reach: Sidebar › Someday/Maybe. Someday sections group the list; manage them in Settings › Manage › Someday sections.
- Shortcuts: `gs` (Vim, Standard), `Alt+S` (Emacs).
- Code: `apps/desktop/src/components/views/ListView.tsx`, `apps/desktop/src/components/views/list/SomedaySectionMoveDialog.tsx`, `apps/desktop/src/components/ui/SomedaySectionSelector.tsx`, `apps/desktop/src/lib/someday-section-actions.ts`
- Checks: `e2e/someday-sections.spec.ts`, `e2e/list-density-layout.spec.ts`, `apps/desktop/src/components/views/ListView.someday-sections.test.tsx`, `apps/desktop/src/components/views/list/SomedaySectionMoveDialog.test.tsx`

## Waiting For

- Reach: Sidebar › Waiting For. Group › People groups the list by person; the person button on a group heading opens that person's page.
- Shortcuts: `gw` (Vim, Standard), `Alt+W` (Emacs).
- Code: `apps/desktop/src/components/views/ListView.tsx`, `apps/desktop/src/components/Task/TaskItemDisplay.tsx`
- Checks: `apps/desktop/src/components/views/ListView.test.tsx`, `apps/desktop/src/components/views/ListView.waiting-person.test.tsx`, `apps/desktop/src/components/Task/TaskItemDisplay.test.tsx`, `e2e/person-review.spec.ts`
- Notes: Starring a review-due waiting task keeps it waiting. Every waiting row shows "Waiting since <date> · <days>", whatever the Show task age setting; the date is the task's `waitingSince` (set when it entered Waiting), or its creation date for a task that has none.

## Person page

- Reach: Settings › Manage › People › a person's task count, or Waiting For › Group › People › the person button on a group heading.
- Code: `apps/desktop/src/components/views/PersonView.tsx`, `apps/desktop/src/lib/person-agenda-order.ts`, `apps/desktop/src/components/views/list/SortableStoreTaskRow.tsx`, `packages/core/src/people.ts`
- Checks: `apps/desktop/src/components/views/PersonView.test.tsx`, `apps/desktop/src/lib/person-agenda-order.test.ts`, `e2e/person-review.spec.ts`
- Notes: Two sections: Waiting for <name> (waiting tasks, longest wait first) and To discuss with <name> (Next Actions and Inbox items). A task belongs to a person through Assigned To or an exact `@Name` context. All tasks opens Search with `person:"<name>"`, finished tasks included. With two or more topics, each To discuss row has a handle ("Reorder task: <title>"): drag it, or press Space, Up/Down, Space (Escape cancels); the live region reads "<title>. Position N of M". The order is device-local per person in `localStorage` key `mindwtr:view:person:v1` (person name key to task ids, last 50 people), never in synced data; new topics go last, finished or unmatched ones drop out. Waiting for keeps longest wait first.

## Reference

- Reach: Sidebar › Organize › Reference.
- Shortcuts: `ge` (Vim, Standard), `Alt+E` (Emacs).
- Code: `apps/desktop/src/components/views/ListView.tsx`
- Checks: `e2e/reference.spec.ts`
- Notes: Search matches title and notes with all terms. A reference task has a secondary Convert to action button.

## Contexts

- Reach: Sidebar › Contexts. Wide workspaces show a separate collapsible contexts pane beside global navigation; use Collapse contexts panel / Expand contexts panel to hide or restore it. Narrow workspaces use the context selector above tasks. One view covers both @contexts and #tags. Context match and Tag match switch between All and Any.
- Shortcuts: `gc` (Vim, Standard), `Alt+C` (Emacs).
- Code: `apps/desktop/src/components/views/ContextsView.tsx`, `apps/desktop/src/lib/contexts-view-state.ts`
- Checks: `e2e/navigation-submenus.spec.ts`, `e2e/contexts-match-mode.spec.ts`, `e2e/saved-taxonomy.spec.ts`, `apps/desktop/src/components/views/ContextsView.test.tsx`
- Notes: Dropping a dragged task on a context assigns that context and offers undo.

## Calendar

- Reach: Sidebar › Calendar. Modes: Month, Week, Day, and Schedule. Completed shows done and archived tasks on their completion day.
- Shortcuts: `gl` (Vim, Standard), `Alt+L` (Emacs).
- Code: `apps/desktop/src/components/views/CalendarView.tsx`, `apps/desktop/src/components/views/calendar/CalendarDeadlineLane.tsx`, `apps/desktop/src/components/views/calendar/CalendarModals.tsx`, `apps/desktop/src/components/views/calendar/CalendarPlanningPanel.tsx`, `apps/desktop/src/components/views/calendar/CalendarSelectedDayPanel.tsx`
- Checks: `e2e/calendar-timed-deadlines.spec.ts`, `apps/desktop/src/components/views/CalendarView.test.tsx`, `apps/desktop/src/components/views/calendar/use-calendar-month-navigation.test.tsx`, `apps/desktop/src/lib/calendar-view-params.test.ts`, `apps/desktop/src/components/views/calendar/CalendarModals.test.tsx`, `apps/desktop/src/components/views/calendar/CalendarPlanningPanel.test.tsx`
- Notes: Timed deadlines show in a separate deadline lane, not as work blocks. External calendar events come from Settings › Integrations. The last chosen Calendar mode (`Month`, `Week`, `Day`, or `Schedule`) persists across restarts in workspace storage (`mindwtr.calendar.viewMode`), while dropping a dragged task on Calendar rescues `Schedule` to `Week` (#1654).

## Board View

- Reach: Sidebar › More › Board View. Columns: Inbox, Next Actions, Waiting For, Someday/Maybe, Completed.
- Shortcuts: `gb` (Vim, Standard), `Alt+B` (Emacs).
- Code: `apps/desktop/src/components/views/BoardView.tsx`, `apps/desktop/src/components/views/board/BoardFiltersPanel.tsx`
- Checks: `apps/desktop/src/components/views/BoardView.test.tsx`
- Notes: Dragging a card to another column changes its status. Each column header has a fold button ("Hide <column> column"). A folded column is a narrow strip with its label and filtered task count; click the strip ("Show <column> column (N tasks)") to open it. Completed starts folded. Fold choices persist per device in localStorage `mindwtr:view:board:v1` (`foldedColumns`). A card dropped on a folded strip moves to that status.

## Timeline

- Reach: Settings › GTD › Features › Timeline view (turn on). Then Sidebar › More › Timeline. Zoom: Day, Week, Month.
- Shortcuts: `gt` (Vim, Standard), `Alt+T` (Emacs). On a reorder handle: `Space` picks up, `Up`/`Down` move, `Space` drops, `Esc` cancels.
- Selectors: `timeline-scroller`, `timeline-group`, `timeline-group-separator`, `timeline-row-label`, `timeline-bar`, `timeline-project-bar`, `timeline-move-${target.kind}`, `timeline-resize-${edge}`, `timeline-reorder-${target.kind}`, `timeline-date-preview`, `timeline-today-line`, `timeline-axis-major`, `timeline-axis-minor`, `timeline-gridline-minor`, `timeline-omitted-notice`
- Code: `apps/desktop/src/components/views/TimelineView.tsx`, `apps/desktop/src/components/views/timeline/TimelineOrderRow.tsx`, `apps/desktop/src/lib/timeline-date-edit.ts`, `apps/desktop/src/lib/timeline-order.ts`
- Checks: `e2e/timeline-editing.spec.ts`, `e2e/timeline-ordering.spec.ts`, `apps/desktop/src/components/views/TimelineView.test.tsx`, `apps/desktop/src/components/views/TimelineView.date-edit.test.tsx`
- Notes: The feature is off by default; seed `settings.features.timeline = true`. `target.kind` is `task` or `project`; `edge` is the bar end being resized. Date drags preview beside the title without moving the table and save only on confirm. Mouse row handles appear on hover or keyboard focus and stay visible while reordering; touch handles stay visible. Cross-section drops are refused.

## History

- Reach: Sidebar › More › History. Tabs: Done and Archived. Archived has Tasks and Projects segments.
- Shortcuts: `gd` Done, `ga` Archived (Vim, Standard). `Alt+D`, `Alt+Shift+A` (Emacs). `Left`/`Right`/`Home`/`End` switch tabs.
- Code: `apps/desktop/src/components/views/HistoryView.tsx`, `apps/desktop/src/components/views/ArchiveView.tsx`, `apps/desktop/src/components/views/list/CompletedDateFilter.tsx`
- Checks: `e2e/ui-simplification.spec.ts`, `apps/desktop/src/components/views/ArchiveView.test.tsx`, `apps/desktop/src/components/views/list/CompletedDateFilter.test.tsx`, `apps/desktop/src/components/views/ListView.test.tsx`
- Notes: The old `done` and `archived` view ids open the matching History tab. A cancelled task is restored from Archived. Filters on Done and Archived tasks use Completed date presets (Any time, Today, Yesterday, Last 7 days, Last 30 days, This month, Last month) and an inclusive Custom range (From and To) instead of future Task dates.

## Trash

- Reach: Sidebar › More › Trash. Actions: Restore, Restore project, Delete Permanently, Clear Trash.
- Shortcuts: `gT` (Vim, Standard), `Alt+Shift+T` (Emacs).
- Code: `apps/desktop/src/components/views/TrashView.tsx`
- Checks: `e2e/app.spec.ts`, `apps/desktop/src/components/views/TrashView.test.tsx`
- Notes: Trash selects tasks and projects together, so it stays outside the shared Bulk selection rules.

## Obsidian Tasks

- Reach: Settings › Integrations › Obsidian vault import (choose a vault). Then Sidebar › More › Obsidian. Rows offer Bring into Mindwtr.
- Code: `apps/desktop/src/components/views/ObsidianView.tsx`, `apps/desktop/src/components/views/settings/SettingsObsidianSection.tsx`, `apps/desktop/src/lib/obsidian-service.ts`
- Checks: `apps/desktop/src/components/views/ObsidianView.test.tsx`, `apps/desktop/src/components/views/settings/SettingsObsidianSection.test.tsx`
- Notes: Opening `obsidian` with no vault set redirects to Settings.

## Global search and saved searches

- Reach: Sidebar › Search. Results cover tasks, projects, and people. Save Search adds an entry under Sidebar › Saved Searches. Date operators support `date:none`, `due:none`, `start:none`, and `review:none` (plus `-date:none`, etc.) for undated task views such as `status:inbox date:none` (#1642), and `project:none` / `-project:none` isolate tasks without or with a project such as `status:inbox project:none` (#1652).
- Shortcuts: `Ctrl+K` (`⌘K` on macOS) toggles search in every style. Also `/` (Vim, Standard) and `Ctrl+S` (Emacs). `Up`/`Down`/`Enter` pick a result.
- Selectors: `virtualized-task-list`
- Code: `apps/desktop/src/components/GlobalSearch.tsx`, `apps/desktop/src/components/views/SearchView.tsx`, `apps/desktop/src/lib/task-navigation.ts`
- Checks: `e2e/global-search-highlights.spec.ts`, `e2e/saved-search-filter-buttons.spec.ts`, `apps/desktop/src/components/GlobalSearch.test.tsx`, `packages/core/src/global-search-filter.test.ts`, `apps/desktop/src/components/views/SearchView.test.tsx`, `apps/desktop/src/App.search-highlight.test.tsx`, `apps/desktop/src/lib/task-navigation.test.ts`, `apps/desktop/src/components/views/AgendaView.selection.test.tsx`
- Notes: Opening a result outside the current area filter switches the filter to All areas. A next action without a project opens in Focus, unless the Next Actions sidebar item is on or Focus is hidden; then it opens Next Actions. A deferred next action opens in Review. Task links and the follow after Quick Add use the same rule (`resolveTaskNavigationView`). Focus opens the folded section or group that holds the highlighted task for that visit only, without changing the saved fold state, and clears its own filters when they hide it (#1668). The query accepts operators such as `status:`, `context:`, `tag:`, `project:`, and `due:<=7d`. When a search has hidden Done or Archived matches, a button above the results includes them in one click. Save Search also saves the filter buttons: it writes them into the saved query as operators (`buildSavedSearchQuery` in `packages/core/src/global-search-filter.ts`), so saving works with filters alone and a typed-only search saves unchanged. Two or more statuses become one `OR` clause per status. Area, Due this week or next week, Hide future tasks, and Projects only have no operator; a toast names the ones the saved search leaves out (#1652).

## Filters and saved filters

- Reach: Any task list › Filters (Contexts & tags, Projects, Priority, Time estimate, Task dates). Sort and Group sit beside it. Focus and Contexts offer Save filter.
- Code: `apps/desktop/src/components/views/list/ListFiltersPanel.tsx`, `apps/desktop/src/components/views/list/FilterDisclosure.tsx`, `apps/desktop/src/components/views/list/active-filter-chips.ts`, `apps/desktop/src/components/views/list/ViewControls.tsx`, `apps/desktop/src/components/views/list/GroupBySelect.tsx`, `apps/desktop/src/components/views/list/list-toolbar.tsx`, `apps/desktop/src/components/views/list/ToolbarSelect.tsx`
- Checks: `e2e/compact-filters.spec.ts`, `e2e/saved-focus-filter-toggle.spec.ts`, `e2e/ui-simplification.spec.ts`, `e2e/keyboard-ui-compat.spec.ts`, `apps/desktop/src/components/views/list/ListFiltersPanel.test.tsx`, `apps/desktop/src/components/views/list/FilterDisclosure.test.tsx`, `apps/desktop/src/components/views/list/ToolbarSelect.test.tsx`
- Notes: Focus Sort and Group are synced settings (`gtd.focusSortBy`, `gtd.focusGroupBy`) and survive restarts; Show details stays on this computer. A saved filter's sort applies only while the filter is on, and clearing filters keeps the sort (#1302). Reopening a done task (row restore button, keyboard, status picker) runs core `reopenTask`, which restores the status, star and Focus order recorded at completion (`packages/core/src/task-reopen-snapshots.ts`, desktop storage `apps/desktop/src/lib/task-reopen-storage.ts`). Sort and Group keep visible sentence-case labels and aligned icons in compact controls; long values truncate with the full value on hover. Saved Focus filter chips offer Move left and Move right inside the chip menu (hidden at the ends). A chip for a value the view does not apply is muted and does not count as filtering. `Esc` in a view's search input returns focus to the list.

## List presentation

- Reach: Any task list › Show details / Hide details. Settings › General › Look & Feel › Density.
- Shortcuts: `Ctrl+Shift+D` toggles details, `Ctrl+Shift+C` toggles density (`Cmd` on macOS).
- Code: `apps/desktop/src/components/views/list/ViewHeaderActions.tsx`, `apps/desktop/src/lib/density.ts`
- Checks: `e2e/desktop-direct-controls.spec.ts`, `e2e/list-density-layout.spec.ts`, `apps/desktop/src/components/views/list/ViewHeaderActions.test.tsx`

## Completed tasks stay until you leave

- Reach: Complete a task in Focus, Inbox, Next, Waiting, Someday, a project, a context, or a saved search. Every completion path counts: the circle, `x`/`e`/`Ctrl+T`, the status keys, the task menu, the editor, bulk complete, and the sidebar drop on Done.
- What you see: The row stays where it was, checked, struck through and dimmed (`data-recently-completed="true"`). The task is done at once: it saves, syncs, and leaves counts and badges. Leaving the view (another view, project, context or saved search), changing a filter, search, sort or grouping, or reloading drops the row. Coming back does not show it.
- Undo: Click the green check (`data-task-restore-completed`, a checkbox with `aria-checked="true"`) or press the toggle-done key on the row. The task gets back its old status and its Focus star. The Undo toast still works.
- Keyboard: After a keyboard completion, the selection moves to the next row that is not dimmed, so repeated presses complete down the list. Dimmed rows stay in `j`/`k`. Select-all, bulk actions and selection boxes skip them.
- Not kept: Cancelled and skipped tasks, tasks completed on another device, Board cards (the card moves to the Done column), and Review lists.
- Code: `packages/core/src/recently-completed-rows.ts`, `apps/desktop/src/components/views/list/useRecentlyCompletedRows.ts`, `apps/desktop/src/components/Task/TaskItemDisplay.tsx`
- Checks: `packages/core/src/recently-completed-rows.test.ts`, `apps/desktop/src/components/views/ListView.recently-completed.test.tsx`, `apps/desktop/src/components/views/recently-completed-views.test.tsx`, `apps/desktop/src/components/views/AgendaView.test.tsx`, `e2e/keep-completed-visible.spec.ts`

## Task list keyboard

- Reach: Any task list.
- Shortcuts: All styles: `j`/`k` or arrows move, `gg`/`G` first and last, `Enter` expands the selected task, `.` opens the task menu, `s` then `i`/`n`/`w`/`s`/`d`/`a`/`e` sets status (`e` is Reference, matching `g` then `e`; #1302), `Ctrl+C` copies the title, `Ctrl+Click`/`Shift+Click` selects, `Shift+Up`/`Shift+Down` extend the selection, `Ctrl+A` selects all, `Esc` clears it (see Bulk selection). Vim: `V` line-wise selection. Vim: `e` edit, `x` toggle done, `dd` delete, `yy` copy title, `yi` copy with description. Standard: `Shift+Enter` edit, `e` toggle done, `x` select, `F2` rename, `#` delete, `z` undo. Emacs: `Ctrl+N`/`Ctrl+P` move, `Ctrl+E` edit, `Ctrl+T` toggle done, `Ctrl+D` delete, `Ctrl+.` task menu.
- Code: `apps/desktop/src/contexts/keybinding-context.tsx`, `apps/desktop/src/components/views/list/task-list-scope.ts`
- Checks: `e2e/keyboard-ui-compat.spec.ts`, `e2e/task-copy-title.spec.ts`, `apps/desktop/src/contexts/keybinding-context.test.tsx`, `apps/desktop/src/contexts/keybinding-copy.test.tsx`, `apps/desktop/src/components/views/list/task-list-scope.test.tsx`
- Notes: Keys are ignored while an editor, menu, listbox, or modal owns focus. Toggling done on a done task moves it to Inbox. On a row kept after completion, it restores the old status instead.
- Filter box (#1683): `Ctrl+F` (`Cmd+F`) in every style focuses the current view's filter box (`data-view-filter-input`) and selects its text. In Focus, where the box sits in the closed filter panel, it opens the panel first (`data-view-filter-toggle`). `Esc` returns to the list. Code: `apps/desktop/src/lib/keyboard-view-commands.ts`. Check: `apps/desktop/src/contexts/keybinding-view-commands.test.tsx`.
- Go to the task's project (#1683): `gP` (Vim, Standard) or `Alt+Shift+P` (Emacs, matched on the physical P key) opens the selected task's project in Projects with the task highlighted, as a search result does (`navigateToTaskView` in `apps/desktop/src/lib/created-task-follow.ts`). A task without a project does nothing. Check: `apps/desktop/src/contexts/keybinding-view-commands.test.tsx`.
- Saved searches by number (#1683): `g1`-`g9` (Vim, Standard) or `Alt+1`-`Alt+9` (Emacs, matched on the physical digit key) open the saved searches in sidebar order. A number with no saved search does nothing. Bare digits still switch areas. Saved filters (chips in Focus and Contexts) have no number. Check: `apps/desktop/src/contexts/keybinding-view-commands.test.tsx`.
- New project (#1683): `Ctrl+Shift+N` (`Cmd+Shift+N`) in every style opens Projects, shows a collapsed projects panel and puts the cursor in the new-project name field (`#new-project-title`). The key sets `projectView.createProjectRequested` in `apps/desktop/src/store/ui-store.ts`; `ProjectsView` consumes it. Checks: `apps/desktop/src/contexts/keybinding-view-commands.test.tsx`, the #1683 case in `apps/desktop/src/components/views/ProjectsView.test.tsx`.
- Fold sections and groups (#1683): Vim `za` toggles the project section or list group that holds the selected task, `zo`/`zc` open/close it, `zR`/`zM` open/close all. Standard and Emacs: `[` closes, `]` opens, `{` closes all, `}` opens all (Standard keeps `z` for Undo). Covers project sections, Focus's Today's Focus and Next Actions sections and their groups, and grouped Next, Someday and other list groups. The keys click the same header buttons as the mouse, so the fold state is the one clicking saves. After a close, focus sits on the header, so the same key opens it again. Markup: header `data-fold-toggle=<key>` with `aria-expanded`, content `data-fold-member=<key>`. Code: `foldSection`/`foldAllSections` in `apps/desktop/src/lib/keyboard-view-commands.ts`. Checks: `apps/desktop/src/contexts/keybinding-view-commands.test.tsx`, the #1683 case in `apps/desktop/src/components/views/projects/ProjectWorkspace.columns.test.tsx`.

## Move tasks with the keyboard

- Reach: a project sorted by Default, Today's Focus in Focus, a Board column (with Default sort), and the projects panel while a project row has focus.
- Shortcuts: Vim and Standard: `Shift+K` moves the selected task up, `Shift+J` moves it down. All styles, Emacs included: `Alt+Up`/`Alt+Down` (`Option` on macOS). macOS also: `Ctrl+Cmd+Up`/`Ctrl+Cmd+Down`. `Ctrl+Z` (`Cmd+Z`) undoes the whole run of moves of one task.
- Code: `apps/desktop/src/lib/keyboard-reorder.ts` (planner and move queue), `apps/desktop/src/contexts/keybinding-context.tsx`, `apps/desktop/src/components/views/list/task-list-scope.ts`, `apps/desktop/src/components/views/projects/project-task-move.ts` (shared with drag and drop), `apps/desktop/src/components/views/AgendaView.tsx`, `apps/desktop/src/components/views/BoardView.tsx`, `apps/desktop/src/components/views/ProjectsView.tsx`
- Checks: `e2e/keyboard-reorder.spec.ts`, `apps/desktop/src/lib/keyboard-reorder.test.ts`, `apps/desktop/src/contexts/keybinding-reorder.test.tsx`, `apps/desktop/src/components/views/projects/ProjectWorkspace.selection.test.tsx`, `apps/desktop/src/components/views/AgendaView.selection.test.tsx`, `apps/desktop/src/components/views/ProjectsView.test.tsx`
- Notes: The keys call the same store actions as drag and drop (`reorderProjectTasks`, `reorderFocusedTasks`, `reorderBoardTasks`, `reorderProjects`). At the first or last task of a project section the task moves into the next open section, skipping collapsed ones; past the last section it lands in No section. Done tasks and reference rows do not move. A project moves across areas only inside its Active, Deferred or Archived group. At the top or bottom of the list nothing happens. In a sorted list nothing moves and a toast says the list is sorted. Presses made while a move saves wait in a queue (up to 8) and are planned after it, so held keys repeat. Each move is announced to screen readers through a polite live region (`#mindwtr-live-announcer`).

## Add a task next to the selected task

- Reach: any task list with a selected task. The inline field appears only in a project sorted by Default.
- Shortcuts: Vim and Standard: `o` adds below the selected task, `O` (`Shift+O`) adds above it. Emacs: `Ctrl+O` adds below. In the field, `Enter` saves and opens the next field below the new task, `Esc` closes it and returns to the task row.
- Code: `apps/desktop/src/components/views/projects/ProjectInlineTaskInsert.tsx`, `apps/desktop/src/components/views/projects/ProjectWorkspace.tsx`, `apps/desktop/src/components/views/list/task-list-scope.ts`
- Checks: `e2e/keyboard-reorder.spec.ts`, `apps/desktop/src/components/views/projects/ProjectWorkspace.selection.test.tsx`, `apps/desktop/src/contexts/keybinding-reorder.test.tsx`, `apps/desktop/src/components/KeybindingHelpModal.test.tsx`
- Notes: The field is a `[data-inline-task-insert]` form. It takes the quick-add syntax. The new task gets the selected task's project and section and is written into the manual order right next to it (`reorderProjectTasks` with the new id). If the typed syntax moves it to another project or section, the field closes. In a sorted project, Focus or Board, the keys open Quick Add with the selected task's project and section filled in. A selected task without a project falls back to the view's normal add (like `a`). With no selected task the keys do nothing.

## Save a project's sort as its manual order

- Reach: Projects › a project › the `...` button beside Sort (`More options: Sections`) › Save as manual order. The entry shows only while the project uses a sort other than Default and is not archived.
- Code: `apps/desktop/src/components/views/projects/project-sort-once.ts`, `apps/desktop/src/components/views/projects/ProjectTaskToolbarMenu.tsx`, `apps/desktop/src/components/views/projects/ProjectWorkspace.tsx`
- Checks: `apps/desktop/src/components/views/projects/project-sort-once.test.ts`, `apps/desktop/src/components/views/projects/ProjectWorkspace.selection.test.tsx`, `e2e/keyboard-reorder.spec.ts`
- Notes: Each section's live tasks, done tasks included, are sorted with the chosen sort and written with `reorderProjectTasks`; then the project's sort is set to Default, so the visible order stays the same and drag and keyboard moves start working. The toast has Undo, which writes back the old manual order and the old sort. Selector: `[data-project-save-sort]`.

## Keyboard shortcuts help

- Reach: Settings › Advanced › Keyboard and window › Keyboard Shortcuts.
- Shortcuts: `?` (Vim, Standard), `Ctrl+H` or `Ctrl+?` (Emacs). `Ctrl+,` (`Cmd+,`) opens Settings.
- Code: `apps/desktop/src/components/KeybindingHelpModal.tsx`
- Checks: `e2e/ui-simplification.spec.ts`, `apps/desktop/src/components/KeybindingHelpModal.test.tsx`
- Notes: The modal lists only shortcuts for the current Keybinding Style. It opens with its search field focused; typing filters rows by label or keys (any word order, any case, in the current language), the arrow keys move the highlight, and `Esc` closes it. `?` closes the modal while the field is empty and types a `?` once the field has text. Rows are a reference only: `Enter` does not run the highlighted shortcut.

## Task editor

- Save-and-move regression: setting a future start can move the task to Upcoming; removing the owning row releases its editor reference so later edit shortcuts work. Checks: `e2e/task-editor-deferred-save.spec.ts` and the deferred-write case in `TaskItem.test.tsx`.

- Reference contexts: Sidebar › Reference › double-click an item › Contexts. Edit or clear its contexts and Save without changing Reference status. Existing contexts also appear on the row; an empty Contexts field follows the task editor layout. Checks: `apps/desktop/src/components/Task/useTaskItemFieldLayout.test.tsx`, `apps/desktop/src/components/Task/TaskItemDisplay.test.tsx`.
- Inline row checklist editing (#1302, #1692): Expand a task row to toggle items, delete an item with its hover/focus `X` button, or add a new item via the inline "Add Item" input at the bottom of the checklist (`Enter` appends the trimmed item and keeps focus; `Esc` blurs; IME composition is ignored). Every expanded, editable row shows Add Item, also a row with no checklist, so one click on the row and one in the field start a new item. A row hides Add Item when Settings › GTD › Task editor layout hides the checklist and the task has none. Read-only and done rows hide add and delete controls. A delete shows a "Checklist item deleted" toast with Undo, which also answers `Ctrl+Z` (`Cmd+Z`). Undo puts back the same item (id, title and done state) at the index it had; when the checklist changed since the delete, the item goes in at that index or at the end. It offers no redo. Edits write through `updateTaskFromLatest` and core `applyTaskChecklistEdit`. Code: `apps/desktop/src/components/Task/TaskItemDisplay.tsx`, `apps/desktop/src/components/TaskItem.tsx`, `packages/core/src/task-checklist-model.ts`. Checks: `apps/desktop/src/components/Task/TaskItemDisplay.test.tsx`, `apps/desktop/src/components/TaskItem.test.tsx`, `e2e/task-menu-checklist.spec.ts`.
- Hide done checklist items (#1690): under an expanded row's checklist with at least one done item, the Hide done (N) button (above Add Item) hides the done items and Show done (N) brings them back. N counts the done items in the whole checklist, and the n/m progress still counts every item. With every item done and hidden, only the button and Add Item stay. Ticking an item that then hides moves keyboard focus to the Show done (N) button. One choice for every checklist on this device, kept after a restart in local storage `mindwtr:view:checklist:hide-done:v1` (`hideDoneChecklistItems` in `apps/desktop/src/store/ui-store.ts`), never synced. A tick passes the item's full-list index and a delete its id, never the visible position. The task editor's checklist (in the row, the side pane and the pop-up), Inbox processing and task-to-project conversion always show every item. Code: `apps/desktop/src/components/Task/TaskItemDisplay.tsx`. Checks: `e2e/checklist-hide-done.spec.ts`, the #1690 case in `apps/desktop/src/components/TaskItem.test.tsx`.
- Reach: Double-click a task row. Sections: Details, Scheduling, Organization. Fields include Status, Destination (Project/Area), Project section, Description, checklist, attachments, and recurrence; all fields can be assigned to any section in Settings › GTD › Task editor layout. Description sits right under the title by default as a one-line "Add notes..." field that grows as you type; its format toolbar, Preview and Expand appear below the text once it has notes, so focusing it never moves the rows. A saved custom order keeps Description in Details. Single-value fields (Status, Destination, Section, Start, Due, Review, Repeat, Priority, Energy, Estimate, Person) are one-line rows: label on the left, value on the right, consecutive rows grouped in one divider list (`data-testid="task-editor-rows"`, rows `data-field-row="<fieldId>"`). Values use core's `getTaskEditorDisplayValues` text; Status shows its color and icon, Priority its flag, and an overdue due date shows an alert icon in the danger color and reads "Overdue" to screen readers. Status picks the widest form that fits its row (`data-fit-row="status"`, `data-fit-mode`): labeled buttons for every status, beside the row label (`labeled`) or under it (`labeled-stacked`, reached by widening the Pop-up right column with the divider); else icon buttons with only the selected status labeled, beside the row label (`compact`) or under it (`compact-stacked`, which fits the Pop-up right column); else the row and its popover (`menu`). The buttons are a `role="group"` named "Task status"; one click sets the status; the selected button has `aria-pressed="true"` and its status color; icon buttons carry the status name as `aria-label` and tooltip; Tab stops on the selected button and Left/Right/Home/End move between them; right-click Done still asks for a completion date. The fit check measures hidden copies of each form with the real labels, and the icon form reserves room for the longest label, so a click never changes the form (`TaskEditorFitRow` in `TaskEditorFieldRow.tsx`). Tab reaches every row; Enter, Space or a click opens its popover (`role="dialog"` named after the row, `data-task-editor-popover="<fieldId>"`); Arrow keys move through a choice list and Enter or a click picks; Escape closes only the popover; a click elsewhere or a dialog opened from it (Custom recurrence, right-click Done) also closes it, and a half-typed date still commits. Date popovers show the calendar, quick dates (Today, Tomorrow, Next week...), time and reminders in place. Destination, Section and Someday section open their pickers from the row. Contexts and Tags stay chip fields. The in-row editor has no scroll area of its own: the list scrolls it as one page and Save/Cancel stay pinned to the bottom (`data-editor-actions`). In Pop-up mode, Description sits at the top of the left column, above Details. Settings › GTD › Task editor layout › Editor opening picks In the list (in the row, or the side pane on a wide window) or Pop-up. In Pop-up mode, Details (left column) starts open by default while empty Scheduling and Organization sections stay collapsed unless no Basic fields are present on the right; Settings labels each section with its Left/Right column. On wide windows, drag or use arrow keys on the vertical column divider (`data-testid="task-editor-column-divider"`) to resize the two columns (double-click or press Enter/0 to reset; width persists locally per device).
- Repeat only in chosen months (#1664): task editor › Repeat › click the summary row to open the repeat editor. For Daily, Weekly or Monthly, check "Only in these months" (a checkbox); a `role="group"` of 12 month buttons (`aria-pressed`) appears with the task's due or start month selected. Click months to add or remove them; the last chosen month is `aria-disabled` with a hint to choose another month first. Buttons show short month names and carry the full name as `aria-label`. Choosing all 12 months stores no limit. The rule is stored as `BYMONTH` in `recurrence.rrule` only. Yearly hides the option unless an imported rule already has months, which then show and can be removed; switching to Yearly clears them. Rows and the summary show "Only in Jan, Jul". Core: `packages/core/src/recurrence.ts` (`nextIsoFrom`), `packages/core/src/task-editor-schedule.ts` (`canLimitRecurrenceMonths`, `getTaskDraftRecurrenceMonths`, `toggleRecurrenceMonth`, edit kind `months`). Checks: `packages/core/src/recurrence-by-month.test.ts`, the #1664 case in `apps/desktop/src/components/Task/TaskItemFieldRenderer.test.tsx`.
- Shortcuts: `e` (Vim), `Shift+Enter` (Standard), `Ctrl+E` (Emacs). `Ctrl+Enter` (`Cmd+Enter`) saves. `Esc` cancels.
- Create project from task: open a task › Create project from task. The dialog asks for the project name and the first next action (Add another action adds more). Core makes the project from the task: notes, attachments, dates and tags go to the project; the typed actions and then the checklist items become its next actions; contexts and the task's other details go to the first next action; the task goes to Trash. The toast has Undo, which restores the task. A next action is required unless the task has a checklist. Someday and Waiting tasks use the dialog too. A recurring task, or one with reminders or relative dates, skips the dialog and moves into a new project as before; so does a name that matches an existing project. Code: `confirmProjectConversion` and `handlePromoteTaskToProject` in `apps/desktop/src/components/TaskItem.tsx`, `apps/desktop/src/components/TaskProjectConversionDialog.tsx`. Checks: the project cases in `apps/desktop/src/components/TaskItem.test.tsx`, `packages/core/src/checklist-project-conversion.test.ts` (#1675).
- Side pane (#1671): when Settings › GTD › Task editor layout › Editor opening is In the list and the area right of the sidebar is at least 960 px wide (1,264 px in Projects and Contexts, which have their own sidebar), opening a task edits it in a pane beside the list (`aside[data-task-editor-pane]`, named "Edit Task") instead of in the row. Board, Calendar, Timeline, Settings, Obsidian and Trash never use it, and editors inside dialogs (Daily and Weekly Review) stay in their row. The row shows it is open (`data-open-in-editor-pane`). The toolbar (`data-editor-actions`) is fixed at the top: Save on the left (off when nothing changed or a field is in conflict; saving keeps the pane open), the task actions next to it, Close (X) on the right; there is no Cancel. The pane scrolls on its own. Its left edge is a separator ("Resize task editor"): drag it, or focus it and use Left/Right (24 px steps), Home/End; double-click resets to 480 px. The width (400 to 760 px, and the list keeps at least 560 px) is saved in local storage `mindwtr:task-editor-pane:width` on this device. Esc closes the pane and returns focus to the row; when focus is in the list and tasks are selected, Esc clears the selection first. List keys (j/k, `e`, Enter for details) work while focus is in the list, and `e` opens the selected task in the pane (asking first if the open one has unsaved changes). Task menu field items (Tags…, Description…, Recurrence…, Time Estimate…, Reminders…, Checklist…) open the pane at that field, also when it is already open on that task. When the window narrows below the threshold or the setting changes to Pop-up, a clean pane closes; a pane with unsaved changes stays over the list (`data-task-editor-pane="overlay"`) until it is saved or discarded, so the list keeps its width. When the task is completed or deleted elsewhere, a clean pane closes; with unsaved changes, the Unsaved changes prompt says what happened and offers Save, Discard and Stay (Save on a deleted task keeps the changes on it in Trash; after Stay, Done and the convert actions are hidden, and a Save that sets Status to Done is refused until the task is restored from Trash). A task deleted permanently offers only Discard and Stay, and Save stays off. The open pane does not pause sync, archive cleanup, Alt+Left/Right and mouse back/forward, or section dragging in Projects; leaving the view still asks about unsaved changes. The pane does not take the edit lock, so changes from sync, MCP or the Local API reach it: a field the user has not touched shows the new value; a field changed on both sides is marked (`data-task-editor-conflict`) and listed in a notice (`data-testid="task-editor-conflicts"`) with Use new value and Keep mine; Save stays off until each is chosen. Tags, contexts, checklist and attachments changed on both sides merge at Save. Code: `apps/desktop/src/components/Task/TaskEditorPane.tsx`, `task-editor-pane-layout.ts`, `task-editor-pane-context.ts`, `task-draft-rebase.ts`, `TaskEditorConflictNotice.tsx`. Checks: `e2e/task-editor-side-pane.spec.ts`, `apps/desktop/src/components/Task/TaskEditorPane.test.tsx`, `task-draft-rebase.test.ts`, `task-editor-pane-layout.test.ts`, `TaskEditorConflictNotice.test.tsx`, `useTaskItemEditState.test.tsx`.
- Convert to Section: open a task that belongs to a project › Convert to Section. Core makes a section named after the task at the end of the project. The task notes become the section notes, and each checklist item becomes a task in the section. The source task is removed. The app then opens that project in Projects, scrolls the new section header into view and outlines it for 4 seconds (`data-section-id`, `data-highlighted`). With reduced motion the scroll jumps. The toast reads `Created section "<title>" in <project>` and has Undo, which also answers `Ctrl+Z` (`Cmd+Z`). Undo restores the task, removes the section, and purges the tasks the checklist made, so they do not appear in Trash. Code: `handleConvertTaskToSection` in `apps/desktop/src/components/TaskItem.tsx`, `apps/desktop/src/lib/undo-task-to-section.ts`, `projectView.revealSectionId` in `apps/desktop/src/store/ui-store.ts`, `apps/desktop/src/components/views/projects/ProjectWorkspace.tsx`. Checks: `e2e/convert-task-to-section.spec.ts`, the Convert to Section case in `apps/desktop/src/components/TaskItem.test.tsx`, the reveal cases in `apps/desktop/src/components/views/projects/ProjectWorkspace.columns.test.tsx`, `packages/core/src/store-task-to-section.test.ts`.
- Captured time: below the editor's fields, above the Save row, a muted line such as "Captured 2 days ago" shows when the task was created. Hover it for the exact date and time. The text is set when the editor renders and does not tick while it stays open. Check: `apps/desktop/src/components/Task/TaskItemEditor.test.tsx`.
- Rich paste (#1684): copy part of an email or web page and paste it into Description, the expanded editor (Expand), Project Notes, section notes or the Inbox processing notes. When the clipboard holds `text/html` that adds links, bold, italic, strikethrough, headings, lists, quotes, code, rules, tables or images, core's `convertHtmlPasteToMarkdown` (`packages/core/src/html-paste.ts`) turns it into Markdown (headings capped at `###`; text keeps its characters as written, like a plain paste, and only `[`/`]` in link text are escaped); otherwise the plain text pastes as before. Scripts, styles, hidden text, tracking pixels (2 px or smaller, or hidden) and unsafe links are dropped; a layout table becomes text rows, a table with header cells becomes a Markdown table. In Description and the Inbox processing notes a picture is saved as a task attachment, and in Project Notes and section notes as a project attachment (a section's pictures belong to its project). A `data:` image, or a `cid:`/`file:`/`blob:` image filled by an image file on the clipboard, is saved (a `cid:`/`file:`/`blob:` image only when the clipboard holds exactly as many image files as the HTML has such images) and inserted as `![alt](mindwtr://attachment/<id>)` where it was in the message; a remote `http(s)` image is never downloaded and becomes the link `[alt](url)`; an image with no data is left out. Project Notes and section notes show their pictures from the project's attachments (`RichMarkdown`). The Inbox processing notes add the picture to the item's attachments when you file it. In the web build, which cannot upload project or Inbox files, those three fields leave embedded images out with no broken reference. `Ctrl+Shift+V` (`Cmd+Shift+V`) pastes plain text only; a paste inside a fenced or inline code span also stays plain. Copying a single image from a browser still pastes it as an image (#1403). Log: `Rich paste images saved as attachments` (`v1.4.1/rich-html-paste-images`). Code: `apps/desktop/src/lib/rich-paste.ts`, `handleDescriptionPaste` in `apps/desktop/src/components/Task/TaskItemFieldRenderer.tsx`, `importPastedProjectImage` in `apps/desktop/src/components/views/projects/useProjectAttachmentActions.ts`, `apps/desktop/src/components/views/projects/ProjectNotesSection.tsx`, `SectionNotesBlock.tsx`, the section notes textarea in `ProjectWorkspace.tsx`, `importPastedImage` in `apps/desktop/src/components/views/inbox/useInboxProcessingController.ts`, `InboxProcessingWizard.tsx`, `InboxProcessingQuickPanel.tsx`. Checks: `packages/core/src/html-paste.test.ts`, the #1684 cases in `apps/desktop/src/components/Task/TaskItemFieldRenderer.test.tsx` `apps/desktop/src/components/views/projects/ProjectNotesSection.test.tsx`, `SectionNotesBlock.test.tsx`, `useProjectAttachmentActions.test.tsx`, `apps/desktop/src/components/views/inbox/useInboxProcessingController.test.tsx` and `apps/desktop/src/components/InboxProcessingPanels.test.tsx`, `apps/desktop/src/lib/rich-paste.test.ts`, `e2e/rich-note-paste.spec.ts`.
- Code: `apps/desktop/src/components/TaskItem.tsx`, `apps/desktop/src/components/Task/TaskItemEditor.tsx`, `apps/desktop/src/components/Task/TaskEditorFieldRow.tsx`, `packages/core/src/task-editor-model.ts`, `packages/core/src/task-editor-layout.ts`, `apps/desktop/src/components/Task/task-editor-column-width.ts`, `apps/desktop/src/components/Task/TaskItemEditorSurface.tsx`, `apps/desktop/src/components/Task/TaskEditorSection.tsx`, `apps/desktop/src/components/Task/TaskItemFieldRenderer.tsx`, `apps/desktop/src/components/Task/fields/TaskMetadataFields.tsx`, `apps/desktop/src/components/Task/fields/DescriptionField.tsx`, `apps/desktop/src/components/Task/fields/RecurrenceField.tsx`, `apps/desktop/src/components/Task/TaskForm/ChecklistField.tsx`, `apps/desktop/src/components/Task/TaskForm/AttachmentsField.tsx`, `apps/desktop/src/components/Task/TaskItemRecurrenceModal.tsx`
- Checks: `e2e/task-editor-sections.spec.ts`, `e2e/advance-reminder.spec.ts`, `e2e/date-only-reminders.spec.ts`, `e2e/time-input-format.spec.ts`, `e2e/saved-taxonomy.spec.ts`, `apps/desktop/src/components/Task/TaskItemEditor.test.tsx`, `apps/desktop/src/components/Task/fields/DescriptionField.test.tsx`, `apps/desktop/src/components/ui/DateField.test.tsx`, `packages/core/src/task-editor-layout.test.ts`, `apps/desktop/src/components/Task/task-editor-column-width.test.ts`, `apps/desktop/src/components/Task/TaskItemFieldRenderer.test.tsx`, `apps/desktop/src/components/Task/TaskEditorSection.test.tsx`, `apps/desktop/src/components/Task/useTaskItemAttachments.test.tsx`, `apps/desktop/src/components/Task/useTaskItemSubmit.test.tsx`, `apps/desktop/src/components/Task/TaskForm/ChecklistField.test.tsx`, `apps/desktop/src/components/Task/TaskForm/AttachmentsField.test.tsx`, `apps/desktop/src/components/Task/TaskItemRecurrenceModal.test.tsx`
- Notes: Edits live in the Task draft until Save. The default presentation is In the list. Sending a draft back to Inbox drops its Focus star. Attachment links reject network and device paths and unsupported protocols, including browser script, data, and blob URLs. Common local documents and folders open normally; executable files, scripts, shortcuts, app bundles, and unknown file types open their containing folder instead. This also applies to project attachments and Open externally from attachment previews. In the browser, cloud attachments with an inert PDF, raster-image, audio, video, or plain-text MIME can open a preview. HTML, SVG, XHTML, XML, and unknown types download instead; in-app image, audio, and text previews remain available.
- A file the sync server refused 3 times shows "Not synced: the server refused this file" under its title in the editor (file rows and image tiles), the task details rows and image tiles (`apps/desktop/src/components/Task/TaskItemDisplay.tsx`) and project attachment rows (`apps/desktop/src/components/views/projects/ProjectNotesSection.tsx`), from `packages/core/src/attachment-upload-refusal.ts` (`isNeverUploadedAttachmentRefusedHere`). It goes away when the upload succeeds, the sync settings change, or the app restarts.
- Attachments › Add link accepts a copied Mindwtr task link. Opening it shows the task in the current workspace even when another Area is selected. A missing or deleted target shows the task-link message.
- Adding a bare web URL through Attachments › Add link keeps the URL and may replace its generated label after Save. Labels typed with `Title | URL` or Markdown are preserved.
- The task editor can discard abandoned draft file copies. Previously saved files stay on disk when removed or replaced in the editor. Attachment cleanup can reclaim unreferenced files whose removal is still recorded. A superseded file without a removal record may continue to use disk space.

## Task menu

- Copy… groups Copy Title, Copy description (for nonblank descriptions, keeping original Markdown and line breaks), Copy task details (title, project name, start/due values, description, and checklist as plain text), Copy Mindwtr link, and Copy task ID. Copy shortcuts retain their existing behavior.

- Reach: Right-click a task row, or its more-options button. Items include Start Date…, Due Date…, Review Date…, Move to…, Contexts…, Priority…, Add to checklist…, Tags…, Time Estimate…, Recurrence…, Reminders…, Description…, Add checklist item…, Create project from task, Copy…, Rename task, Duplicate, Completion time…, Cancel task, Delete. Each date panel shows its date input, time input, inline calendar, and quick dates in one popover positioned beside the menu without overlapping it.
- Shortcuts: `.` (Vim, Standard), `Ctrl+.` (Emacs). `F2` renames (Standard). Single-letter menu hotkeys activate items in the main menu and `Copy…` submenu, with hotkey letters underlined when opened or navigated via keyboard. A date item opened by its hotkey, `Enter`, `Right`, or a click focuses its date field in the same render that shows the panel; hovering an item opens its panel but leaves focus in the menu. In a date panel, `Tab` and `Shift+Tab` cycle through date, time, Clear, the month arrows, the day grid (one stop; arrow keys move between days), the quick dates, Cancel, and Save. `Esc` closes only the panel and returns to its menu item; a second `Esc` closes the menu.
- Editor items (#1683): Tags… (`g`), Time Estimate… (`i`), Recurrence… (`y`), Reminders… (`b`), Description… (`h`) open the task editor at that field. A hidden field is shown, its editor section opens, and its picker opens or its input takes the cursor. Reminders… opens the Due Date picker with the reminder settings expanded. Add checklist item… (`q`, #1692) expands the row and puts the cursor in its Add Item input, also on a task with no checklist; Enter adds the item and keeps the cursor there, Esc leaves. With the checklist field hidden in the editor layout it opens the editor at the checklist instead. Add to checklist… is a different item: it moves this task into another task's checklist. Time Estimate… needs Time Estimates turned on. Reminders… needs a due date or a start date with a time, as the editor's reminder controls do. Reference tasks get only Tags…, Description… and Add checklist item…. Create project from task (`j`) runs the editor's conversion. Completion time… (`l`) opens the right-click-on-Done prompt: it asks when an open task was done, or edits a done task's completion time. Calendar's menu has no editor, so it leaves these items out.
- Letters: the existing items and the extra actions (Skip this occurrence, Cancel task, Move to section…) keep their letters. Each new item has one fixed letter that no existing item or extra action can take, so it stays the same in every menu. When the letter is not in the label (Recurrence, Reminders and Description in English), it shows after the label.
- Code: `apps/desktop/src/components/Task/TaskQuickActionMenu.tsx`, `apps/desktop/src/components/ui/DateField.tsx`, `apps/desktop/src/components/Task/useTaskQuickActionMenuProps.ts`, `apps/desktop/src/lib/task-clipboard.ts`, `apps/desktop/src/components/ui/DestinationSelector.tsx`, `apps/desktop/src/components/TaskProjectConversionDialog.tsx`
- Checks: `e2e/task-menu-dates.spec.ts`, `e2e/task-menu-contexts.spec.ts`, `e2e/task-menu-checklist.spec.ts`, `e2e/task-menu-project-create.spec.ts`, `e2e/task-copy-title.spec.ts`, `e2e/ui-simplification.spec.ts`, `apps/desktop/src/components/Task/TaskQuickActionMenu.test.tsx`, `apps/desktop/src/components/Task/TaskQuickActionMenu.keys.test.tsx`, `apps/desktop/src/components/TaskItem.quickMenuFields.test.tsx`, `apps/desktop/src/components/Task/useTaskQuickActionMenuProps.test.tsx`, `apps/desktop/src/lib/task-clipboard.test.ts`, `apps/desktop/src/components/ui/DestinationSelector.test.tsx`
- Notes: Destination browsing lists None, Areas, active Projects, then Someday / Waiting projects. Search shows matching Areas before Projects; the highlighted match and Enter selection agree. Projects remain directly selectable. Move to… changes only the Container, never status or dates. Menu edits wait for Save; a project created there is not assigned until Save.

## Bulk selection

- With Time Estimates enabled, open Contexts › Filters › Time estimate › No estimate. Select tasks › Bulk organize › Time estimate to keep, set or clear their estimates. Setting an estimate removes the task from this filter.
- In Bulk organize, set or clear the person or priority independently. Keep existing preserves each selected task’s value. The priority field requires priorities to be enabled.
- Bulk organize status includes Inbox for returning tasks to processing; existing project, notes, tags and dates stay unchanged unless explicitly edited.

- Reach: Any task list, including Focus, › Select. Available toolbar actions include Select All, Add context, Remove context, Add tag, Remove tag, Bulk organize, Export selected tasks as CSV, and Delete. Focus uses the Review bulk actions; the organizer includes contexts. Done leaves the mode.
- Shortcuts: `Ctrl+Click` (`Cmd+Click`) or `Shift+Click` a row. `x` toggles selection (Standard). All styles: `Shift+Up`/`Shift+Down` extend the selection from a fixed anchor (walking back shrinks it), `Ctrl+A` (`Cmd+A`) outside text fields selects every task in the list, `Esc` clears the selection. Vim: `V` starts a line-wise selection on the selected task, `j`/`k`/`gg`/`G` and the arrows extend it, `V` or `Esc` ends it.
- Keyboard bulk actions: with a selection, the row keys act on the whole selection in one store write, with one Undo toast and Redo: toggle done (Vim `x`, Standard `e`, Emacs `Ctrl+T`; when every selected task is done, each reopens), delete (Vim `dd`, Standard `#`, Emacs `Ctrl+D`; no confirmation, like single delete, and the tasks go to Trash), and the `s` status chords. `.` focuses the bulk toolbar instead of one task menu. The selection clears after the action. `Shift+J`/`Shift+K` and `Alt+Up`/`Alt+Down` move the selected tasks as one block when the cursor task is in the selection, and the selection stays; in a project, only the selected tasks in the cursor's section group move. Board, Calendar, person pages and Trash have no bulk selection, so these keys keep their single-task behavior there; Shift+arrows move like arrows.
- Code: `apps/desktop/src/components/views/list/task-list-scope.ts`, `apps/desktop/src/contexts/keybinding-context.tsx`, `apps/desktop/src/components/views/list/BulkSelectionToolbar.tsx`, `apps/desktop/src/components/views/list/ListBulkActions.tsx`, `apps/desktop/src/components/views/list/TaskBulkOrganizeModal.tsx`, `apps/desktop/src/components/views/review/ReviewBulkActions.tsx`, `apps/desktop/src/components/TokenPickerModal.tsx`
- Checks: `e2e/reference.spec.ts`, `e2e/keyboard-multi-select.spec.ts`, the multi-select cases in `apps/desktop/src/components/views/list/task-list-scope.test.tsx` and `apps/desktop/src/contexts/keybinding-context.test.tsx`, `apps/desktop/src/components/views/list/ListBulkActions.test.tsx`, `apps/desktop/src/components/views/list/TaskBulkOrganizeModal.test.tsx`, `apps/desktop/src/components/views/list/useTaskSelection.test.tsx`, `apps/desktop/src/components/views/list/useSelectedTasksCsvExport.test.tsx`, `apps/desktop/src/components/views/projects/ProjectWorkspace.selection.test.tsx`, `apps/desktop/src/components/views/review/ReviewBulkActions.test.tsx`
- Notes: Destructive toolbar bulk actions confirm first. Keyboard bulk delete does not confirm, like keyboard single delete. Bulk deletes offer undo, and a store rejection shows an error, never a false success.

## Drag and drop

- Reach: Drag a task row onto a sidebar item (Inbox, Someday/Maybe, Waiting For, Reference, History, Calendar), onto a project or area in the projects panel, onto a context, onto a calendar day, onto a Board View column, or within Today's Focus to reorder.
- Code: `apps/desktop/src/components/Layout.tsx`, `apps/desktop/src/lib/calendar-task-drag.ts`, `apps/desktop/src/components/views/projects/projects-view-dnd.ts`, `apps/desktop/src/components/views/projects/project-area-dnd.tsx`, `apps/desktop/src/components/views/projects/section-dnd.tsx`, `apps/desktop/src/components/views/list/SortableStoreTaskRow.tsx`, `apps/desktop/src/components/views/BoardView.tsx`
- Checks: `e2e/timeline-ordering.spec.ts`, `apps/desktop/src/components/Layout.test.tsx`, `apps/desktop/src/components/views/ProjectsView.test.tsx`, `apps/desktop/src/components/views/BoardView.test.tsx`, `apps/desktop/src/components/views/ContextsView.test.tsx`
- Notes: Dropping on History marks the task done. Dropping on a project or area is a Move and keeps the status. Rows cannot be dragged while editing, expanded, or in selection mode.

## Undo and redo

- Reach: The toast after a complete, delete, or move shows Undo. Settings › General › Input › Undo notifications.
- Shortcuts: `Ctrl+Z` (`Cmd+Z`) undo and `Ctrl+Shift+Z` (`Cmd+Shift+Z`) redo, outside text fields, in every style. `z` undo (Standard). `u` undo and `Ctrl+R` redo (Vim; `Ctrl+R` never reloads the window there).
- Redo: one step, like undo. After an undo, redo runs the original action again through the store (complete, status change, delete, bulk delete), then offers Undo again. Any new undoable action drops the redo, and so does any other local edit (an editor save, a drag, a settings change), because each one moves the store's `lastDataChangeAt`. Redo refuses with "The task changed since the undo. Redo was skipped." when a task's revision changed after the undo. Undos for projects, sections, calendar and timeline dates, context drops, checklist moves, cancellations and Someday sections offer no redo.
- Code: `apps/desktop/src/components/ToastHost.tsx`, `apps/desktop/src/lib/undo-registry.ts`
- Checks: `e2e/someday-sections.spec.ts`, `apps/desktop/src/components/ToastHost.test.tsx`, `apps/desktop/src/lib/undo-registry.test.ts`, the redo cases in `apps/desktop/src/contexts/keybinding-context.test.tsx`

## Daily Review

- Reach: Sidebar › Review › Start daily review. Steps include Process Inbox and Today’s Focus.
- Code: `apps/desktop/src/components/views/review/DailyReviewModal.tsx`
- Checks: `e2e/review.spec.ts`, `apps/desktop/src/components/views/review/DailyReviewModal.test.tsx`
- Notes: The focus step obeys the Today's focus limit. Waiting For follows a valid review date, falling back to the task's start date; future dates defer the prompt. Finishing the guide does not mark individual reminders reviewed.

## Weekly Review

- Reach: Sidebar › Review › Start weekly review. Steps: Process Inbox, Stale items, Review Calendar, Waiting For, Contexts (optional), Review Projects, Someday/Maybe, All Done!. All Done! has Share my reflection.
- Weekly Review: Expand a Someday section to see its tasks and parked projects, including empty projects. Future review dates appear under Not due yet. The Waiting For step lists Waiting projects above waiting tasks, with Reactivate; a project with a future review date appears under Not due yet. At Review Complete, open the weekly recap details to see task titles and counts by project or Area for the displayed dates.
- Shortcuts: `gr` opens Review (Vim, Standard), `Alt+R` (Emacs).
- Code: `apps/desktop/src/components/views/ReviewView.tsx`, `apps/desktop/src/components/views/review/WeeklyReviewModal.tsx`, `apps/desktop/src/components/views/review/ReviewHeader.tsx`, `apps/desktop/src/components/views/review/ReviewTaskList.tsx`, `apps/desktop/src/components/views/review/ReviewFiltersBar.tsx`, `apps/desktop/src/components/ShareCardDialog.tsx`
- Checks: `e2e/review.spec.ts`, `e2e/share-card.spec.ts`, `e2e/person-review.spec.ts`, `apps/desktop/src/components/views/ReviewView.test.tsx`, `apps/desktop/src/components/views/review/WeeklyReviewModal.test.tsx`, `apps/desktop/src/components/ShareCardDialog.test.tsx`
- Notes: Start daily review and Start weekly review are workflow actions in the header, separate from Due for review / All open tasks filters. Both use the toolbar height; Weekly Review remains the primary action. Settings › GTD › Weekly review flow can add a contexts step. Waiting For follows a valid review date, falling back to the task's start date; future dates stay under Not due yet. The share card holds only the date and the user's note, never task data.

## Onboarding

- Reach: First launch shows Welcome to Mindwtr with Start using Mindwtr, Import tasks, Set up sync, and Skip onboarding.
- Code: `apps/desktop/src/components/DesktopOnboardingFlow.tsx`, `apps/desktop/src/components/GettingStartedActions.tsx`, `apps/desktop/src/lib/desktop-onboarding-events.ts`
- Checks: `e2e/onboarding.spec.ts`, `apps/desktop/src/components/DesktopOnboardingFlow.test.tsx`, `apps/desktop/src/components/GettingStartedActions.test.tsx`
- Notes: Start using Mindwtr adds a Getting Started project and two sample Inbox items. Import and sync choices open Settings with a hint and a way back.

## Startup prompts

- Reach: Shown at launch, one at a time: announcement, then update reminder, then donation ask.
- Code: `apps/desktop/src/components/StartupPromptModal.tsx`, `apps/desktop/src/components/AppAnnouncementModal.tsx`, `apps/desktop/src/lib/prompt-test-controls.ts`, `apps/desktop/src/App.tsx`
- Notes: Prompts wait for the shared gate: settings loaded, onboarding settled, no close prompt, no external sync change. They never show in tests or the sandbox. In dev builds, dispatch window event `mindwtr:prompt-test` with `detail.kind` set to `announcement`, `donation`, `update`, or `review` to force one.

## Close window prompt

- Reach: Close the main window. The dialog Close Mindwtr? offers Keep running in tray, Quit the app, and Don't ask again. Settings › Advanced › Keyboard and window › Close window behavior changes it later.
- Code: `apps/desktop/src/components/CloseBehaviorModal.tsx`, `apps/desktop/src/lib/window-behavior.ts`, `apps/desktop/src/lib/close-request-handler.ts`
- Notes: The default is ask, except Flatpak, which defaults to tray. With the tray icon hidden, tray behavior quits instead. Native app only.

## App lock

- Reach: Settings › Advanced › Privacy › App lock. Tray › Lock Mindwtr. The lock screen shows Mindwtr is locked and Unlock.
- Shortcuts: `Ctrl+Shift+L` (`Cmd+Shift+L`) locks when app lock is on.
- Selectors: `app-lock-screen`
- Code: `apps/desktop/src/components/AppLockGate.tsx`, `apps/desktop/src/components/views/settings/AppLockSettingsSection.tsx`, `apps/desktop/src/lib/app-lock.ts`, `apps/desktop/src-tauri/src/app_lock.rs`
- Checks: `apps/desktop/src/components/AppLockGate.test.tsx`, `apps/desktop/src/components/views/settings/AppLockSettingsSection.test.tsx`
- Notes: Supported only on Windows (Windows Hello) and macOS (Touch ID or passcode). The setting is hidden on Linux and in the web build. It protects the view, not the database.

## Sandbox

- Reach: Settings › Data › Open sandbox. A banner shows Sandbox · Sample data with Reset sample data and Exit sandbox.
- Code: `apps/desktop/src/components/sandbox/OpenSandboxSetting.tsx`, `apps/desktop/src/components/sandbox/SandboxBanner.tsx`, `apps/desktop/src/components/views/SandboxSettingsView.tsx`, `apps/desktop/src/lib/sandbox-session.ts`
- Checks: `e2e/sandbox.spec.ts`, `apps/desktop/src/components/sandbox/OpenSandboxSetting.test.tsx`
- Notes: Sandbox edits never touch the personal workspace. Settings shows a reduced page in the sandbox, and the MCP server is unavailable there.

## Workspaces

- Reach: Settings › Data › Workspaces › Add workspace. Sidebar › Workspace switcher.
- Code: `apps/desktop/src/components/views/settings/SettingsWorkspacesSection.tsx`, `apps/desktop/src/components/workspaces/SidebarWorkspaceSwitcher.tsx`, `apps/desktop/src/components/workspaces/use-workspaces.tsx`
- Checks: `apps/desktop/src/components/workspaces/workspaces-ui.test.tsx`
- Notes: iCloud sync is offered only in the default workspace.

## Task links

- Reach: Task menu › Copy Mindwtr link. Opening a `mindwtr://open?task=<id>` link opens that task.
- Code: `apps/desktop/src/hooks/use-task-deep-link.ts`, `apps/desktop/src/lib/task-clipboard.ts`
- Checks: `apps/desktop/src/hooks/use-task-deep-link.test.tsx`

## Windows Widgets Board widget

- Reach: Windows 11 › Win+W › Add widgets › Mindwtr › Today's Focus. Only the Microsoft Store (MSIX) install has it. The installer, portable and winget builds have no package identity, so they show no widget.
- Shows: the Focus list from the same payload as the macOS widget (`buildDesktopWidgetPayload`): 2 tasks in small, 3 in medium, 9 in large, plus Quick capture. Clicking a task or Quick capture sends an `Action.Execute` action to the provider, which opens `mindwtr://open?task=<id>` or `mindwtr://capture` through the shell. `mindwtr://capture` opens Quick Add on every desktop platform. Colors follow the Widgets Board theme.
- Code: `apps/desktop/src/lib/desktop-widget-sync.ts`, `apps/desktop/src/lib/desktop-widget-data.ts`, `apps/desktop/src-tauri/src/windows_widget.rs`, `apps/desktop/src-tauri/src/windows_widget_provider.rs`, `apps/desktop/src-tauri/src/windows_widget_card.rs`, `apps/desktop/src-tauri/src/windows_widget_card.json`, `apps/desktop/src-tauri/src/windows_widget_bindings.rs`, `scripts/ci/build-msstore-package.ps1`, `apps/desktop/src-tauri/icons/widgets-board`
- Checks: `apps/desktop/src/lib/desktop-widget-sync.test.ts`, `apps/desktop/src/lib/desktop-widget-data.test.ts`, `apps/desktop/src-tauri/src/windows_widget_card.rs`, `apps/desktop/src-tauri/src/windows_widget.rs`, `.github/workflows/ci.yml`
- Notes: The Widgets Board starts `mindwtr.exe --widgets-board-provider`, a COM server that implements IWidgetProvider and exits when the board releases it. The app writes `windows-widget-payload.json` in the device data folder on every save and pushes the new card to pinned widgets. The MSIX script declares the widget only when the icon folder has `widgets-board/`, so a Store flight built from an older release binary stays without it. CI job Desktop Native (Windows) packs the manifest with MakeAppx to validate it. `windows_widget_bindings.rs` is generated by `windows-bindgen` 0.61.1 from `Microsoft.Windows.Widgets.winmd` (NuGet `Microsoft.WindowsAppSDK.Widgets` 2.7.0) with `--filter` on the widget provider types, `--reference windows,skip-root,Windows --implement --flat --no-comment`, then `rustfmt`. The package depends on the `Microsoft.WindowsAppRuntime.2` framework, which the Store installs.

## Save failure banner

- Reach: Appears at the top when a save fails: "Your latest changes could not be saved." with Try again.
- Code: `apps/desktop/src/components/PersistenceFailureBanner.tsx`
- Checks: `apps/desktop/src/components/PersistenceFailureBanner.test.tsx`

## Settings search

- Reach: Sidebar › Settings › Search settings… box at the top of the settings sidebar.
- Shortcuts: `Up`/`Down` move, `Enter` opens the match, `Esc` clears.
- Code: `apps/desktop/src/components/views/SettingsView.tsx`, `apps/desktop/src/components/views/settings/SettingsSidebar.tsx`, `apps/desktop/src/components/views/settings/settings-search.ts`, `packages/core/src/settings-search-keys.ts`
- Checks: `e2e/ai-request-timeout.spec.ts`, `apps/desktop/src/components/views/settings/SettingsSidebar.test.tsx`, `apps/desktop/src/components/views/settings/settings-search.test.tsx`, `apps/desktop/src/components/views/settings/settings-search-coverage.test.tsx`
- Notes: A match opens its page, expands its section, and highlights the row (`data-settings-key`).

## Settings › General

- Reach: Settings › General. Look & Feel (Appearance, Density, Text size, Font, Show task age, Sidebar views), Localization (Language), Regional formats (Week starts on, Date format, Calendar system, Time format), Input (Global quick add shortcut, Undo notifications).
- Notes: E-Ink renders project/area accents, Calendar and Timeline indicators, group dots and review badges in monochrome. Review state labels keep a light fill and dark text. Stored colors and color-picker swatches are unchanged.
- Shortcuts: `Ctrl+=`, `Ctrl+-`, `Ctrl+0` zoom in, out, and reset (`Cmd` on macOS). `Ctrl`+wheel also zooms.
- Code: `apps/desktop/src/components/views/settings/SettingsMainPage.tsx`, `apps/desktop/src/lib/theme.ts`, `apps/desktop/src/lib/webview-zoom.ts`
- Checks: `e2e/a11y.spec.ts`, `e2e/ukrainian.spec.ts`, `e2e/time-input-format.spec.ts`, `apps/desktop/src/components/views/settings/SettingsMainPage.test.tsx`, `apps/desktop/src/components/views/settings/useSettingsMainPage.test.tsx`

## Settings › GTD

- Reach: Settings › GTD. Auto-archive done tasks, Default schedule time, Today's focus limit, Include tasks starting today in Today, Default project flow, Features (Timeline view, Pomodoro timer), Default capture method (including Look up page titles), Weekly review flow, Inbox processing, Task editor layout.
- Code: `apps/desktop/src/components/views/settings/SettingsGtdPage.tsx`
- Checks: `apps/desktop/src/components/views/settings/SettingsGtdPage.test.tsx`

## Settings › Manage

- Reach: Settings › Manage. Areas, People, Someday sections, Contexts, Tags. Each can be renamed, deleted, or reordered.
- Code: `apps/desktop/src/components/views/settings/SettingsManagePage.tsx`
- Checks: `e2e/person-review.spec.ts`, `e2e/saved-taxonomy.spec.ts`, `apps/desktop/src/components/views/settings/SettingsManagePage.test.tsx`
- Notes: Unused contexts and tags saved here survive reload and appear in the task editor. A person's task count opens their person page.

## Settings › Notifications

- Reach: Settings › Notifications. Task reminders, Default task reminders, Start date reminders, Due date reminders, Review date reminders, Weekly review (Review day, Review time), Daily digest (Morning briefing, Evening review).
- Code: `apps/desktop/src/components/views/settings/SettingsNotificationsPage.tsx`, `apps/desktop/src/lib/notification-service.tsx`
- Checks: `e2e/advance-reminder.spec.ts`, `apps/desktop/src/components/views/settings/SettingsNotificationsPage.test.tsx`

## Settings › Sync

- Reach: Settings › Sync › Sync backend: Off, Cloud Sync (Dropbox, iCloud), Folder / File Sync (File), Advanced / Custom Server (WebDAV, Self-hosted). Then Encryption, Settings sync options, Background sync, Sync history, Recovery snapshots, and Sync now.
- Shortcuts: `Ctrl+Alt+S` (Linux/Windows), `Cmd+Option+S` (macOS) syncs now.
- Code: `apps/desktop/src/components/views/settings/SettingsSyncPage.tsx`, `apps/desktop/src/components/views/settings/sync/SyncConfigurationSection.tsx`, `apps/desktop/src/components/views/settings/sync/SyncEncryptionSection.tsx`, `apps/desktop/src/components/views/settings/sync/SyncStatusSection.tsx`, `apps/desktop/src/lib/sync-service.ts`
- Checks: `apps/desktop/src/components/views/settings/sync/SyncConfigurationSection.test.tsx`, `apps/desktop/src/components/views/settings/sync/SyncEncryptionSection.test.tsx`, `apps/desktop/src/components/views/settings/sync/SyncStatusSection.test.tsx`
- Notes: iCloud shows only on macOS in the default workspace. The desktop connection test and sync support Basic authentication to a local SiYuan workspace under `/webdav/data/` on a loopback IP. Test WebDAV connection shows an origin rejection when the server identifies that cause. A new destination stays off until its probe passes (one Sync run). A new destination that holds unencrypted data while this device has encryption on is saved without writing to it; the Encryption card then offers Encrypt this sync location and Turn off encryption. Encryption covers File, WebDAV, and Dropbox only. Real-backend checks follow the sync-device-testing skill.
- Upgrade: Settings › Sync › Encryption › Upgrade sync encryption opens an explicit current-passphrase confirmation. Update every device first; older clients cannot read the result. The service uses a verified durable local copy, checks `data.json.enc` before downloading attachments, and stops on mismatches or unavailable storage. When `data.json.enc` differs from the local copy, it reports a count-only difference summary and offers **Upgrade using this local library** to archive the legacy remote files and publish the local library in format 2 so other devices can merge on normal sync; missing/invalid remote files or attachment hash mismatches still refuse. Keep the upgrade passphrase for retained encrypted recovery archives, even after changing the active passphrase. An interrupted format upgrade can retry; other unfinished encryption transitions do not expose this action. No upgrade runs automatically during unlock.

## Settings › Data

- Reach: Settings › Data. Expand Workspaces to add, rename, or switch workspaces. Backup contains Export Backup, Export CSV, Export as TaskNotes, Restore Backup, and Merge Backup. Expand Import Data for Todoist, TickTick, DGT GTD, OmniFocus, Microsoft To Do, and Mindwtr CSV. Choose Microsoft To Do to preview a classic Outlook Tasks CSV before importing. Expand Archive retention, Attachment cleanup, or Diagnostics for their controls. Open sandbox is available directly.
- Code: `apps/desktop/src/components/views/settings/SettingsDataPage.tsx`, `apps/desktop/src/components/views/settings/sync/DataTransferSections.tsx`, `apps/desktop/src/components/views/settings/sync/AttachmentsCleanupSection.tsx`, `apps/desktop/src/components/views/settings/ArchiveRetentionSection.tsx`, `apps/desktop/src/lib/data-transfer.ts`
- Checks: `apps/desktop/src/components/views/settings/sync/DataTransferSections.test.tsx`, `apps/desktop/src/components/views/settings/useSettingsDataPage.test.tsx`, `apps/desktop/src/components/views/settings/ArchiveRetentionSection.test.tsx`

## Diagnostics

- Reach: Settings › Data › Diagnostics. Debug logging, Log file, Save log, Clear log, Opt out of diagnostics.
- Code: `apps/desktop/src/components/views/settings/sync/DiagnosticsSection.tsx`, `apps/desktop/src/lib/app-log.ts`
- Checks: `apps/desktop/src/components/views/settings/sync/DiagnosticsSection.test.tsx`
- Notes: Field testers confirm fixes only through this log. A fix on a path the screen cannot show adds a `releaseCheck` log line (AGENTS.md).

## Settings › Integrations

- Reach: Settings › Integrations › External calendars to add an ICS URL, choose a local .ics file, or manage existing feeds. Expand System calendar for access and task push settings. Other entries include Obsidian vault import, Email capture (IMAP), Gmail, and Local MCP server (advanced).
- Code: `apps/desktop/src/components/views/settings/SettingsIntegrationsPage.tsx`, `apps/desktop/src/components/views/settings/SettingsCalendarPage.tsx`, `apps/desktop/src/components/views/settings/SettingsObsidianSection.tsx`, `apps/desktop/src/components/views/settings/SettingsEmailCaptureSection.tsx`, `apps/desktop/src/components/views/settings/SettingsGmailCaptureSection.tsx`
- Checks: `e2e/docs-links.spec.ts`, `apps/desktop/src/components/views/settings/SettingsCalendarPage.test.tsx`, `apps/desktop/src/components/views/settings/useCalendarSettings.test.tsx`, `apps/desktop/src/components/views/settings/SettingsObsidianSection.test.tsx`, `apps/desktop/src/components/views/settings/SettingsGmailCaptureSection.test.tsx`
- Notes: System calendar push is offered on macOS and Linux only. A hint under the push switch says to turn push on for one device only when calendars sync between devices. Gmail can be missing from a build.

## Local MCP server

- Reach: Settings › Integrations › Local MCP server (advanced). Enable local MCP server, MCP port, Allow task and project edits, Allow archiving, Allow deletion, Copy connection details, Copy for Codex, Regenerate access token.
- Code: `apps/desktop/src/components/views/settings/SettingsMcpSection.tsx`, `apps/desktop/src/lib/mcp-server.ts`, `apps/desktop/src-tauri/src/mcp_server.rs`, `apps/desktop/src-tauri/src/mcp_tools.rs`
- Checks: `apps/desktop/src/components/views/settings/SettingsMcpSection.test.tsx`, `apps/desktop/src/components/views/CalendarView.external-refresh.test.tsx`
- Notes: Default port is 8722 on 127.0.0.1 with a bearer token. Native app only, outside the sandbox. Regenerating the token revokes every old connection. Each successful write sends the `local-api-data-changed` event, so the open window shows the edit right away.

## Settings › AI assistant

- Configured-provider Clarify in the task editor and Inbox, and inline editor suggestions, offer an optional Area for an unassigned task. Select the Area chip to add it to the draft.
- Reach: Settings › AI assistant. Enable AI assistant (Provider: OpenAI, Gemini, Anthropic (Claude) or OpenAI-compatible; Model, API key, Custom OpenAI-compatible base URL, Extra request parameters, Request timeout, Copilot model, Reasoning effort), Speech to text. In the task editor: AI assistant, AI clarify, AI breakdown.
- Code: `apps/desktop/src/components/views/settings/SettingsAiPage.tsx`, `apps/desktop/src/components/views/settings/useAiSettings.ts`, `apps/desktop/src/components/Task/TaskEditorAiPanels.tsx`, `apps/desktop/src/lib/ai-config.ts`, `apps/desktop/src/lib/ai-openai-compatible-startup.ts`, `apps/desktop/src-tauri/src/config.rs`, `apps/desktop/src/lib/speech-to-text.ts`
- Checks: `e2e/ai-request-timeout.spec.ts`, `apps/desktop/src/components/views/settings/SettingsAiPage.test.tsx`, `apps/desktop/src/components/views/settings/useAiSettings.test.tsx`, `apps/desktop/src/lib/ai-config.test.ts`, `apps/desktop/src/lib/ai-openai-compatible-startup.test.ts`, `apps/desktop/src/components/Task/useTaskItemAi.copilot.test.tsx`, `apps/desktop/src-tauri/src/config.rs`
- Notes: The base URL and Extra request parameters rows show only for OpenAI-compatible; official OpenAI ignores a stored base URL and keeps it hidden, so switching back to OpenAI-compatible restores it. Reasoning effort shows for OpenAI and OpenAI-compatible. OpenAI-compatible keeps its API key in its own keychain slot, and the key is optional for local servers. Speech to text keeps its own OpenAI provider, key and server URL.

## Settings › Advanced

- Reach: Settings › Advanced. Keyboard and window (Keybinding Style, Keyboard Shortcuts, Window decorations, Close window behavior, Show system tray icon, Launch at startup), Privacy (App lock), Automation (Local API), Rendering (Use software rendering), Network (Proxy URL).
- Code: `apps/desktop/src/components/views/settings/SettingsAdvancedPage.tsx`, `apps/desktop/src/lib/launch-at-startup.ts`
- Checks: `e2e/ui-simplification.spec.ts`, `apps/desktop/src/components/views/settings/SettingsAdvancedPage.test.tsx`, `apps/desktop/src/components/views/settings/useSettingsAdvancedPage.test.tsx`
- Notes: Window decorations shows on Linux and macOS. On macOS the title bar takes the theme's background color (`watchThemeBackgroundColor` in `apps/desktop/src/lib/theme.ts`). On macOS, turning decorations off hides the window title and the three window buttons but keeps the window titled, so Cmd+W, Cmd+M, Cmd+Q, edge resizing and dragging the empty top strip still work. Linux and Windows remove the real decorations (`set_window_decorations` in `apps/desktop/src-tauri/src/ui.rs`, `apps/desktop/src-tauri/src/macos_window_chrome_bridge.m`).

## Local API

- Repository helper: `scripts/mindwtr-api.ts` also supports task-list versions, conditional PATCH/complete/archive, durable create receipts and normalized unchanged PATCH. Versions and receipts stay scoped to the issuing server/workspace. Owning helper files: `scripts/mindwtr-automation-core.ts`, `scripts/mindwtr-automation-storage.ts`, `scripts/mindwtr-helper-reliability.ts`; checks: `scripts/mindwtr-api.test.ts`, `scripts/mindwtr-helper-reliability.test.ts`, `scripts/mindwtr-automation-storage.test.ts`. Diagnostic: `v1.3.9/helper-api-reliability` on stderr.

- Reach: Settings › Advanced › Automation › Enable local API server, Port, Bearer token.
- Code: `apps/desktop/src/components/views/settings/SettingsAdvancedPage.tsx`, `apps/desktop/src/lib/local-api-server.ts`, `apps/desktop/src-tauri/src/local_api.rs`
- Checks: `apps/desktop/src/components/views/settings/SettingsAdvancedPage.test.tsx`, `apps/desktop/src/components/views/settings/useSettingsAdvancedPage.test.tsx`
- Notes: Default port is 3456. Native app only. The MCP server calls the same operations.


### Task reliability

- Reach: native app › Settings › Advanced › Local API, or MCP server. Enable edits for writes and use that service's bearer credential.
- Polling and references: task-list GETs support query-scoped strong ETags and `If-None-Match`; unchanged replies are bodyless 304 responses. Poll `?all=1&deleted=1` when the complete retained tombstone snapshot is needed. Reads still load/hash the snapshot. `/sections` (`projectId` optional) and `/people` expose live raw records, or `deleted=1`; native and standalone MCP list tools support these reads with writes disabled. Single section/person lookups and person mutations remain unavailable in Local API mode.
- Project sections: desktop REST clients with edits enabled can create using `POST /sections` (`projectId`, `title`) or rename using `PATCH /sections/:id` (`title`). Discover `sectionCreate` and `sectionRename` via `/health`. A matching live title in the same project reuses its ID on create; a rename collision returns 409.
- Read: `GET /tasks/:id` returns sibling `version` and a quoted strong `ETag`; REST and MCP task lists return sibling `versions` by task ID without changing task objects. Authenticated `/health` reports `apiVersion: 2` and explicit capabilities. PATCH, complete and archive accept optional `If-Match` (wildcard or comma-separated quoted entity tags; weak tags never match). Built-in MCP update, complete and archive tools accept optional `expectedVersion`. Stale requests return `task_version_conflict` (HTTP 412) without writing.
- Create: `POST /tasks` accepts optional `Idempotency-Key`; built-in MCP `mindwtr_add_task` accepts `idempotencyKey`. Tokens are 1–128 visible ASCII characters. Identical retries return the original result for seven days, including after edits or deletion; changed payloads return `idempotency_conflict`. Receipts are local to the workspace SQLite database and authenticated credential. At 10,000 unexpired receipts, new keyed creates return `idempotency_capacity`; existing receipts still replay. After expiry, reuse can create another task.
- Compatibility: `/v1/tasks` and `/v1/tasks/:id` protect creation/PATCH against older servers. `/v2/tasks/:id/complete` and `/v2/tasks/:id/archive` require `If-Match`; older servers refuse these routes. Standalone MCP uses `/v2` for conditional completion and never falls back to an unconditional write. Omitting protection preserves ordinary writes. A normalized unchanged PATCH preserves revision metadata and skips task writes and snapshot publication.
- Ordinary reopening: `POST /tasks/:id/reopen` accepts optional `{status}` (`inbox`, `next`, `waiting`, `someday`; default `next`) and `If-Match`. It reopens live done/archived tasks, reactivates an archived parent and its eligible archive-owned sections atomically, and keeps finished siblings finished. A retry at the requested active status keeps rows/version unchanged; a different active status conflicts. Terminal tasks with any non-null recurrence metadata return `recurrence_requires_app` without changes. Trash restoration stays separate. Native and Local API standalone `mindwtr_reopen_task` accept optional `expectedVersion`; older servers refuse the new route without fallback.
- Area creation: `POST /areas` accepts `{name,props?:{color?,icon?}}`, with a trimmed name up to 200 UTF-16 units. A live name match returns unchanged with response-only `existing: true`; a deleted match restores its same ID and matching legacy cascade children, keeping independently deleted and detached rows as they are. Fresh creation orders after all retained areas. Native and Local API standalone `mindwtr_add_area` use the same operation. Authenticated health capabilities `ordinaryTaskReopen` and `areaCreate` identify these endpoints.
- Owning files: `apps/desktop/src-tauri/src/local_api.rs`, `apps/desktop/src-tauri/src/storage.rs`, `apps/desktop/src-tauri/src/mcp_tools.rs`, `apps/desktop/src-tauri/src/mcp_server.rs`; standalone adapter `apps/mcp-server/src/local-api-service.ts`.
- Checks: `apps/desktop/src-tauri/src/local_api.rs` (reliability tests), `apps/desktop/src-tauri/src/storage.rs`, `apps/desktop/src-tauri/src/mcp_server.rs`, `apps/mcp-server/src/local-api-service.test.ts`, and `packages/core/src/local-api-lifecycle-parity.test.ts` (shared full-row golden fixtures); run bun run docs:check-feature-map. Diagnostics markers v1.3.8/local-api-reliability and v1.3.9/local-api-conditional-action prove conditional writes, unchanged PATCH, durable replay, or conditional lifecycle persistence. Markers v1.3.9/local-api-task-reopen and v1.3.9/local-api-area-create prove successful lifecycle/area outcomes.

## Settings › About

- Reach: Settings › About. Version, Install Channel, Check for Updates, Send feedback, Documentation, Support development, License. A badge on About marks an available update.
- Code: `apps/desktop/src/components/views/settings/SettingsAboutPage.tsx`, `apps/desktop/src/components/views/settings/SettingsUpdateModal.tsx`, `apps/desktop/src/components/views/settings/SettingsFeedbackModal.tsx`, `apps/desktop/src/lib/update-service.ts`
- Checks: `e2e/docs-links.spec.ts`, `apps/desktop/src/components/views/settings/SettingsUpdateModal.test.tsx`, `apps/desktop/src/components/views/settings/SettingsFeedbackModal.test.tsx`, `apps/desktop/src/components/views/settings/useSettingsAboutPage.test.tsx`
- Notes: Send feedback appears only when the build sets `VITE_FEEDBACK_ENDPOINT_URL`.

## Web offline mode

- Reach: The web build installs a service worker, so it keeps working offline.
- Code: `apps/desktop/src/lib/web-service-worker.ts`, `apps/desktop/src/main.tsx`
- Checks: `e2e/service-worker-online.spec.ts`
- Notes: A worker update never reloads the page or deletes local data.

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

## Standalone MCP container

- Reach: Run the standalone `ghcr.io/dongdongbh/mindwtr-mcp` image from an MCP client or ToolHive; configure a Cloud URL and token. This does not require the desktop app.
- Code: `docker/mcp/Dockerfile`, `docker/mcp/toolhive.yaml`, `.github/workflows/docker-image-mcp.yml`, `apps/mcp-server/src/index.ts`
- Checks: `scripts/ci/smoke-mcp-container.mjs`
- Notes: Stdio and read-only operations are the defaults. The non-root image supports API backends, not direct SQLite; image versions follow the helper package.

## Date-only task reminders (#1570)

- Reach: Settings › Notifications › Date-only start reminders / Date-only due reminders. Each offers Off or a local reminder time; both default to Off. Task editor › start/due reminders shows the effective default and retains Skip, advance and configured repeat controls.
- Behavior: Only notification timing changes. Task dates, all-day calendar placement, availability and overdue calculations stay unchanged. Explicit task times take precedence; Review reminders are unchanged. Changing or disabling a default replaces pending reminders without replaying past alerts.
- Code: `packages/core/src/schedule-utils.ts`, `packages/core/src/notifications-settings-model.ts`, `packages/core/src/task-editor-schedule.ts`
- Checks: `packages/core/src/task-editor-schedule.test.ts`; validate independent defaults, explicit-time precedence, Skip, advance reminders and pending notification replacement.
