# Design note: iOS `CoreHost` yields the core during sync IO

**Goal:** Let native iOS sync run in the background without blocking screen reads or user edits.

**Status:** Design note only. Not implemented yet. This follows the `#1682` read lane and write-stop fix.

**Planned diagnostic slug:** `v1.4.1/ios-sync-yields-core` (add the matching ledger entry to `docs/release-notes/diagnostics-ledger.md` in the implementation commit).

---

## 1. The problem today

Native iOS runs shared TypeScript core code inside JavaScriptCore (`JSContext`), which is Apple's built-in JavaScript engine. `CoreHost` (`apps/ios-native/Sources/MindwtrNativeCore/CoreHost.swift`) owns one **serial queue** (`queue`, line 976) named `tech.dongdongbh.mindwtr.native-core`. A serial queue runs one piece of work at a time in order.

Today, `CoreHost.foregroundSync` (line 2027) calls `perform` (line 3722), which enters `Engine.foregroundSync` (line 30764) and `Engine.invoke` (line 33673) on `queue`. Inside `Engine.invoke`, a `while true` loop (lines 33746–33828) polls for a reply and calls `Thread.sleep` until the sync finishes. While that loop sleeps and waits on the network, `queue` stays blocked for the whole sync.

The `#1682` fix added two workarounds on top of that blocking loop:

- **Read lane (`NativeReadLane.swift`):** Runs an allowlist of pure screen reads inside `Engine.invoke`'s sleep loop while sync waits on the network.
- **Write-stop (`abortForLocalWrite`):** Stops an automatic sync when the user makes a local edit, only before merge or remote write, and at most 3 times in a row.

These workarounds fix the worst freezes, but they leave gaps:

- Any screen read outside `LANE_MENU_READ_NAMES` still waits for the whole sync.
- Any local edit during a manual sync (`syncPull`, `syncNow`), during merge/remote write, or on the 4th automatic sync still waits for the sync to finish.
- The codebase carries a second read dispatch path (`laneRead`) and write-stop bookkeeping that Android does not need.

---

## 2. How Android already solves this (`callLong`)

Android (`apps/android-native/android/app/src/main/java/tech/dongdongbh/mindwtr/pilot/core/CoreHost.kt`) runs QuickJS on a single engine thread (`executor`). It never blocks that thread while a sync waits on the network.

1. Sync entry points (`backgroundSync` line 950, `pullSync` line 954, `syncCommand` line 957) call `callLong` (lines 1243–1268).
2. `callLong` hops onto `executor`, starts the JavaScript call, saves the returned ticket ID and a `CompletableFuture` in `watched[id]`, calls `idlePump()`, and **returns from the engine thread**.
3. The caller waits on `done.get(SYNC_WAIT_MS)` off the engine thread.
4. `idlePump()` (lines 1280–1305) runs `__pumpOne` from `apps/android-native/bundle/host-polyfills.js` in short turns (`PUMP_TURN_MS`), checks `settleWatched()` and `pollCalls()`, and calls `schedulePump()` (lines 1308–1318).
5. `schedulePump()` asks JavaScript for `__nextTimerDelay()` and schedules one delayed task on `executor` instead of sleeping.
6. Ordinary reads and writes (`callAsync`, line 1036) run on `executor` between pump turns. `WriteQueue` (line 1079) keeps journaled writes in strict one-at-a-time order.

---

## 3. Proposed iOS design: release `queue` between sync IO awaits

Mirror Android's `callLong` pattern inside `apps/ios-native/Sources/MindwtrNativeCore/CoreHost.swift`.

### 3.1 Split `invoke` into blocking short calls and yielding sync turns

Keep the existing short synchronous path for fast calls (ordinary reads and journaled writes). Add a yielding path for `Engine.foregroundSync` commands that wait on network or file IO (`syncStored`, `syncResume`, `syncLeave`, `syncChange`, `syncPush`, `syncPull`, `syncNow`).

A **yielding sync turn** holds its state in a struct or class on `Engine`, called `ActiveSyncTurn`:

