# Performance and stability handoff

## Native Android sync reconcile merge in slices, December 22

[Evidence](sync-reconcile-merge-slices-2026-12-22.md): `1cc38e15e` runs the sync's local reconcile merge in slices (#853).
Host A/B on the real Android bundle at 5k tasks: the longest merge block fell from 600-665 ms to 12-17 ms, and a
command sent at merge start waited 40-127 ms instead of 644-964 ms. **Not measured on the S23.** `sync:readPersisted`
(about 150 ms) and the upload serialize stay unsliced; the report says why.

## Desktop loop stopped at practical closure, December 12

Two fixes landed at 10k tasks on the Linux lab host: the startup data read (`e833de7da`, warm readiness 1069 → 701.5 ms)
and the full save merge (`3898ecd01`, capture durable 1043 → 777 ms). Together, capture durable went from about 1816 to
777 ms. **The loop stops here** because every remaining lead either skips safety work or is below the noise of a batch.

**Leads that remain:**
- **Save re-reads, not pursued.** Each save still reads every row twice more (about 150 ms each) and rewrites `data.json`
  with fsync (about 140 ms). Each re-read checks what SQLite actually holds after the write. Removing one skips safety
  work, which the performance loop rules out.
- **Rest of `get_data`, about 200 ms.** About 85 ms is the floor for moving and parsing 3 MB; about 110 ms of native work
  is not yet split.
- **Calendar push subscriber, not pursued.** It diffs every task on each change even with push off, about 10 ms per
  capture, below batch-to-batch noise.
- **Windows regional-date wait, skipped, not rejected.** `loadWindowsRegionalDate` in `main.tsx` is a serial wait before
  the App import on Windows only. This Linux host cannot measure it; it needs a Windows machine.

**Review follow-ups, done in `f6c56257d`:**
- `query_tasks`, `search_fts` and `append_scoped_task_rows` now reuse one column map per query (`task_rows_mapper`).
- The `Desktop data read` line now names its `source`: `sqlite`, `data-json` or `data-json-backup`.
- The shared Task fixture now gives `completedAt`, `archivedAt`, `focusOrder` and `repeatReminderMinutes` values that no
  other field has, so the mapper test catches a swap of those columns. Two limits remain: `order` and `orderNum` come from
  one column and must stay equal, and four boolean fields can hold only two values, so two boolean pairs still match.

## Desktop full save at 10k, December 12

[Evidence](desktop-save-2026-12-12.md): Linux host, release Benchmark builds of `b6541ffa4`, 10k fixture, A/B/B/A.
The save merge ran the full winner rules for every unchanged item, and the final tie-break serialized both copies to JSON.
The merge step took 338 ms of a ~1,000 ms native save and now takes 62 ms. An item identical to its stored copy is now
kept as stored; changed items use the same rules. Capture durable **1043 → 777 ms**, save settled **1420 → 1142 ms** (n = 20 per build); startup unchanged; saved data
equal after masking launch stamps.
**Skipped, not rejected:** the Windows regional-date wait (`loadWindowsRegionalDate`), because this Linux host cannot
measure it.
**Next:** none; the desktop loop stopped here (see above).

## Desktop startup data read at 10k, December 11

[Evidence](desktop-getdata-2026-12-11.md): Linux host, release Benchmark builds of `77768cbe0`, 10k fixture, A/B/B/A.
Converting task rows looked up each field by name, and rusqlite checks every column name for each lookup: 1,225 checks per
row, about 455 of the 585 ms `get_data` call. The task read now finds column positions once per query. Warm readiness
**1069 → 701.5 ms**, `shell_ready` to `local_data_ready` **749.5 → 371 ms**, capture durable **1816 → 1062 ms** and save
settled **2572 → 1439 ms** (n = 20 per build). Returned tasks hash equal after masking launch stamps.
**Next:** the save path is the largest lead: each save still reads every task and rewrites `data.json`, and save settled
is still 1439 ms. About 200 ms of `get_data` remains (about 85 ms is the 3 MB transfer floor). The Windows regional-date
wait cannot be measured on Linux. The calendar push subscriber diffs every task on each change (about 10 ms per capture).

## Native iOS host start at scene connection, December 11 (rejected; iOS loop stopped)

[Evidence](native-ios-host-at-launch-2026-12-11.md): starting the core host at scene connection instead of from the root
`.task` gave no gain. In an A/B/B/A at 5k with 18 timed starts per arm, the median to Inbox content was 1055 ms for base and
1086 ms for the candidate. The patch is in `/home/dd/.cache/mindwtr-performance-tmp/ios-host-at-launch-20261211/`.
**Two iOS hypotheses in a row were rejected (the array boot read, then this one), so the iOS loop stops here.**

**Measurement lesson.** The xctrace App Launch recording caused the 2 to 3 times slowdown from the third start on, and it
adds about 1 s to every start. Plain `devicectl` starts, with WebDriverAgent keeping the screen on, stayed at 981 to
1072 ms. Time cold starts that way with the in-app timer, and use xctrace only to find which phase takes the time.

**Provisional 5k budget, not a gate:** median 1200 ms, p90 1800 ms, first open after install 2000 ms. The budget run
was charging and reached 34 °C. Repeat it on battery power below 30 °C before any gate uses these numbers.

**Next bounded lead, not run:** a JavaScriptCore bytecode cache for `core-host.js` (`JSScript` with a cache path). The
bundle parse costs about 140 ms of every cold start. First check that the API is public on iOS 17.

## Native iOS cold start breakdown, December 11

[Evidence](native-ios-cold-start-2026-12-11.md): App Launch and Time Profiler traces of a 5k cold start on the iPhone 12,
marker build of `869d889d6`. Evaluating the 11.7 MB bundle costs 225 to 290 ms in every start (median 281 ms; parse
140 and top-level run 80 in a normal start). It starts only after the first frame, because `model.start()` runs from a
SwiftUI `.task`. Boot activate plus the integrity check cost about 210 ms; the boot SQL reads are 64 ms of it.
**In two batches, from the third start on, every start was 2 to 3 times slower before the first frame** (first start
183 / 840 ms, later ones about 1100 / 2200 ms). The cause is unknown, so no budget was set.
**Next:** first time plain `devicectl` launches without xctrace to see whether the recording causes the slowdown. Then
start the host and evaluate the bundle at app launch, in parallel with UIKit and SwiftUI setup (up to about 100 to 170 ms).

## Native iOS boot read, December 11 (rejected)

[Evidence](native-ios-boot-read-2026-12-11.md): giving the Swift host Android's `sqlAllArrays` read was tried and
**rejected by dd**. On the M4 with JavaScriptCore without JIT, a 5k boot read takes 15.8 ms with object replies and 13.7 ms
with array replies, about 2 ms of an 853 ms cold start. Correctness held (same store both ways, 3 of 3 and 4 of 4 mutants
caught), but the gain is too small to keep. The patch is in
`/home/dd/.cache/mindwtr-performance-tmp/ios-bootread-20261211/` with its sha256. The 11-08 "200 ms in the SQL bridge"
predates the byte writer of 11-10 and no longer holds. The candidate was never measured on the phone. The base
build's boot SQL reads cost 64 ms there, so the saving scales to about 8 ms. Native iOS still has no startup budget.
**Next:** see the cold start breakdown above.

