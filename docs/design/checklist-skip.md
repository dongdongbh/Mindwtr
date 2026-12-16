# Design note: a "Skipped" state for checklist items

**Goal:** Let a user mark a checklist item as finished without saying it was done ([Discussion #1691](https://github.com/dongdongbh/Mindwtr/discussions/1691)).

**Status:** Proposal. No code yet. Line numbers refer to `origin/main` at `98c5cb877`.

**The request (pshute):** "If I mark it done I'll think it was completed; if I delete it I won't realise not everything got done." Tasks already have Cancel (`cancelledAt`, ADR 0027). Checklist items have only `isCompleted` (`packages/core/src/types.ts:216-220`).

---

## 1. Recommendation

- **Add a third item state, Skipped.** Store it as `isCompleted: true` plus a new optional `skipped: true`. Never write `skipped: false`. Leave the key out instead, so existing items keep the same sync signature.
- **Skipped counts as finished.** Progress counts it, list-mode auto-done counts it, and "Hide done (N)" (#1690) hides it and counts it. Hide-done already filters on `isCompleted` (for example `NativeChecklistHideDone.swift:11`), so this needs no extra code.
- **Look:** a dash in the box, dimmed text, and no strikethrough. Screen readers say "Skipped".
- **No new always-visible control.** Skip lives in menus that already exist (section 5).
- **Ship in one normal release (not a patch).** A device that never updates drops the field either way. Splitting core and UI across two releases only helps devices that update a few days apart, and their loss is mild (skipped shows as done).
- **Old versions show a skipped item as done.** They never show it as open. That is the safe fallback, and it is permanent on those devices (section 2).

## 2. Mixed versions: who keeps the field

Rule found in the code: **anything that stores tasks through the core SQLite adapter drops the field.** `toChecklist` rebuilds each item from `id`, `title` and `isCompleted` only (`task-sync-schema.ts:112-123`). It runs on every SQLite write (`:147`) and every SQLite read (`:214`). The same code ships in `v1.4.0` (checked with `git show v1.4.0:…`). The core adapter is used by native iOS and Android (`apps/android-native/bundle/host-entry.ts`, `apps/ios-native/bundle/host-calendar.ts`), React Native mobile (`apps/mobile/lib/storage-adapter.ts`) and the MCP server (`apps/mcp-server/src/db.ts`).

| Older client | What happens to a skipped item |
|---|---|
| Desktop 1.4.0 | **Keeps it.** Rust storage stores item objects as they are (`storage.rs:1926-1943`). Shows it as done. Toggles spread the item (`TaskItem.tsx:474`, `ChecklistField.tsx:394`), so unchecking leaves `isCompleted: false, skipped: true`. |
| Native iOS / Android 1.4.0 | **Drops it** on SQLite save and load. The editor also sees only 3 keys (`native-host-contract-task-view.ts:116`) and rejects a 4th on write (`:108-114`). Any edit to the task saves a newer revision without the skip. |
| React Native 1.3.x | **Drops it** (core SQLite adapter). |
| MCP server (`apps/mcp-server`) | **Drops it** (core SQLite adapter). Its zod item schema also strips unknown keys (`input-validation.ts:259-263`). |
| Desktop MCP and local API 1.4.0 | Stored items are untouched. Both reject a 4th item key in request input only (`mcp_tools.rs:360` in `operation`, `local_api.rs:6684` via `sanitize_task_patch_map`). A tool that reads a checklist and sends it back gets an error, not data loss. |
| Cloud server (`apps/cloud`) | **Keeps it.** It only checks that `title` is a string (`server-validation.ts:223-228`). |

**An idle old phone also erases the skip.** A dropping client reads its local data for sync from SQLite (native: `getData`, `apps/android-native/bundle/host-sync.ts:374`). After its first sync caches are gone (at the latest the next app start), it holds the task with the same `rev`, `revBy` and `updatedAt`, but without `skipped`. The merge then breaks the tie with `chooseDeterministicWinner` (`sync.ts:717-720`, `sync-signatures.ts:339-348`). That function compares sorted-key JSON, and **the copy without the extra key always sorts higher**, so it wins on both devices. I confirmed this with a scratch run of `mergeAppDataWithStats` over three sync rounds (new device vs. a peer that strips between rounds):

- **No repair:** the skip is gone everywhere after the old peer's second sync. The item stays done. After that, 0 conflicts. It converges.
- **With a repair** like `preserveTaskCancellationFromStrippedPeer` (`sync.ts:331-345`): it never converges. Each device rewrites the other's copy on every sync, with 1 conflict per round and the same `rev`. That is a sync loop risk (guardrail P5). The run assumes the old peer strips and uploads again. The shipped `cancelledAt` and `boardOrder` repairs have the same exposure to a stripping peer; ADR 0027 accepts it by requiring all writers to upgrade.

**Verdict:** mixed versions are safe (nothing shows as open, nothing loops), but **not lossless**. Any SQLite-backed peer from before the Skip release turns skipped items into done items. **Do not add a stripped-peer repair.** State this in the release note, as ADR 0027 did for `cancelledAt`.

## 3. Sync merge

- **Checklists merge as one field of the task.** The whole task wins by revision, then by edit time, then by `revBy`, then by signature (`sync.ts:711-721`). There is no per-item merge.
- **The signature already includes the field.** Items are compared as they are (`sync-signatures.ts:109`). Two new clients agree with no merge change.
- **No schema change.** `checklist` is one TEXT column in SQLite and one `json-string` field in CloudKit (`task-sync-schema.fixture.json:20`). No CloudKit deploy is needed.

## 4. Contracts and code that must change

**One core predicate:** `isChecklistItemSkipped(item) = item.isCompleted === true && item.skipped === true`. Every surface reads skip through it. A stale `skipped: true` on an open item (left by old desktop or an old spread) means "open". The guardrails forbid fixing data on load, so **every writer that sets `isCompleted` must also drop `skipped`**:

- Toggle and `uncheckAll` in `applyTaskChecklistEdit` (`task-checklist-model.ts:41`).
- Row toggles: `applyRowChecklistEdit` (`task-row-checklist.ts:10`).
- Reset checklist: `buildResetTaskChecklistUpdates` (`store-tasks.ts:780`).
- **Recurrence:** `copyRecurringChecklist` (`recurrence.ts:1142-1149`) spreads the item. It must drop `skipped` when it resets `isCompleted` (preserve off). With `preserveChecklistOnRepeat` on, keep it. The Rust copy in `local_api.rs:5084-5086` needs the same rule.
- Desktop toggles: `TaskItem.tsx:474`, `ChecklistField.tsx:394`. Watch check-offs go through core pending captures (`pending-captures.ts:173`).

**Keep the field through:**

- `ChecklistItem` type (`types.ts:216`): add `skipped?: true`.
- SQLite codec `toChecklist` (`task-sync-schema.ts:112`): pass `skipped: true` through as stored. Do not drop it when `isCompleted` is false; the predicate already ignores that case, and dropping it would make SQLite copies differ from desktop copies at the same revision.
- Native task-view contract `readChecklist` / `toChecklist` (`native-host-contract-task-view.ts:108-116`): accept and return optional `skipped`.
- Equality checks that would treat a skip-only change as "no change": Android `sameChecklist` (`TaskEditor.kt:268`), desktop `ChecklistField.tsx:76-83`.
- Exact-key validators: iOS AI breakdown (`NativeTaskAI.swift:92`, fed from the core checklist read), desktop MCP schema and keys (`mcp_tools.rs:169`, `:360`), local API (`local_api.rs:6684`), MCP server zod (`input-validation.ts:259`).
- iOS reset check builds the expected list by spreading items and setting `isCompleted = false` (`CoreModel.swift:41446-41452`). It must drop `skipped` too, or every reset of a list with a skip fails its check.
- **Ordering rule:** a core read that starts returning `skipped` breaks any Swift or Kotlin check that expects exactly 3 keys. So each core read-shape change lands in the same commit as its iOS and Android validator change. The iOS Swift suite does not run in CI, so run it on the Mac for that commit.
- Duplicate already spreads items (`store-tasks.ts:1038`). Keep that.

**New commands:**

- Editor: a new `TaskChecklistEdit` kind `{ kind: 'skip'; index; skipped: boolean }`, read by `readEdit` in the task-view contract.
- Rows: a new action `setSkipped` next to `setCompleted` (`native-host-contract-task-checklist.ts:277`, exact keys at `:1769`). iOS checks the request's exact key set in `CoreHost.swift:24591`. Add a matching case there.
- Field model (`task-checklist-model.ts:140`): add `skipped` per item, set `struck: false` for skipped items, and add "Skip" / "Unskip" / "Skipped" labels. New i18n keys go into all locales.

**Leave as is:**

- **Exports write `[x]`.** That covers CSV (`mindwtr-csv-export.ts:25-27`), share text (`task-share.ts:57`) and desktop copy (`task-clipboard.ts:45`). A `[-]` marker fails the import pattern (`mindwtr-csv-import.ts:300`, `markdown.ts:484`). The item would come back open, with "[-]" in its title.
- **Search:** full-text search indexes item titles only (`sqlite-adapter.ts:1127`, `storage.rs:266`).

## 5. UI per platform

- **iOS and Android editors:** each item already has an actions menu. It opens from the drag handle and holds Move up / down / top / bottom and Add below (`TaskViewSheet.swift:1139-1152`, `TaskView.kt:526-541`). Add "Skip" there, as the first entry. On a skipped item, show "Unskip" instead.
- **Desktop:** neither the editor list (`ChecklistField.tsx`) nor the row checklist (`TaskItemDisplay.tsx:1263`) has an item menu today. The task row already owns right-click (`TaskItem.tsx:1817`), and the task checkbox uses right-click for backdated completion (`TaskItemDisplay.tsx:738`). Open Skip / Unskip the same way, from right-click on the item's checkbox, and stop the event so the row menu does not also open. The Menu key and Shift+F10 open it from the keyboard. Playwright covers that the row menu stays closed.
- **Phone task rows:** show the skipped look only. No long-press menu, unless users ask for one. The inline item is a plain Button inside a row that already has swipe and drag gestures (`InboxScreen.swift:3370-3386`). Row gestures have broken scrolling before (iOS 18+). 
- **Tapping the box of a skipped item makes it open.** This matches tapping a done item. "Unskip" in the menu also makes it open.
- **Accessibility:** iOS `accessibilityValue` "Skipped" (today it says Done or Active, `InboxScreen.swift:3384`). Android `stateDescription` "Skipped". On desktop, keep the existing button and put "Skipped" in its accessible name. Do not use `aria-checked="mixed"`, which means "partly checked".
- **React Native:** no UI work. Version 1.4.0 and later ships only as the native apps.
- Watch, Siri and Shortcuts show a skipped item as done. No change is needed.

## 6. Alternatives rejected

- **A "(skipped)" title convention.** Old clients keep it, but the text leaks into search, exports and project conversion, and it is not translated.
- **A per-item note.** Items have no notes; adding them costs more and has the same mixed-version loss.
- **A `skippedAt` timestamp.** Items have no other timestamps and nothing would show it. A Boolean is enough.
- **A task-level list of skipped ids.** Task fields go through the same fixed SQLite column list, so the loss is the same, and one item's state splits into two places.
- **A merge repair for stripped peers.** It loops (section 2).

## 7. Effort and slices

Each slice adds its failing test first.

1. **Core reader and writer, with the native validators (about 2 days, no UI).** Type, predicate, SQLite codec, task-view contract, clearing writers, recurrence reset, the Rust recurrence copy, the validators, Android `sameChecklist`, iOS AI keys and reset check. Needs one Mac run of the Swift suite.
   Failing tests first: SQLite round-trip keeps `skipped`; loading data with a skip changes nothing; a merge against a peer without the field converges (zero conflicts on the second merge); a recurring copy with preserve off has no `skipped`; unchecking a skipped item clears it; the native contract accepts a skipped item. Also run `cd apps/mobile && bun run test`, because the React Native tests replay core fixtures.
2. **Core commands (about 1 day).** The `skip` edit kind, the `setSkipped` row action, field-model flags, i18n keys. Tests: contract tests for each command, with stale-revision refusal.
3. **Desktop UI (about 1 day).** Checkbox right-click menus, look, accessible name. Playwright: skip, reload, unskip; Hide done hides it; the row menu stays closed.
4. **Android UI (about 1 day).** Editor menu item, look in rows, editor and View tab, `stateDescription`. One Compose test, and an S23 check.
5. **iOS UI (about 1.5 days, Mac queue).** `TaskViewSheet` menu, `CoreHost` key case for `setSkipped`, look, `accessibilityValue`. One XCUITest. Slice 2 must land its `CoreHost` case in the same commit as the new row action.
6. **Docs (about 0.5 day).** Feature-map pages for desktop, Android and iOS. User docs in all six languages. Release note naming the old-version fallback.

**Total: about 7 days.** All slices ship in the same normal release.

**Diagnostic log:** none. A tester sees a skip on screen, so AGENTS.md needs no line.

## 8. Decisions (dd, 2026-12-15, after an independent review)

1. **All items skipped in a list-mode task:** the task becomes done (`getChecklistEditStatus`, `task-checklist-model.ts:101`). Old apps already do this, so any other rule would differ between devices.
2. **Checklist to project** (`checklist-project-conversion.ts:98`, `store-tasks.ts:885`, promote check `native-host-contract-task-promote.ts:173`): a skipped item becomes a cancelled task (`cancelledAt`), never a done one.
3. **Exports:** keep `[x]`. The paste parser accepts only a space, `x` or `X` in the box (`markdown.ts:484`).
4. **Phone row long-press for Skip:** never, unless users ask.
5. **Release timing:** one normal release, not a patch release, because slice 1 changes the sync codecs.
6. **Priority:** low. Build after the 1.4.x follow-ups in `plans/after-1.4.0.md`.