- `ticket`: the numeric string ID returned by `MindwtrHost.iosForegroundSync` or `MindwtrHost.iosDirectorySyncSettings`.
- `command`: the sync command name.
- `generation`: the engine's `attachmentGeneration` at start.
- `continuation`: the Swift `CheckedContinuation<String, Error>` awaiting the sync result. A **continuation** is the callback Swift uses to resume an `async` function once a result or error is ready.
- `cancellation`: the turn's `NativeAttachmentCancellation` token.
- `ownedJobs`: references to the sync turn's `cloudKitJobs`, `dropboxTurn`, and `fileSyncTurn` (if File Sync is active).
- `stats`: counters for diagnostics (`reads`, `writes`, `maxWaitMs`).

### 3.2 Lifecycle of a yielding sync turn

1. **Start on `queue`:** `CoreHost.foregroundSync` registers its `NativeAttachmentCancellation` token and enters `queue.async`. `Engine` runs the existing admission checks (`denyCleanupOwner`, `foregroundSyncBusyReason`, `activeSyncTurn == nil`), sets up `cloudKitJobs` / `dropboxTurn`, calls `host.invokeMethod(...)` to start the JavaScript promise, and gets `ticket`.
2. **Store and run first slice:** `Engine` stores `activeSyncTurn` and runs one bounded pump slice (for example, up to 8–12 ms of `__pumpOne()`).
3. **Check for early finish:** `Engine` calls `host.invokeMethod("poll", withArguments: [ticket])`. If the reply is already ready, `Engine` cleans up `activeSyncTurn` and resumes `continuation` immediately.
4. **Release `queue`:** If the reply is still `null`, `Engine` schedules the next wakeup (Section 5) and **returns from the `queue.async` closure**. `queue` is now free for any other `CoreHost.call(...)`.
5. **Interleaved calls run on `queue`:** Screen reads and user writes arrive on `queue` through normal `perform`. Each call runs to completion, updates `activeSyncTurn.stats`, and triggers `scheduleSyncPump(immediate: true)` on exit if IO or timers are ready.
6. **Settle on `queue`:** When a pump turn sees a non-null reply from `poll(ticket)`, `Engine` runs post-sync checks (`denyCleanupOwner`, `emitCleanupAcknowledgement`), drains and clears `activeSyncTurn`'s owned jobs, logs `v1.4.1/ios-sync-yields-core`, and resumes `continuation` once.

### 3.3 Enable JS slice yielding on iOS

In `apps/android-native/bundle/host-sync.ts` (line 470), `sliceYield` is currently wired only when `platform === 'android'`. A **slice yield** breaks long CPU loops (such as merging 5,000 tasks or building stable sync JSON) into small chunks separated by `setTimeout(resolve, 0)`.

Turn on `sliceYield` for iOS once `CoreHost` yields `queue`. Because `__pumpOne` runs one timer or IO completion per step and yields `queue` after the short turn budget, even a heavy 5,000-task merge will pause between chunks so a user tap runs in milliseconds.

---

## 4. JSC single-thread and no re-entrancy rules

JavaScriptCore (`JSContext`) and `SQLiteBridge` are not thread-safe. All code that touches them must follow four hard rules.

1. **One queue owns `JSContext`:** Every read, write, sync start, pump slice, and cancellation hook that touches `JSContext` or `SQLiteBridge` runs on `queue` (`dispatchPrecondition(condition: .onQueue(queue))`). Background IO threads (`URLSession`, CloudKit, Dropbox, File Sync) never touch `JSContext`. They only enqueue raw results and post a wake item onto `queue`.
2. **No re-entrancy:** **Re-entrancy** means starting a second JavaScript call before the first JavaScript call returns to Swift. `Engine` must only release `queue` when the JavaScript call stack is empty (after `invokeMethod` or `__pumpOne` returns). Native callbacks invoked *by* JavaScript (`sqlRun`, `sqlAll`, `ioNext`, `cleanup`) must never pump timers or run another host method.
3. **Split `invoking` into two states:** Today, `Engine.invoking` (line 33684) means both "Swift is inside a JS call right now" and "a foreground operation is live." Replace that overload with:
   - `jsRunning: Bool`: `true` only while a synchronous JS call or `__pumpOne` loop is on the Swift call stack. Asserts no re-entrancy.
   - `activeSyncTurn: ActiveSyncTurn?`: non-nil while a yielding sync ticket is open. Blocks a second concurrent sync (`foregroundSyncBusyReason`) and blocks exclusive turns (`encryptionUnlockTurn`, `projectDownloadTurn`, `taskDownloadTurn`, `projectAvailabilityTurn`, backup restore, workspace switch, `closeRuntime`).