## Native Android startup budgets, December 11

[Budgets](budgets.md#native-android-startup): S23, `play` benchmark APKs of `9bfeba023`, 15 samples per cell. Cold first
content at 5k 462 ms (p90 482), empty 229 ms (p90 236). The gate now allows **580 / 640 ms** at 5k (was 1050 / 1150) and
**300 / 320 ms** empty (was 360 / 400), about 25% headroom. TTID and warm budgets stay at 160 and 100 ms. Native iOS has no
startup budget yet; add one with the iOS boot-read work.

## Desktop warm reload at 10k, December 11

[Evidence](desktop-reload-2026-12-11.md): Linux host, release Benchmark builds of `2317159ca`, 10k fixture, A/B/B/A.
Startup now starts the App chunk import and the app lock state read at the same time; render still waits for both.
Warm reload to canonical readiness **1123.5 → 1067 ms** (n = 20 per build; September binary 1046 ms). App lock cannot be
enabled on Linux, so only unit tests cover the locked path.
**Next:** `shell_ready` to `local_data_ready` is about 740 ms, mostly the `get_data` round trip at 10k. Windows has a second
serial wait at the same spot (`loadWindowsRegionalDate`).

## Desktop capture at 10k, December 11

[Evidence](desktop-capture-2026-12-11.md): Linux host, release Benchmark builds of `2317159ca`, 10k fixture, idle-save, A/B/B/A.
The September slow capture tail (about 300 ms Enter-to-row) did not reproduce: 0 of 85 runs. Enter-to-row median 146.5 ms,
p90 168.5 ms (n = 30). The Inbox processing hook now reuses the store's token statistics instead of scanning every task four
times on each task change: Enter-to-row **145 → 131 ms** (n = 20 per build; control batch medians spread 143 to 155 ms), and
suggestion samples per capture 18 → 0. Save and SQLite readback are about twice September's on this host, and the September
binary is equally slow today, so the cause is the host (97% full disk or kernel 7.2.11, not proven).
**Next:** the warm WebView reload is about 80 ms slower than the September binary (1125 vs 1046 ms), mostly before
`local_data_ready`. Smaller: the calendar push subscriber diffs every task on each change even with push off (about 10 ms
per capture).

## Native iOS task editor open, November 30

[Evidence](native-ios-editor-open-2026-11-30.md): iPhone 12, optimized marker build of `1bcc4815c`, 5k library.
Editor open takes about 97 ms to the first sheet frame, level with RN's 99 ms. App code is about 8 ms of roughly 62 ms
of main-thread work; the rest is the SwiftUI sheet and the UIKit transition, which RN's `pageSheet` also pays. Moving the
root's operation-gate reads into a leaf view (`a1fb2dfbc`) showed no gain in a paired A/B (+1.2 ms, 95% interval
−0.1 to +3.4, n = 20 per arm) and did not land. Batching the editor's nine core reads was skipped: at most one frame on
content painted, at medium risk to draft loading.

## Desktop idle SQLite watcher, November 12

[Evidence](idle-sqlite-watcher-2026-11-12.md): ignore access-only filesystem events before local storage refresh and File Sync reconciliation. Registered-callback regression reproduces redundant reads; real Linux SQLite reads emit access events. Full Linux Mint idle-write reduction remains unconfirmed; preserve WAL/content changes and obtain reporter confirmation.

## Mobile editor Preview completion, November 10

[Evidence and validation](preview-completion-render-stability-2026-11-10.md): the
project picker previously added two redundant Preview tab renders because its
completion callback changed identity. A stable callback restores the unchanged
render-count gate; all six mobile performance tests pass. The same correction
preserves ordinary Save draft edits while keeping completion and retry guards,
and makes the real SQLite completion fixture use a portable temp root. All 102
focused editor tests, mobile typecheck and lint pass. This is React work-count
evidence, not native latency evidence. Next: validate the integrated commit in CI.

## Native iOS interactions vs RN, November 11

[Evidence](native-ios-interactions-2026-11-11.md): iPhone 12, optimized marker build of `0d26937f6`, 5k library.

- **Cold start:** Inbox content now takes **853 ms**, down from 1141 ms, and RN takes 1300 ms (native/RN = 0.66).
- **Interactions are still slower than RN:** tab switches take 115 to 232 ms vs RN's 82 to 113 ms. Editor open takes 178 ms vs
  99 ms, and capture open takes 153 ms vs 82 ms.
- **Cause found by a device trace:** each tab switch makes SwiftUI rebuild the new tab's list from scratch, using 40 to 56 ms in the
  first pass plus per-cell sizing. The JavaScriptCore host uses only about 11 ms.
- **Next:** keep visited bottom tabs mounted, as RN does, then remeasure. Per-property observation needs a minimum of iOS 17,
  which is dd's decision. The 1k batch is still to run.

## Native iOS (SwiftUI + JavaScriptCore host), November 8

Full evidence: [native iOS cold start, 2026-11-08](native-ios-startup-2026-11-08.md). iPhone 12, optimized marker build of `8d0b42aad`, and the
`mixed-v1` 5k and 1k libraries.

- **Baseline:** cold first frame takes 158 ms (5k) and 160 ms (1k). Inbox first content takes 1656 ms (5k) and 854 ms (1k), median of n = 8.
  Nearly all of the growth comes before the first screen read.
- **Fix:** the App lock option reads used to load the whole library twice on every cold start and every tab tap. They now use the light
  saved-settings read. In the Bun/JavaScriptCore replay at 5k, the time to the first screen read drops from 1109 to 761 ms.
- **Open:**
  - Measure the fix on the phone.
  - Run warm start, tab switch, editor, capture and scroll; an iOS update alert stopped them.
  - Run the RN head-to-head, which needs dd's approval for the Mindwtr Dev data swap.
  - `boot`'s row JSON is 72% NULL; a column-and-array format is the next lead.

## Native Android (Kotlin + QuickJS host), October 26-27

Full evidence: [native Android startup and interactions, 2026-10-26](native-android-startup-2026-10-26.md). Galaxy S23, Benchmark builds,
large-5000 and 1k fixtures, interleaved A/B on archived APKs in quiet windows.