4. **No open SQLite transactions across yields:** Before releasing `queue` at the end of a pump slice, assert `database.autocommit == true`. A sync step must never hold an open SQLite transaction across an `await`. Ordinary reads and writes run on `queue` between sync slices, one write at a time, using the existing write journal. If a local write lands while sync awaits IO, shared core's `ensureLocalSnapshotFresh()` (`packages/core/src/sync-run.ts`) sees that `lastDataChangeAt` moved and cleanly requeues the sync.

### Exclusive turns that must NOT yield to arbitrary writes

Some operations in `CoreHost.swift` require exclusive ownership of device storage, encryption keys, or files and must stay exclusive (they either wait for `activeSyncTurn` to finish or refuse while `activeSyncTurn != nil`):

- `runSyncEncryptionAction` (`encryptionUnlockTurn`)
- `projectAttachmentDownload` (`projectDownloadTurn`, `projectAvailabilityTurn`)
- Task attachment downloads (`taskDownloadTurn`)
- Backup import / restore and workspace transitions
- Owned attachment cleanup (`cleanupOwed` / `foregroundCleanupActive`)
- Directory File Sync folder selection (`pickSyncFolder`)

Ordinary screen reads and ordinary journaled writes (capturing a task, completing a task, editing a task, changing area filter, changing Focus sort) **are** safe while `activeSyncTurn != nil`, just as they already are on Android.

---

## 5. Timers and async continuations

### 5.1 Replace `Thread.sleep` polling with two event-driven wakeups

Today, `Engine.invoke` sleeps 1–10 ms in a tight loop (`Thread.sleep(forTimeInterval: ...)`, line 33827). With yielding, remove the sleep loop for sync turns and reuse the `DispatchWorkItem` scheduling pattern already in `Engine.scheduleAttachmentIdle` (line 33877):

1. **Timer wakeup:** After each pump slice, call `__nextTimerDelay()` in `host-polyfills.js` (line 165). If it returns `delay >= 0`, schedule one coalesced `DispatchWorkItem` on `queue.asyncAfter(deadline: .now() + min(delay, 60_000) / 1_000)`. If a sooner delay is needed, cancel and reschedule the single item (matching Android `schedulePump`).
2. **IO completion wakeup:** Add an `onCompletion` callback to the iOS IO bridges (`httpJobs`, `cloudKitJobs`, `dropboxTurn`, `attachmentJobs`, `cryptoJobs`, `fileSyncTurn`). Whenever a background job pushes an answer for `ioNext()`, it calls `wakePump()`, which posts one coalesced `queue.async` turn (guarded by a lightweight atomic or locked `pumpQueued` flag so 20 completions do not flood `queue` with 20 duplicate items).

### 5.2 Bounded pump slices

Each pump turn on `queue` runs `__pumpOne()` in a loop until either:

- `__pumpOne()` returns `0` (no ready IO and no due timer), or
- the sync ticket settles (`poll(ticket)` is non-null), or
- the turn budget (8–12 ms) expires.

If the budget expires while more work is ready, post the next pump slice with `queue.async` so any waiting user read or write already in `queue` runs first.

### 5.3 Single-settlement continuation safety

Swift traps (crashes) if a `CheckedContinuation` is resumed twice or leaked without resuming. Wrap the sync turn's continuation in a small `queue`-confined settlement helper `finishSyncTurn(_ result: Result<String, Error>)`:

- Runs only on `queue`.
- Clears `activeSyncTurn` and cancels the pending `syncPumpWorkItem` before resuming.
- Takes `continuation` into a local variable and sets `turn.continuation = nil`, then calls `continuation.resume(with: result)` once.
- Every exit path (normal reply, cancellation, unhandled JS exception, `cleanupOwed` failure, and `closeRuntime()`) routes through `finishSyncTurn`.

---

## 6. Cancellation semantics

Cancellation must stay clean and must not break other calls sharing `JSContext`.

### 6.1 Do not call global `__cancelHostCalls` for a single sync cancel