- **Result:** cold first content at 5k went from 1012 to 823 ms. That is −19%, below the 10-01 budget run (874 ms), and 37% under RN
  (1312 ms). The fixes: Focus builds derived summaries only for review projects (−52 ms); the load normalizer builds each task once
  (−139 ms; shared core, so RN and desktop load faster too); the widget build no longer runs twice and waits for a quiet core (first tap
  right after first content: 348 → 121 ms); after a command, the screen on show is read first (save's row about 40 ms sooner).
- **Head to head with RN:** native leads on cold and warm start, tab switch, editor open, capture open (keyboard shown), and scroll frame
  time. The 10-27 first-save warm cut `core:captureSubmit` at 5k from about 245 to 52–88 ms.
- **Save (S2, [2026-11-01 report](native-android-save-2026-11-01.md)):** native shows the saved row sooner than RN: 124 vs 189 ms
  (medians, 5k, n = 18 each). Native's "settled" (338 ms) is the system keyboard's hide animation, which the app follows frame by
  frame; RN's keyboard vanishes in two frames at about 170 ms. No save change can move it. So save, like capture open, compares the
  row, not settled. The exact incremental save was not built: the full-snapshot walk it would remove is about 12.5 ms.
  The next tap after a save is not held up either: tapping the new row about 0.3 s after Save opens its editor in 80 ms on
  native vs 159 ms on RN (n = 18 each); native's core is done with the save's reads by about 209 ms.
- **Limits:** one phone; n = 8–20 per cell; the save and tab metrics end on animation frames. The H2H RN build carried a local scheme patch,
  now committed as `eb1782e1f`. RN's row time is inferred from its Fabric mount frame.
- **Next, if save matters again:** the store update and its listeners (7–17 ms), the parse options rebuild inside the save (about
  7 ms), `addTasks`' full-list copies (about 5 ms), and `core:menuRead` (22–35 ms) before the row's frame. None is persistence.
  Whether native should snap the keyboard away like RN is a UI decision for dd, not a performance fix.
- **Rejected or withdrawn:** skipping hidden-list reads after a write (a stale tap target); merging Pomodoro reads (stale presentation);
  "rawReadRow bypasses #766" (wrong: raw rows exist only for `getData({ rawTasks: true })`, and the recheck is pinned).
- **Reminder plan (H3c follow-up, 10-29):** [evidence](native-android-reminder-plan-2026-10-29.md). Lazy lookup maps (T1) and skipping
  undated tasks (T2a) cut `core:remindersCycle` on a hot return from 34.3 to 5.2 ms with no dated task and from 67.1 to 43.2 ms with 20%
  dated (S23, n = 6 per cell). Shared core, so RN and iOS plan faster too; a frozen corpus proves byte-identical output. First frame and
  settled do not move: the cycle runs 365–447 ms after the return, after the screen settles. A plan cache stays closed.
- **Empty cold start, fixed by the QuickJS upgrade (11-11):** [evidence](native-android-quickjs-2026-11-11.md). The app now builds
  upstream QuickJS 2026-06-04 from source (`android/third_party/quickjs-wrapper`, wrapper 3.2.0 JNI, patches in its `PATCHES.md`).
  Interleaved A/B of archived Benchmark APKs, n = 20 each: empty cold first content 360 → **221 ms** (p90 379 → 233), under the
  360 ms budget; large-5000 796 → 578 ms (p90 812 → 605). `js:bundleInit` 138 → 15 ms and `core:evaluate` 203 → 70 ms: the old
  engine searched the IIFE frame's captured variables in a list (`get_var_ref`); upstream reads them by index. PSS costs 3–5 MiB.
  The bytecode cache is keyed on the engine `VERSION`; Android also deletes `code_cache` on every APK install. Function source is
  stripped (`JS_STRIP_SOURCE`); without it the cache is 32 MB. A rope-string tag the wrapper did not know sent large replies to
  Kotlin as `null` (5k boot failed with `NOT_READY`); fixed and pinned by a boot gate. Still rejected from the earlier attempts:
  building the host table inside a function (no gain at 110 methods), and lazy-requiring the importer parsers (370 → 406 ms).
- **`core:boot` at 5k, the SQL reply (11-16):** [evidence](native-android-boot-5k-2026-11-16.md). Split of `core:boot` (323 ms): the
  5,000-row read 147 ms (98.5 ms Kotlin `sql:all`, 42.8 ms `JSON.parse`), the load normalizer 88.9 ms, row decode 29.3 ms,
  `verifyActivation` 21 ms. `SqliteBridge.all` now writes each reply's JSON straight from the row instead of building an `org.json`
  object per row, and reads each column's type once. The reply text is byte-identical (on-device check of every reply at startup, 0
  mismatches; `SqliteBridgeRowsTest`). Interleaved A/B, n = 20 each: 5k cold first content **578 → 518 ms** (p90 587 → 529),
  `core:boot` 324 → 258 ms; empty median unchanged (229 vs 229, n = 40), but the first sample of each round was slower on `fix`
  (255 vs 235 ms, n = 8, cause not found). Cache-miss start (first start after a fresh install and seed, `fix` build, n = 6): empty
  **869 ms**, 5k **1535 ms**, vs 233 and 520 ms from the cache on the same installs. About 600 ms of it is the bundle parse
  (`core:evaluate` 680–711 ms); the 5k number also holds a one-time migration save that only a never-opened fixture pays. Trace sections kept:
  `sqlite:readRows`, `sqlite:decodeTasks`, `store:normalize`.
  **Next bounded hypothesis:** the load normalizer (88.6 ms at 5k) copies every task a second time right after `mapSqliteTaskRow`;
  shared core, so it needs a frozen-output corpus for RN, desktop and iOS before any change. After that, `JSON.parse` of the read (43 ms).
- **First start after an install or update (11-27):** [evidence](native-android-cachemiss-2026-11-27.md). The APK now ships the bundle
  as QuickJS bytecode, compiled at build time by a host program from the same vendored QuickJS sources and keyed like the device
  cache (bundle hash, engine, length, checksum). Interleaved A/B, n = 8 per arm: first content after a fresh install, empty
  **873.5 → 291 ms**, 5k **1538.5 → 943 ms**. The phone's own background compile was byte-identical to the shipped file on all 16
  candidate installs (logged as `v1.3.10/android-shipped-bytecode`); a corrupt or truncated asset falls back to parsing the source
  (checked on the phone). APK +3.66 MB. Starts from the device cache are unchanged (cache-hit A/B at 5k, n = 20 each: 527 vs 527 ms).
  The asset read is 51–64 ms (inflate, copy, checksum). Storing it uncompressed was declined on 2026-12-11: +5.9 MB would take the APK over IzzyOnDroid's 30 MB limit.
- **Load normalizer at 5k (11-27):** [evidence](native-android-load-normalizer-2026-11-27.md). `normalizeTaskForLoad` (shared core)
  copied every task twice and ran a full key comparison. It now checks field by field whether the task is already normalized and
  returns it, or makes one copy. Output, key order and object identity are unchanged (frozen corpus of 216 digests recorded from the
  old code, mutants caught, a test that keeps the check and copy field lists equal). S23, interleaved A/B, n = 20 each: 5k first
  content **529 → 493 ms**, `store:normalize` 89.7 → 49.9 ms; with `rev`/`revBy` on every row **549 → 488 ms**, 109.2 → 40.9 ms;
  empty unchanged (232 vs 229). Desktop and RN not measured.
  **Next:** `JSON.parse` of the read (about 43 ms), then `sqlite:decodeTasks` (29 ms).