Today, `Engine.invoke` (line 33764) calls `MindwtrHost.cancel(id)` (`apps/android-native/bundle/host-entry.ts` line 8191), which calls `__cancelHostCalls` (`host-polyfills.js` line 125). That sets a single global `refusing` string for the whole JS runtime and cancels every entry in `ioPending`.

When other calls can interleave with sync, global `__cancelHostCalls` is unsafe: cancelling sync would also abort an unrelated HTTP or secret call from another screen.

Instead, when `activeSyncTurn.cancellation` fires:

1. `token.setCancellationHandler` immediately posts `cancelActiveSyncTurn(turn.id)` onto `queue`.
2. On `queue`, `Engine` calls a per-ticket abort (`MindwtrHost.abort(ticket)` plus `abortSyncForTurn` -> `service.abortMobileSync('lifecycle')` so the sync's `AbortController` fires cleanly) instead of global `__cancelHostCalls`.
3. `Engine` cancels only the native jobs owned by that sync turn (`turn.cloudKitJobs`, `turn.dropboxTurn`, `turn.fileSyncTurn`, and HTTP/attachment requests tagged with the sync turn's `NativeAttachmentCancellation` token).
4. `Engine` keeps pumping the sync turn on `queue` (still yielding between slices!) until `poll(ticket)` returns a terminal reply.
5. Only after `poll(ticket)` settles does `finishSyncTurn` run `NativeSyncTurnCancellation.isClean(error, command: command, cleanupOwed: cleanupOwed, settled: cancelSettled)`.

### 6.2 Preserve clean cancellation and quarantine rules

- **Clean cancel:** When `settled == true` and `!cleanupOwed` for commands in `NativeSyncTurnCancellation.commands` (`syncStored`, `syncResume`, `syncLeave`, `syncChange`, `syncPush`, `syncPull`), `foregroundSync` throws `CancellationError()`. `CoreModel` logs a clean cancel and does **not** trigger `requireSettingsSyncRestart`.
- **Cleanup quarantine:** If `cleanupOwed` became `true` before or during cancellation, `finishSyncTurn` throws `Self.cleanupFailure` and refuses all later syncs until restart, matching today's fatal attachment cleanup fence.
- **File Sync close failure:** If `fileSyncTurn.jobs.closeAndDrain()` fails during cancellation, mark `fileSyncCloseFailed = true`, tear down the runtime, and throw `Self.foregroundSyncFailure`, matching lines 33755–33762 today.
- **Shutdown (`closeRuntime` / `deinit`):** Cancel `activeSyncTurn`, drain all job pools, finish the continuation with `CancellationError()`, and only then destroy `JSContext` and close `SQLiteBridge`.

---

## 7. App Lock interactions

Check every App Lock rule in `apps/ios-native/App/CoreModel.swift`:

1. **While locked (`appLock.concealed || appLockActive || appLockRecoveryPending`):** `automaticSyncGate` (line 11766) and `admitForegroundSync` (line 12207) still refuse to start any foreground sync. Sync never runs behind the lock screen.
2. **Cold unlock (`unlockSurfaceReadOwed`, lines 12208 and 12506):** Keep `unlockSurfaceReadOwed` (`v1.4.1/ios-unlock-read-before-sync`). Even though a yielding sync no longer blocks reads on network IO, letting the first unlocked Inbox read run before startup sync avoids CPU contention during the first frame after Face ID.
3. **Locking while a sync is yielding:** When the user leaves the app, `CoreModel` either grants a bounded background hold (`holdForegroundSyncInBackground`, line 11707) or cancels `foregroundSyncTask` / `syncChangeTask`. With yielding, cancellation runs immediately on `queue` through Section 6 instead of waiting behind a blocked sleep loop. Any UI read that finishes after `appLock.concealed` becomes `true` is already discarded by `CoreModel`'s `guard !appLock.concealed` check (line 12496).
4. **App Lock settings change:** Turning App Lock on or off uses `CoreHost`'s dedicated App Lock flow. Because `queue` yields, tapping the App Lock toggle during an automatic sync no longer stalls behind network IO.

---

## 8. 3s held tap and UI responsiveness

`NativeHeldTap` (`apps/ios-native/Sources/MindwtrNativeCore/NativeHeldTap.swift`) holds a user tap for up to 3 seconds (`NativeHeldTap.lifetime`) when `CoreModel.busy` is `true`, then replays it when work finishes or drops it if 3 seconds pass or the screen changes (`CoreModel.swift` lines 2286–2323).

With `#1682` today, `NativeTapPolicy.decide` lets navigation taps open while a read is waiting, and `abortForLocalWrite` tries to clear `queue` fast enough that a write tap does not hit the 3-second drop.

Once `CoreHost` yields `queue`:

1. **Automatic syncs never stall reads or writes:** `syncChangeTask` does not set `CoreModel.busy = true`. Because `queue` is free whenever sync awaits IO (and between 8–12 ms CPU slices), screen reads and task edits run right away without entering `heldWhileBusy`.
2. **Manual sync (`syncPull`, `syncNow`) stays responsive for reads:** If `CoreModel` keeps `busy = true` during manual pull-to-sync, navigation taps still open immediately via `NativeTapPolicy.decide(.navigateNow)` and their reads now return from `queue` right away instead of sitting on a "Waiting for sync…" row.
3. **Keep `NativeHeldTap` for real short UI locks:** Do not delete `NativeHeldTap`. It still handles quick taps that land during genuine short `busy` actions (such as saving a task edit, deleting a project, or running Apple Reminders import).
4. **Drop the Settings update-badge workaround:** `CoreModel.swift` (lines 226–227, 14179–14191) skips `readAboutUpdateState` while `syncRunning` because that read was outside the read lane. Once `queue` yields, `readAboutUpdateState` runs normally during sync and `aboutUpdateAvailableSeen` / `settingsUpdateStateOwed` can be removed.

---

## 9. What becomes redundant in the read lane and write-stop machinery

After `ios-sync-yields-core` is implemented and passes all unit tests and the `#1682` cold-start, resume, and App Lock UI stall tests, remove the superseded `#1682` workaround layer in a clean follow-up commit (or the same rollout once verified).

### Remove (redundant once `queue` yields)

| Component | Location | Why it is no longer needed |
| --- | --- | --- |
| Read lane queue & ordering | `apps/ios-native/Sources/MindwtrNativeCore/NativeReadLane.swift`, `NativeReadLaneTests.swift` | All reads run directly on `queue` between sync slices. |
| Lane dispatch in `CoreHost` | `CoreHost.swift`: `laneCall`, `serveLaneReads`, `laneReadValue`, `settleReadLane`, `holdsReadOrder`, `readLane.takeStop()` | Ordinary `perform` calls already interleave with `activeSyncTurn`. |
| JS pure-read allowlist | `apps/android-native/bundle/host-entry.ts`: `LANE_MENU_READ_NAMES`, `laneMenuRead`, `laneRead` (including `captureView`, `captureEdit`, `captureAutocomplete`), `nativeReadLaneSettled`; `host-ios-lane-read.test.ts` | Every read (not just an allowlist) runs through the normal host method. |
| Write-stop sync abort | `host-entry.ts`: `abortSyncForLocalWrite`; `host-sync.ts`: `abortForLocalWrite`, `iosSyncOwedToLocalWrite`, `iosConsecutiveLocalWriteStops`, `IOS_MAX_CONSECUTIVE_LOCAL_WRITE_STOPS`, `stoppedForLocalWrite`; `packages/core/src/mobile-sync-service.ts`: `'local-write'` abort reason and `LOCAL_WRITE_ABORT_ALLOWED_STEPS` | Local writes save directly on `queue` without cancelling sync; shared core's `ensureLocalSnapshotFresh()` detects the edit and schedules the follow-up upload automatically. |
| Settings badge & resume preference skips | `apps/ios-native/App/CoreModel.swift`: `aboutUpdateAvailableSeen`, `settingsUpdateStateOwed`, `preferencesReadOwed` | `readAboutUpdateState` and `readPreferences` no longer block behind sync. |
| Retired diagnostics | `v1.4.1/ios-read-during-sync`, `v1.4.1/ios-write-stops-sync` | Replaced by `v1.4.1/ios-sync-yields-core`. |

### Keep (still needed)

| Component | Location | Why it stays |
| --- | --- | --- |
| Shared stale-snapshot guard | `packages/core/src/sync-run.ts`: `ensureLocalSnapshotFresh()` | Protects merges when a local edit lands while sync awaits IO (same safety guarantee Android relies on). |
| Held tap & navigation policy | `NativeHeldTap.swift`, `CoreModel.swift` (`heldWhileBusy`, `replayHeldTap`, `NativeTapPolicy`) | Still handles taps during short UI `busy` operations. |
| Unlock read before sync | `CoreModel.swift`: `unlockSurfaceReadOwed` (`v1.4.1/ios-unlock-read-before-sync`) | Keeps the first unlocked Inbox frame ahead of startup sync CPU work. |
| Reminders import after sync | `CoreModel.swift`: `admitAppleRemindersAutoImport` (`v1.4.1/ios-reminders-import-after-sync`) | Keeps Apple Reminders auto-import from running in the middle of a sync merge. |
| `#1682` UI & WebDAV tests | `FoundationUITests.swift` (3 stall UI tests), `NativeForegroundWebDAVTests.swift` | Keep all 4 tests as permanent proof; update marker assertions from the retired slugs to `v1.4.1/ios-sync-yields-core`, and add a test proving an edit during `write-remote` still saves in under 1 s without aborting the `PUT`. |

---

## 10. Diagnostic marker: `v1.4.1/ios-sync-yields-core`

When implementing this design, add one forced diagnostic log line per settled foreground sync turn and register it in `docs/release-notes/diagnostics-ledger.md` in the same commit.

- **Slug:** `v1.4.1/ios-sync-yields-core`
- **Emission point:** `Engine.finishSyncTurn` in `apps/ios-native/Sources/MindwtrNativeCore/CoreHost.swift`, forwarding through a closed `host-entry.ts` helper (`nativeSyncYieldSettled`) with `force: true` and `scope: "native-ios"`.
- **Message:** `Native iOS sync yielded core`
- **Fields:**
  - `releaseCheck`: `"v1.4.1/ios-sync-yields-core"`
  - `command`: the sync command (`syncStored`, `syncResume`, `syncLeave`, `syncChange`, `syncPush`, `syncPull`, `syncNow`)
  - `outcome`: `"yielded"` (at least one read or write ran while sync waited), `"uncontested"` (no other call arrived during sync), or `"cancelled"`
  - `reads`: string count of interleaved read calls served during the sync turn
  - `writes`: string count of interleaved write calls served during the sync turn
  - `maxWaitMs`: string integer milliseconds of the longest queue wait seen by an interleaved call
- **Sanitizer check:** None of the field names contain `key`, `pass`, or `user`. Add any new field names to `packages/core/src/release-diagnostics-fields.test.ts`.
- **Privacy:** Never log task text, project names, URLs, credentials, or IDs.
- **Tester confirmation:** Set up a slow or stalled sync server, open Mindwtr, switch tabs (including Settings › Data or Calendar, which were outside the old read lane), and capture or complete a task while sync is running. Screens must fill and the edit must save right away. The exported Diagnostics log must show `Native iOS sync yielded core` with `releaseCheck=v1.4.1/ios-sync-yields-core`, `outcome=yielded`, and non-zero `reads` and `writes`.

---

## 11. Implementation checklist (for the follow-up PR)

1. Add unit tests first for yielding `queue` during a stalled WebDAV sync:
   - Reads outside the old allowlist (`dataSettings`, `calendar`) return in under 200 ms.
   - Local writes during `read-remote` AND during `write-remote` save in under 500 ms without aborting the sync, and the follow-up sync uploads the edit.
   - Cancelling sync while another call is in flight does not fail the other call.
   - `closeRuntime()` while a sync turn is yielding settles the continuation once without crashing.
2. Implement `ActiveSyncTurn`, `jsRunning`, event-driven pump wakeups, per-ticket cancellation, and `sliceYield` on iOS.
3. Add `v1.4.1/ios-sync-yields-core` logging, `release-diagnostics-fields.test.ts` field registration, and the `diagnostics-ledger.md` entry.
4. Run full core tests, Swift unit tests, and the 3 `#1682` UI stall tests on M6 and M4.
5. Remove the redundant read-lane and write-stop code listed in Section 9 and re-verify all suites.