- **SQL read reply at 5k (11-28):** [evidence](native-android-boot-read-2026-11-28.md). Android SQL reads now use a second bridge
  call, `sqlAllArrays`: the column names once, then one value array per row. The bundle builds each row with an object literal made
  once per column list (`bundle/host-sql-rows.ts`), so the rows match the old `JSON.parse` output (key order, repeated names,
  `__proto__`, `-0`; frozen corpus from the old reply, mutants caught; 0 mismatches on the phone over 6 starts). Native iOS and an
  older host keep `sqlAll`. S23, interleaved A/B, n = 20 each: 5k first content **494 → 465 ms** (p90 513 → 502),
  `sqlite:readRows` 91.9 → 67.3 ms (Kotlin 43.0 → 32.3, QuickJS 48.9 → 35.0); empty unchanged (235 vs 233). Log line
  `v1.4.0/sql-array-rows`. `sqlite:decodeTasks` unchanged (29.4 ms): a third of it is the task literal; `tags`/`contexts` parsing
  through `fromJson` and `toStringArray` costs about 4 ms more than bare `JSON.parse` on the phone (shared core, not started).
- **`[[` task-link search at 5k (11-27):** [evidence](native-android-wikilink-search-2026-11-27.md). Core's
  `searchMarkdownReferences` (shared) sorted every match with two `localeCompare` calls per comparison, then kept 6; QuickJS
  normalizes strings on each call. It now keeps only the best few while it walks the list, with the same comparison and the same
  tie order (frozen corpus of 111 digests from the old code, mutants caught, work-count test). S23, interleaved A/B: one search
  **153.1 → 19.9 ms** median, p90 164.0 → 24.3 (n = 61 / 80), under the 50 ms typing budget. The bridge adds about 0.4 ms. No cache.
  A negative `limit` now returns nothing (no caller passes one). Desktop and RN not measured (Bun: 1.8 → 1.2 ms).
- **Interactions after a month of parity passes (11-28):** [evidence](native-android-interactions-2026-11-28.md). **No
  regression.** The 10-26 head-to-head scenarios on main `0066f898e` vs the archived `0a10ba227` APK, interleaved ABBA, n = 16 per
  cell at 5k: tab switches, editor open, capture open, keyboard shown, save and scroll are all inside the control's noise. Cold
  first content 1059 → 460 ms and warm 108 → 62 ms. Tab "settled" is no longer the ripple (items fade like RN since `cf0e0424f`).
  **Next:** main draws about 35% more frames for the same flings (not traced); 1k and other entry points were not re-measured.
- **Memory over repeated use at 5k (11-28):** [evidence](native-android-memory-2026-11-28.md). **No app leak.** 200 cycles of normal
  use (every tab, editor, quick capture, a Menu screen, search, list scroll), sampled every 20 cycles after a forced GC: QuickJS
  heap 38.5 MB flat, Java heap 7.9–8.3 MB, native heap 77–80 MB, graphics 55 MB, 1 activity. A Benchmark-only broadcast runs the
  QuickJS and Java GC and logs the QuickJS heap; `measure-memory-soak-device.mjs` runs the soak. Trap: a soak that dumps the UI at
  every step grows the Java heap by about 20 KB per cycle. Compose's accessibility delegate keeps action maps for every element an
  accessibility client reads and clears them only when the view leaves the window (also on upstream main). Use `replay` mode.
  Cold-start PSS at 5k without a GC: native 204 MB, RN 281 MB (n = 3 each). Not attributed: the shared `System` row grows about
  3 MB per run and levels off.
- **Fling frames at 5k (11-28):** [evidence](native-android-fling-frames-2026-11-28.md). **Not wasted drawing.** Main draws about
  35% more frames than `0a10ba227` for the same 5 flings because its Inbox keeps scrolling: the old list stopped at its **More**
  button (row 50), so the last two flings ended in 355 ms, while main loads the next rows by itself (`7647451e4`, as RN's FlatList
  scrolls on). Both draw at 120 Hz while moving (117.5 vs 118.0 fps) and no frame after the list stops. Scroll A/Bs must use flings
  that reach no list end on either build. On flings 1 and 2 only, app-caused misses are 1.0% vs 1.5% (not traced).

September 15 shared-core update: [archive reactivation candidate validation](archive-reactivation-2026-09-15.md) removes repeated full-section projections. This is synthetic core work-count evidence; native desktop and mobile latency remain unmeasured for this change.

Updated September 13, 2026. Engineering handoff for future desktop and mobile
sessions, not a claim that the performance audit is complete.

Latest desktop continuation base: published `fc6b606c4` on `main`. Its app/core
sources match the verified archived timestamp-candidate control; see the
[September 13 invoke investigation](desktop-invoke-completion-2026-09-13.md).
The September 12 original control was `80dede27c78a4737d144bb4b81052cdc9b9a6406`.
The accepted desktop commits are exact native capture readback (`0d6c2929a`)
and shared token timestamp reuse (`992934a56`), now merged and pushed to `main`.
The portability follow-up is `e22327cc2`; the dated reports retain the pre-commit
binary, source-map and runner identities. The earlier
`3d67289a9` / `perf/native-contention` work remains historical evidence below.
At the next session, inspect current Git/CI state; local test results here do not
certify a later commit, release, or deployment.

Publication follow-up: the first CI run (`34737920122`) passed the performance
budgets but found a hard-coded lab path in the new SQLite test fixture. The test
now uses the platform temporary directory and respects local `TMPDIR`. This
test-only portability correction does not invalidate the native measurements.
Replacement [CI run 34738227281](https://github.com/dongdongbh/Mindwtr/actions/runs/34738227281)
completed successfully on `e22327cc2`, with local/remote main SHA parity verified.
[Native Platform CI 34737920115](https://github.com/dongdongbh/Mindwtr/actions/runs/34737920115)
also passed on `992934a56`; the follow-up changed only tests/docs.

Android benchmark hardening and its handoff are now merged and pushed to `main`
as `e2234c4fa5461de2a1afb4f22e816a1d82b128ea`. All jobs in
[CI 34740710185](https://github.com/dongdongbh/Mindwtr/actions/runs/34740710185)
passed, and local/remote main SHA parity was verified. The subsequent Android
document-provider write fix was validated on `perf/android-capture-cost-20260913`
in `/home/dd/worktrees/Mindwtr/android-stability-20260913` before publication.
Its dated report retains the pre-commit build identities and local/native checks;
the source is now committed, merged and pushed as
`fc6b606c4554cb6d58792cce044f04cf958ca1cc`. All jobs in
[CI 34742804799](https://github.com/dongdongbh/Mindwtr/actions/runs/34742804799)
passed, with local/remote main SHA parity verified. The subsequent desktop
completion-probe improvement is committed as `e282fa6e1`. It was validated on
`perf/desktop-save-serialization-20260913` in the existing
`/home/dd/worktrees/Mindwtr/desktop-stability-20260912` worktree.
The dated report retains its pre-commit native build and runner identities.
CI `34742804799` covers the Android fix; use the CI run for the current pushed
`main` revision to establish integration status for the desktop continuation.

## September 13 neutral Inbox choices

Inbox clarification choices now have equal neutral visual emphasis on mobile
and desktop. The [neutral choices report](inbox-neutral-choices-2026-09-13.md)
records the #1208 product decision, 109 focused component tests, both platform
typechecks, six browser theme/window cases, independent closure review, and
physical Android Dev checks including large text. Confirmations, destructive
warnings and actual selection states retain their styling. Original phone
font scale, theme, processing mode and switches were restored; the Dev app,
task-owned Metro and ADB reverse were stopped. Public docs need no change and
no release/tag was created. Verify CI against the final pushed main revision.

## September 13 Dropbox callback continuation

Published as `1efb5655d`, Android Dropbox callbacks now return Router navigation to Sync
settings while AuthSession keeps ownership of the original state/PKCE flow.
See the [callback routing report](dropbox-callback-routing-2026-09-13.md) for the
strict raw matching fix, independent review, targeted checks, and physical Dev
cold/warm evidence. Live Dropbox sign-in and full sync still need reporter
confirmation on #1207. The diagnostic proves routing only. Public docs need no
change. Main CI `34794648993` passed on preceding revision `0953885fe`; verify the
current pushed SHA separately. No release or tag was created.

## September 13 sidebar transition correction

The desktop navigation flash reported in a private recording is corrected at the
shared App/Layout boundary. Page geometry now follows the rendered route while
the sidebar selects the destination immediately. See the
[navigation geometry report](desktop-navigation-layout-2026-09-13.md) for exact
frame intervals, source/build identities, and retained failed runs.

Production Chromium reproduced 11 failures in 17 control cases; the candidate
passed 21 cases across 800/1280/1920-pixel windows. Actual Linux Benchmark
WebKitGTK navigation passed all 15 destinations; an older native control
reproduced eight failures. Focused tests, desktop render budgets, Settings browser
regressions, both builds, and independent review passed. This is a visual-stability
fix, not a route-speed or completed performance-audit claim. Windows/macOS native
confirmation remains open. Test windows were closed and personal/Android data
were untouched. Use the exact pushed revision's CI for publication status.

Separately, the unchanged performance job in
[CI 34773346431](https://github.com/dongdongbh/Mindwtr/actions/runs/34773346431)
passed on retry after a fingerprint growth result of 8.0439× exceeded the 8× gate.
The isolated unchanged test passed, and the hosted retry measured 4.8729×.
Both attempts remain in local evidence; no budget was weakened. The full run and
[Native Platform CI 34773346441](https://github.com/dongdongbh/Mindwtr/actions/runs/34773346441)
completed successfully at `e1af4d85a`. The later Windows Store-routing correction
`cde9cd61a` passed [CI 34774178496](https://github.com/dongdongbh/Mindwtr/actions/runs/34774178496).
These statuses do not certify a later navigation commit.

## September 13 checklist and sync settings continuation

The task-to-Reference fix now exposes retained checklist data as an editable plain
list on desktop and mobile, preserving item identity, order and saved completion
flags for conversion back. It is published on main as `a5524db52` (also merged
into local main as `3034a6e1c`). Browser round-trip tests passed all five cases, and independent
review corrections protect hidden completion flags during multiline paste and
include retained list text in mobile accessibility labels.

The connected Android Dev app reproduced the separate cold-start checklist
keyboard bug. See [checklist insertion focus](android-checklist-focus-2026-09-13.md)
for the first-layout-plus-frame fix, native evidence, retained invalid run,
review, successful warm-tap and saved SQLite readback checks, and completed
Dev fixture cleanup. This does not supersede the
separate capture-modal focus experiment or its rejected alternatives below.

The user chose one automatic background-sync schedule for all mobile devices,
including previously saved Off. The picker and obsolete search entry are
removed. Registration reconciliation is serialized, remains foreground-only,
and waits for active background work before migration. Existing actual sync
serialization remains intact. See [automatic background scheduling](automatic-background-sync-2026-09-13.md)
for 103 passing tests, independent review and physical Android evidence: old Off
registered one 15-minute-minimum job, an inactive pass deferred mutation, and a
forced background invocation settled with one scheduled successor. Original Dev
settings were restored and the test job was removed. Cold headless startup and
physical iOS scheduling remain unverified. Public docs for both changes are
published at `303af072a5113cf57f0fcc802625eddb50511db6`; their
[Build and SEO checks](https://github.com/dongdongbh/mindwtr-web/actions/runs/34789593322)
passed. No release was initiated. Use the final app revision's CI separately.

All three app fixes are published through `dbfce7b0f`: Reference lists
(`a5524db52`), checklist focus (`bb1e30a7a`), and automatic scheduling
(`09d0925ce`). [Native Platform CI 34789891497](https://github.com/dongdongbh/Mindwtr/actions/runs/34789891497)
passed. [CI 34789891478](https://github.com/dongdongbh/Mindwtr/actions/runs/34789891478)
passed all other jobs but hit the unchanged navigation-layout test's five-second
timeout in the desktop coverage suite. The follow-up replaces incidental Calendar
grid rendering with a heading fixture, scopes content queries, and reuses the
clicked sidebar buttons for their selection assertions; the real
App/Layout boundary, deferred route promises, geometry assertions, and timeout
remain intact. The final candidate passed with coverage (1.50-second test body),
typecheck and lint. An earlier rerun timed out during a separate full repository
suite; that failed run remains in local evidence. Temporarily restoring the
premature `contentView={currentView}` behavior failed the expected wide-layout
assertion, proving that the regression remains detectable; App.tsx was restored
byte for byte. Independent review passed. This is test-fixture hardening, not an
app performance claim. Check the follow-up revision's CI for final integration
status. Unrelated local release preparation remains unpublished.

The navigation test follow-up is published as `4f679be0c`;
[CI 34791009323](https://github.com/dongdongbh/Mindwtr/actions/runs/34791009323)
completed successfully. The next scoped continuation handles Cloud automation
attachment-shape recovery (#1205) and Inbox context wording (#1204). See
[Cloud attachment shape recovery](cloud-attachment-shape-2026-09-13.md) for the
no-loss migration, API input validation, diagnostic markers, local HTTP evidence,
and the Quick/Guided explanation for #1206. Use that continuation's published
revision and CI separately; no release is authorized by this handoff.

## Start here

1. Read this handoff, then the relevant investigation linked below. Historical
   reports retain their original findings; later reports can supersede an old
   report's “next step.” Do not restart completed or rejected experiments.
2. Read [Performance baselines](baselines.md) for runner commands,
   readiness/identity contracts, isolation, and artifact formats, and
   [Performance budgets](budgets.md) for the existing CI thresholds.
3. Pick one measurable hypothesis on one platform, establish a current control,
   add a failing correctness/work-count regression, and make a bounded change.
   Keep desktop and mobile as separate tracks; shared-core microbenchmarks do
   not replace native validation on either.
4. Preserve raw successes and failures, validate correctness before timings,
   and commit each accepted fix with its evidence. Check current authorization
   before merging/pushing; this handoff is not ongoing publication permission.

## Completed changes and strength of evidence

September 13 desktop continuation: the opt-in completion probe separates public
invoke entry, synchronous return and promise settlement in the capture's page
clock. The ordinary bundle excludes its profiling transport. After two review
corrections, 102 performance-tool tests, desktop checks and independent review
passed. Ten fresh native cases passed with exact capture, SQLite readback,
save-idle and reload checks. In five sampled captures, dispatch took 35–37ms and
settlement followed 991–1091ms later. Dispatch occurred before DOM appearance in
the two slower cases and afterward in the three faster cases. This establishes
stronger attribution, not an app speedup or isolated SQL cost. See
[native invoke completion](desktop-invoke-completion-2026-09-13.md) for exact
builds/maps/runner identities, retained failures, clock limits and the clean
control replacement. The lab ended unlocked with unchanged display outputs and
no Benchmark processes; Android and normal app profiles were not accessed.

September 13 next Android pass: two matched control batches set Newest before
each preflight, passed 40/40 visible-IME checks and retained ten measured traces.
Identical-build frame-duration p95 varied from 14.27 to 16.98 ms. Separate trace
attribution located native modal premount and window-relayout cost; no capture
optimization or speedup is accepted. See
[matched capture control and native cost](android-capture-cost-2026-09-13.md).

The earlier direct-export failure was reproduced twice, then fixed by skipping
filesystem-path preparation for Android document-provider write URIs. On the
same Downloads provider, candidate JSON and CSV exports matched reference bytes;
all 1,034 TaskNotes ZIP entries matched with valid CRCs and timestamp-only metadata
differences. Focused tests, typecheck, lint and independent review passed. See
[document-provider backup writes](android-document-write-2026-09-13.md) for the
red regression, exact APK/map identities, diagnostic marker, native readback,
limitations and restored-device evidence. The fix is accepted; source and CI
provenance are described above.

September 13 Android continuation: the connected OnePlus device is available.
The new runner requires the expected runner APK hash, coherent per-frame sample
counts, a trace for every iteration, and exactly-one Inbox growth on capture-save.
A real-device failure also replaced the obsolete Close/ViewGroup selector with a
stable header test identifier.
See [Android benchmark integrity](android-harness-integrity-2026-09-13.md) for the
fresh fixture export, schema-5 control, validation and restored-device evidence.
The completed native control retained 19 measured iterations/traces and passed
60/60 visible-IME checks. Both cancellation batches preserved Inbox 234; save
smoke grew it by the expected four tasks, then normal restore returned it to 234.
Original APK hashes, Sync Off, and global device settings were verified after
restoration. The accepted Android benchmark hardening establishes stronger
measurement evidence, not an app speedup. The source commit retains the archived
pre-commit binary and runner identities in the dated report.

September 12 desktop continuation: the native capture runner now verifies the
exact captured SQLite row through independent readback and retains structured
reload evidence. See [capture readback validation](desktop-capture-readback-2026-09-12.md).
This is a harness correctness improvement; no app speedup is established. The
fresh native control initially failed its viewport gate while the graphical
session was locked. After unlocking, exact capture/readback/reload smoke passed;
the report records one corrected virtualized-reload harness assumption. The new
schema-2 timed readback boundary requires fresh cohorts. Android device work resumed September 13; see the current continuation below.

The same continuation then removed duplicate context/tag timestamp parsing in
the shared store derivation. See [desktop token timestamp derivation](desktop-token-timestamps-2026-09-12.md).
The 10k work-count regression fell from 20,000 timestamp reads to 10,000 with
identical derived results. Two native A/B/B/A sequences passed exact capture,
SQLite readback and reload checks. Native speedup remains unestablished:
render-probe Enter-to-DOM medians were 147.0 ms control and 150.5 ms candidate
(six observations each), and automation-visible medians were higher for the
candidate. Accept this as redundant-work reduction only. The sampled 277 ms
control capture retains evidence of overlapping save serialization. Measurements
used the patch in `perf/desktop-stability-20260912` before publication; consult
Git history and exact CI runs for subsequent integration status.

September12 review addendum: iOS widget publication now performs one full
selection pass instead of six, with448 byte-identical old-source comparisons.
See [widget publication derivation](widget-publication-2026-09.md), Plan084.
Native iOS latency and WidgetKit rendering remain unmeasured; prior platform
work and open hypotheses below are unchanged.

The figures below are historical observations under each report's conditions,
not universal performance promises. Follow the links for raw samples, build
hashes, fixture sizes, safety tests, and limitations.

| Area | Implemented / established | Evidence and limits |
|---|---|---|
| Startup and loading | Canonical-data and interactive-readiness markers, production-browser runner, Android launch classification, phase separation | [Baseline contracts](baselines.md#readiness-contract). Shell/splash timing is not usable-app readiness; deep-link starts are not covered by the main-screen marker. |
| Desktop Settings | Transitions preserve visible content while lazy routes/sections load; General co-loads with Settings, other sections remain lazy | [Settings investigation](desktop-settings-2026-09.md). First Integrations medians about 412 → 158 ms; General improved strongly at 0/1k tasks, not consistently at 10k. Browser/automation timings, not native keyring or all-OS results. |
| Shared full merge | Avoid spreading normalized task winners when attachment reconciliation leaves their attachment reference unchanged | [Merge allocation](merge-allocation-2026-09.md). Paired 10k-task Bun median CPU fell about 27–31%, corroborated in Node; 420 pairs retained equal data/statistics. Not a measured phone/full-network sync speedup. |
| Native desktop snapshot writes | Reuse prepared INSERT statements without changing transaction or snapshot semantics | [Statement reuse](native-snapshot-save-2026-09.md). Isolated 10k-task save median 2461 → 1901 ms, three samples per mode. The experimental one-second target was not met by this change. |
| Native desktop capture persistence | Append only new tasks when the canonical result preserves all existing tasks and other entities/settings exactly; otherwise retain full replacement | [Append-only path](native-append-capture-2026-09.md). Isolated save median 1792 → 465 ms; small native A/B/B/A readback median 2532 → 1081 ms. Not a general differential writer; visibility did not initially improve. |
| Desktop pre-save preparation | Structurally equal cloned snapshots skip fingerprint preparation, with the old fingerprint rule retained as mismatch fallback | [Baseline equality](storage-baseline-equality-2026-09.md), `552707a59`. Isolated 10k-task median 34.03 → 5.05 ms; deterministic zero-serialization and compatibility tests. Intermittent slow visible captures remained. |
| Shared serialization / desktop self-write tracking | Reuse at most eight property-name layouts within a traversal; read values fresh and retain identical canonical bytes | [Property ordering](watcher-property-order-2026-09.md), `e744235c4`. Watcher regression 503 sorts → fewer than ten; isolated median 9.89 → 8.56 ms. No deferred snapshot or cross-call cache. |
| Shared token statistics / desktop capture | Parse each eligible task's token timestamp once for both context and tag accumulators | [Timestamp derivation](desktop-token-timestamps-2026-09-12.md). Work-count regression 20k → 10k reads; old-source output/identity equivalence. Native capture speedup unestablished; 32 A/B/B/A runs including warm-ups passed exact readback/reload gates. Android native benefit unmeasured. |
| Mobile quick-capture rendering | Stabilize the context value when its action callback is unchanged; propagate changed actions/options normally | [Capture context](capture-context-2026-09.md), `3d67289a9`. Regression reduces three consumer renders to one. All 20 phone keyboard checks and three sampled capture iterations passed; overall latency improvement is not established. |

## Measurement and stability safeguards added

- Native desktop capture checks canonical readiness, then actual save-queue
  quiescence rather than an arbitrary sleep. Independent SQLite readback,
  exactly-once capture, and reload survival remain required. See
  [save-idle boundaries](native-save-idle-2026-09.md).
- The in-page render probe separates DOM appearance from WebDriver overhead;
  opt-in JSC sampling locates pre-frame work. See
  [append visibility follow-up](native-append-capture-2026-09.md#capture-visibility-follow-up)
  and [native capture sampling](native-capture-sampling-2026-09.md).
- `NATIVE_INVOKE_PROBE=1` adds bounded, allowlisted command completion records
  through a profiling-only Mindwtr transport. It requires render/idle mode,
  preserves Tauri internals and operation identity, and rejects lost ownership
  or incomplete observations. [Completion validation](desktop-invoke-completion-2026-09-13.md).
- On this dual-monitor niri workstation, `NATIVE_VIEWPORT=1200x800@2` targets
  only the verified Benchmark executable's window. Requested/actual dimensions,
  scale, and transient resizes are checked; other windows/display settings are
  untouched. [Fixed-viewport A/B/B/A](fixed-viewport-2026-09.md),
  `e96858a3c`, completed the previously invalid property-order comparison:
  Enter-to-DOM 142 → 139.5 ms (essentially unchanged), independent readback
  1004.3 → 927.3 ms (descriptive, six observations per build).
- Android capture benchmarks require **visible IME**, not just input focus:
  ten cold launches plus ten warm opens must pass before timing. App and runner
  hashes are checked before and after the batch. See
  [keyboard acceptance](capture-focus-2026-09.md#automatic-acceptance-gate-and-rendering-follow-up)
  and [identity checks](mobile-navigation-2026-09.md#benchmark-identity-fix).
- Profiling flags now version Metro transforms and are Gradle bundle-task
  inputs (`131ca1276`). Native sampler presence alone was insufficient: stale
  JS contained a no-op start function. Require a fresh nonempty profile after
  one manual capture before a long batch. See
  [profiling-cache isolation](profiling-cache-2026-09.md).
- Synthetic restart/endurance tests cover pre-commit termination, injected write
  errors, post-ack termination, stale snapshots, three-peer convergence, and
  lost remote acknowledgements. A 100-round run passed 600 cycle samples during
  the merge investigation. This is not hardware power-loss, actual disk-full,
  real cloud concurrency, or native background recovery evidence. See
  [reliability boundaries](baselines.md#restart-recovery-and-sync-endurance).

## Findings that remain open

- **Android capture:** native modal creation/layout, window add/relayout/removal,
  and occasional system-server contention still contribute to missed frames.
  React/Fabric/GC work also precedes opening. The latest context candidate's
  sampled frame-overrun p95 was +7.03 ms versus +7.13 ms control, but its worst
  overrun was higher (+16.85 versus +14.30 ms). Small non-interleaved sampling
  batches do not establish an overall speedup or regression.
- **Desktop capture:** deterministic preparation costs are reduced, but rare
  long Enter-to-DOM samples and roughly one-second automation-inclusive durable
  readback at 10k tasks remain. September 13 reproduced 256/303ms captures with
  save preparation and synchronous public invoke dispatch before DOM appearance.
  The roughly one-second post-return promise wait extends beyond DOM appearance
  and is not synchronous JS blocking or isolated SQL time. No scheduling change
  or overall speedup is established. Continue separating those save phases. Earlier
  large visibility differences did not consistently reproduce. Do not attribute
  all readback time to SQL or assume all rendering delays are fixed.
- **Scrolling and Settings on Android:** 1k-task native baselines exist, with
  occasional view-creation/mounting costs. They do not establish 10k-task,
  sustained allocation/memory, General-subpage, or sync-contention performance.
  See [mobile navigation](mobile-navigation-2026-09.md) and the later
  [native scrolling baseline](native-interactions-2026-09.md#android-scrolling).
- **Full sync:** host merge CPU improvements are proven within their test scope.
  Native merge/bridge time, encryption, network, attachment transfer, peak memory,
  and concurrent editing still need separate measurements.

## Prioritized next sessions

These are proposed work items, not completed checks or authorization to access
personal data, accounts, or additional hardware.

### P1 — Matched native interaction measurements on both platforms

**Android:** the schema-5 control and matched Newest-before-preflight A/A series
are complete. Start from the retained trace attribution, not another harness
rewrite or repetition of those batches. A possible bounded experiment is reducing
nonessential descendants in the initial 52-item native mount batch, after identifying
which can move without visible popping, missing controls, accessibility or focus
changes. Do not infer that design from the traces alone. For an accepted proposal,
build sampling-disabled control/candidate Benchmark APKs from exact sources with
identical dependencies. Keep startup/compilation settings identical;
archive each APK and verify installed hashes. Use matched fixtures and an
interleaved A/B/B/A protocol after the 20-check IME gate. Retain per-iteration
frames, thermal/refresh conditions, and failures. Collect separate sampled traces
only for attribution. Do not introduce a p95 gate from three interactions or
equate pooled frame percentiles with input latency. If reporting input-to-visible
latency, first define and validate an appropriate native presentation boundary.

**Desktop:** use fresh isolated portable profiles, fixed viewport, and idle-save
boundaries with the same archived binaries across A/B/B/A. Reproduce a slow
10k-task capture with the in-page probe and separately sample JSC/native phases.
Distinguish event handling, DOM/paint opportunity, preparation, IPC, native
transaction, recovery JSON, and independent readback. Change only the dominant
reproducible cost; extend the existing differential tests before touching writes.

September 13 completed fresh sampled control attribution and the native invoke
completion boundary. Start from those retained profiles and matching maps rather
than repeating the completed control or token-timestamp experiment. The next
bounded hypothesis is reducing synchronous save preparation or payload serialization
with deterministic output-equivalence and write-safety regressions. The two slow
captures also leave 31–68ms between invoke return and DOM appearance to attribute.
Native transaction, recovery-copy and response-handling costs remain separate
open boundaries; do not infer a scheduling design or revive the rejected deferred
watcher cache from the observed overlap alone.

Acceptance: complete comparable reports, no input/keyboard regression, exact-once
creation, durable readback and reload survival, and no weakened correctness gates.
An inconclusive result is a valid outcome; retain it and avoid speculative fixes.

### P1 — Save and edit responsiveness during real sync

Use explicitly authorized test backends/accounts and synthetic peers. Measure
desktop and phone capture, typing, task completion, and navigation during a large
merge and attachment transfer. Separate network/encryption/merge/storage/UI phases
and record peak memory. Test retry/lost acknowledgement, conflict with pending
local edits, deletion/tombstone convergence, and cancellation/backgrounding.

Acceptance: no lost or duplicate acknowledged captures, no overwritten edits or
resurrected deletions, convergence after retry/restart, phase timings from native
runtimes, and a bounded fix with a regression if a bottleneck is reproduced.
Host file-remote endurance does not complete this item.

### P2 — Large lists, cold loading, and memory

Cover desktop and phone 1k/10k fixtures, repeated navigation/scroll/edit cycles,
mounted-row bounds, offscreen work, GC/allocations, and retained memory after
returning idle. Measure cold canonical reads/migrations separately from warm
loading and IPC transfer. Profile native Settings configuration/keyring reads on
appropriate test profiles; portable Linux mode bypasses the OS keyring.

Native Android at 5k has a retained-memory baseline: no app growth over 200 cycles
([2026-11-28](native-android-memory-2026-11-28.md)). Desktop, RN and native iOS are not measured.

Acceptance: stable virtualization and selection/edit state, no sustained growth
across repeated cycles, complete readiness without backup-only/error/locked false
positives, and measured before/after evidence for any optimization.

### P2 — Native reliability and remaining platforms

Test capture queue replay after process termination (including native widget/
intent capture), interrupted attachments, old-version database upgrades, backup
restore, and real disk-full handling on disposable isolated storage. Preserve
SQLite/WAL durability, rollback, FTS/FK integrity, revision/CAS arbitration,
observed-ID/restore protections, and recovery-copy semantics.

Add native macOS and Windows baselines, and iOS/device coverage when hardware and
authorization are available. Linux/Chromium measurements and platform compilation
are not substitutes. Do not claim these checks have already been done.

### P3 — Sustainable regression tracking

Maintain an idle-device/native-host trend series with enough comparable batches
to estimate normal variance before choosing latency/tail thresholds. Keep CI
work-count/integrity assertions strict and hosted timing reports descriptive.
Archive exact source/build/map identities and failed runs. Record the terminal
status of exact CI runs; do not call a running workflow green.

## Rejected experiments and traps

- Immediate `onShow` focus and next-frame focus failed cold keyboard readiness;
  focused text input did not mean the IME served it. Keep the restored 120 ms
  path unless a new proposal passes the full native gate.
- Activity-local capture presentation passed correctness after inset fixes but
  worsened the comparison's frame metrics. It was **not promoted**. Read the
  [focus experiment](capture-focus-2026-09.md) before revisiting it.
- Co-loading General Settings alone did not reliably solve first-open delay;
  the accepted change also uses the route transition.
- Cloning/deferred watcher serialization was rejected as slower in the probe
  and as requiring additional snapshot/queue safety. Current reuse caches only
  field-name order within one traversal, never mutable payloads across calls.
- Never pool portrait/landscape or changing-scale runs, early-session/idle-save
  scenarios, sampled/unsampled builds, or differently sized capture-grown stores.
- Old Hermes files survive APK replacement. Pair fresh profiles with the exact
  APK's map. Root-only samples are not automatically idle time; verify scheduler
  evidence. Incomplete overlapping thread-state intervals can corrupt frame CPU
  attribution; validate interval coverage before using a span join.
- Do not add help banners or question-mark controls to main pages during
  performance/discoverability work. Keep existing task/project detail help and
  user-dismissable first-use guidance; no distracting main-page UI.

## Current local lab state and evidence

September 13 latest device restoration: only the separate Android Benchmark app
and its runner were used. The current full control/candidate JSON contains 1,034
live synthetic tasks, five tombstones and 20 projects; Inbox is 234. The older seed
export had one tombstone, and the previous session's normal restore added four
for its removed test captures. Do not treat the seed hash as the current full
snapshot hash. No task save, import or restore occurred in the latest continuation.
The [document-write report](android-document-write-2026-09-13.md) records current
export and original/restored APK hashes. A fresh original-app launch confirmed
the prior rows, Inbox 234, Newest sort, Sync Off and debug logging false. Both test
packages were stopped. Initial/final display, keyboard, animation, radio and
low-power settings match. Synthetic successful/failed exports, diagnostics and
the earlier recovery snapshot remain. Production and Dev apps were untouched.
Reconfirm state before the next experiment.

Local evidence lives under `/home/dd/.cache/mindwtr-performance-tmp/`, especially
`native-contention/`, `capture-storage-followup/`, `settings-first-open/`, and
`mindwtr-perfetto/`. Exact run directories/hashes are in the linked reports.
APKs, native executables, maps, traces, screenshots and synthetic databases are
local artifacts, not committed or guaranteed to survive cleanup. If missing,
rebuild and establish a fresh baseline; do not invent continuity from filenames.

Use isolated worktrees under `/home/dd/worktrees/Mindwtr/<task>`. Keep dependencies,
builds and `TMPDIR`/`BUN_TMPDIR` on disk under `/home/dd`, not `/tmp` or `/dev/shm`.
Preserve other work and do not reuse another session's device/window without
checking ownership. No builds/tests may overlap measured batches. No normal-app
uninstall, data clear, personal database import, or global monitor/radio changes.

## Commands and CI map

Run from the intended checkout; set disk-backed output/temp paths before large
experiments. Full invocation and safety requirements remain in
[Performance baselines](baselines.md), not duplicated here.

```bash
rtk bun run test:perf
rtk bun run test:perf-tools
rtk bun run test:reliability
rtk bun run perf:web
rtk bun run perf:storage
rtk bun run perf:native
rtk bun run perf:android-interactions
```

The runners requiring explicit device, synthetic-data or binary identity
configuration must not be run with guessed values. Run relevant correctness,
typecheck/lint, native tests, and diagnostic-ledger tests for the changed path.

- [CI](../../.github/workflows/ci.yml): push/PR unit checks, cross-platform performance
  budgets and benchmark harness regressions.
- [Performance Baselines](../../.github/workflows/performance-baselines.yml): weekly
  Monday/manual, sequential production-browser/storage/reliability reports and
  Android runner compilation; **no physical-phone measurements**. It does not
  automatically run on every push. Artifacts currently retain for 90 days.
- [Native Platform CI](../../.github/workflows/native-platform-ci.yml): path-filtered
  native checks; compile/test success is not a native performance benchmark.
- [Diagnostics ledger](../release-notes/diagnostics-ledger.md): authoritative
  release markers and what they prove. Hidden/complicated production fixes need
  a privacy-safe marker and sanitizer test as required by `AGENTS.md`; do not
  infer durable saves or speed from a marker that only proves a path ran.

## Suggested skills and next-session reporting

The project-local `$mindwtr-performance-loop` skill follows this measurement,
correctness, fix, validation and handoff cycle. In this lab it is exposed through
Mindwtr's `.codex/skills/` link; its maintained source is in the private
`mindwtr-agent` repository, not the public app tree. A standalone clone can follow
this handoff and the public baseline guide without that private skill.

Use `diagnosing-bugs` for one reproducible bottleneck; `perfetto-trace-analysis`
and `android-emulator-testing` for device work; `mindwtr-design-guardrails` before
any persistence/sync/status/settings change; `sync-device-testing` for authorized
real-backend acceptance. Use `apple-design` / `ui-ux-pro-max` if a measured fix
changes interaction or layout. Follow the active session's delegation rules;
this handoff does not authorize subagents.

After each session, update this index with the new source commit, evidence link,
accepted/rejected result, exact validation and CI status, remaining limitations,
next bounded hypothesis, and restored device/window state. Keep detailed raw
measurements in a dated report rather than accumulating them here. A successful
microbenchmark, passing build, and completed platform audit are different claims.
