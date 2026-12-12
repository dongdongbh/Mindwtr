# Native iOS boot read at 5,000 tasks, 2026-12-11 (REJECTED)

Follow-up to the [native Android boot read](native-android-boot-read-2026-11-28.md). The 11-08 iOS Time Profiler
([native iOS cold start](native-ios-startup-2026-11-08.md)) charged about 200 ms to the Swift SQL bridge at 5k, and 72% of the
row cells were NULL. That profile is out of date: commit `1bd5f0d42` (11-10) rewrote the Swift writer to write JSON bytes
directly.

## Result

**Rejected by dd on 2026-12-11.** The tried change gives the native iOS host Android's `sqlAllArrays` read. It saves about
2 ms of a 5k boot read on the M4, well under 1% of the 853 ms cold start measured on 11-11. That gain does not pay for
the extra Swift path. The change was reverted; main is unchanged.

**Where the patch lives.** `/home/dd/.cache/mindwtr-performance-tmp/ios-bootread-20261211/ios-sqlallarrays-candidate.patch`
(sha256 `067736063115c05d852aeb272fa2a69d5e0ead30cc2122405fe6b68a77adb8a4`), against `869d889d6`. It holds the Swift
change, both Swift tests, the bundle log line and its Bun test, and the ledger entry. Logs, the Mac bench program and the
harness scripts are in `evidence/` next to it.

**No candidate run on the phone.** The phone was on Wi-Fi from 03:32 to 06:03, and the timing harness requires the cable.
When it came back, only the base build was measured, for the [cold start breakdown](native-ios-cold-start-2026-12-11.md).
There the boot SQL reads cost 64 ms on the phone (median of 8; 53 reads, 29 ms of it in Swift), about 4 times the M4's
15.8 ms. Scaled the same way, the array reply would save about 8 ms, still about 1% of a cold start.

**Host evidence bounds the gain to a few milliseconds.** JIT (just-in-time compiling) turns hot JavaScript into machine
code; iOS does not allow it for app-owned JavaScriptCore. On the M4, with JavaScriptCore running without JIT, one
5k boot read costs 15.8 ms with the object reply and 13.7 ms with the array reply (median, n = 24 fresh processes each). At 1k
it is 4.0 vs 3.7 ms. The 5k Inbox first content was 853 ms on 11-11, so the saving is well under 1% of a cold start. An
A/B (alternating starts of the old and new build) of 16 cold starts per build cannot see it. Almost all of the saving is
on the Swift side: the writer (9.25 vs 8.34 ms) and the string copy into JavaScriptCore (1.52 vs 0.20 ms).

**The sign on the phone is not proven.** The JavaScript side alone is not faster with arrays. Bun's JavaScriptCore without
JIT takes 19.4 ms to parse and build array rows vs 13.1 ms to parse objects at 5k. On the Mac, in a fresh process, it is
4.98 vs 4.83 ms at 5k and 1.70 vs 1.28 ms at 1k, slightly slower for arrays. Only when the same process repeats the read is
the Mac faster for arrays (about 4.6 vs 5.1 ms). The phone runs iOS 17.5.1, whose JavaScriptCore is older than both.

## The change that was tried

`SQLiteBridge.execute` (Swift) gained an `arrays` flag. With it, the reply is one JSON array: first every column name in
statement order (repeated names kept), then one array of values per row. The values are written by the same code as the
object reply. A read with no rows still names its columns (`[["id","title"]]`); a statement with no columns gives `[[]]`.

`CoreHost.swift` registered `sqlAllArrays` through `ordinaryGuardedSQL`, the same guard path as `sqlAll`. The bundle
(`host-entry.ts`) already uses `sqlAllArrays` when the host has it, so native iOS took Android's read path.

One log line, `v1.4.0/ios-sql-array-rows`, reported how many array replies the core host sent before activation finished.
Both were reverted with the rest.

## Correctness

The tests below are in the saved patch only; they left the tree with the revert.

- **Android corpus.** The corpus is a frozen file of 10 SQL reads and the Android replies to them
  (`apps/android-native/bundle/host-sql-rows.corpus.json`). `SQLiteBridgeArrayRowsTests` rebuilds the Android corpus table in Swift from the corpus's own first
  reply (SQLite `json_each`, so integers above 2^53 stay exact). For each of the 10 corpus reads it builds rows from the
  Swift array reply and compares them with the Swift object reply, through JavaScriptCore (key order, values, `-0`). It also
  compares both Swift replies with the Android replies as JavaScript values. 8 of 10 reads match Android exactly.
- **Two reads differ from Android. Both differences come from code this change does not touch.**
  - Read 8 is `SELECT ? AS a, ? AS b, ? AS c` with parameters `[null, true, 3.5]`. The Android corpus row is
    `{"a":null,"b":1,"c":"3.5"}`: `c` is the string `"3.5"`. The iOS row is `{"a":null,"b":1,"c":3.5}`: `c` is a number.
    The cause is parameter binding. Android's `SqliteBridge.bind` handles `Boolean`, `Int`, `Long` and `Double`, and
    binds anything else as text. The corpus was recorded in a JVM unit test that uses Maven `org.json:json:20240303`, which
    parses `3.5` as a `BigDecimal`, so it was bound as text. iOS `SQLiteBridge.execute` binds every `NSNumber` with
    `sqlite3_bind_double` (line 266 on `869d889d6`).
  - Read 9 selects `-0.0, 1e300, 0.1, -9223372036854775808, x'00', '', NULL`. Android writes the BLOB `x'00'` as `null`
    (`COLUMN_NULL, COLUMN_BLOB -> "null"`). iOS refuses the whole read with `Unsupported SQLite column` (line 295 on
    `869d889d6`).
  - **Evidence that both predate the change.** The diff changes neither the binding code nor the cell writer, and both
    replies share them. The test also runs every read through the old object reply, the path `sqlAll` uses. The object
    reply gives the same number `3.5` and the same refusal as the array reply. On `869d889d6`, the existing test
    `SQLiteBridgeRowJSONTests.testEmptyResultsInvalidTextAndInfiniteRealsKeepTheirContract` already asserts that
    `SELECT X'00' AS blob` throws.
- **Text bytes differ, values do not.** Kotlin writes `/` as `\/` and reals like `1.0E300`; Swift writes `/` and `1e+300`.
  So "byte-equal to the corpus" cannot hold; the test compares parsed values.
- **Mutants.** All 3 were caught: columns in reverse order (18 failures), values shifted by one column (15), and the
  deduplicated object header used for array rows (19). The test never ran red for the right reason before the change; it
  was written with the change.
- **Bundle.** `host-sql-arrays-boot.test.ts` (Bun, which runs JavaScriptCore) boots the bundle twice on one database and
  gets the same store with object replies and array replies. A new case checks the iOS log line and that iOS reads never
  call `sqlAll`. It fails without the line.
- **Same store on iOS.** `SQLiteArrayRowsHostTests` boots the real Swift host with the real bundle twice on copies of one
  seeded library: once with `sqlAllArrays`, once with it deleted, so the bundle falls back to `sqlAll`. The library has
  36 tasks with every status, empty and Unicode text (U+2028, emoji, `</b>`), a project, area and section, recurrence,
  `orderNum = -0`, and `pushCount = 9007199254740993` (above 2^53). On the array run, a wrapper also calls `sqlAll` for
  every array read and compares the two row sets. It then compares the Inbox, six menu reads and all 36 editor models
  from both runs. Result: 0 row mismatches, no direct `sqlAll` call on the array run, all reads equal. The first run
  differed only in the UUID at the start of each `revision` string; the rest of `revision` was equal. The test now
  ignores that UUID and compares everything else. I did not trace where the UUID comes from.
- **The host test catches broken arrays.** A mutant is a small deliberate bug put into the code to check that a test
  fails. The same 3 mutants each make the host test fail: reversed columns and the deduplicated header break the JSON
  parse at boot, and shifted values make a later SQL statement fail. A fourth, quiet mutant keeps the JSON valid and the
  boot alive: the array reply changes the text `"Plain` to `"Plain!`. The test caught it too: the row check counted 1
  mismatch, and 12 editor reads differed. 4 of 4 caught.

## Host measurements

Fixture `mixed-v1-5000` (sha256 `099f2950…25d5`) and `mixed-v1-1000` (`e36f090e…e1b3`), read as the boot does: pages of
1,000 rows, `SELECT rowid as _rowid, * FROM tasks WHERE rowid > ? ORDER BY rowid LIMIT 1000`.

**M4 Mac mini, macOS 27.0, system JavaScriptCore, no JIT.** A small program (`bench/Sources/Bench/main.swift`) holds a copy
of the Swift writer and registers it as a JavaScriptCore block, so the reply crosses the same Swift-to-JS string bridge. The
JIT state was checked: a 20-million-step loop took about 200 ms in the program in every mode, the system `jsc` took 30 ms
with JIT and 185 ms without. One boot read per fresh process, objects and arrays interleaved, n = 24 each (median / p90, ms):

| Library | Reply | Total | Swift writer | String bridge | JS parse and rows | Reply size |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 5k | objects | 15.79 / 15.95 | 9.25 | 1.52 | 4.83 | 5.52 MB |
| 5k | arrays | **13.66** / 13.88 | 8.34 | 0.20 | 4.98 | 1.79 MB |
| 1k | objects | 4.04 / 4.14 | 2.16 | 0.50 | 1.28 | 1.10 MB |
| 1k | arrays | **3.73** / 3.82 | 1.90 | 0.05 | 1.70 | 0.36 MB |

Most of the Swift writer's time is SQLite stepping and reading cells, which both replies pay. The array reply mainly saves
the copy of the larger string into JavaScriptCore.

**Linux, Bun 1.4.4 JavaScriptCore.** The same five 5k pages, JS side only, median of 21 rounds: object parse 13.1 ms; array
parse 10.4 ms plus row building 9 ms, 19.4 ms in all. With JIT on, 10.6 vs 9.7 ms.

## Phone builds

Signed marker builds of base `869d889d6` and of the candidate were made, each with one extra marker `perf.sqlread`
(JS time in SQL reads, Swift time in the read blocks, reply bytes and calls). App binary sha256: base `aa975897…5a74`,
candidate `6d3d6db3…eacb`. The base build stays useful for the cold-start breakdown that follows this work.

## Limits

- No phone measurement. The host numbers bound the size of the effect, not its sign on iOS 17.5.1.
- The Mac program copies the Swift writer; it is not the shipped host. It forces no garbage collection inside a boot.
- **Full Swift suite on the candidate: 3,929 tests, 26 failed; 2 are real and predate the change.**
  - 24 `NativeFileSyncBindingTests` could not run in my setup: my script did not set
    `MINDWTR_FILE_SYNC_APP_BINDING_EVIDENCE_ROOT`. Rerun with it set, all 24 pass on the candidate and on a clean
    `869d889d6` checkout.
  - 2 fail on both trees, with the variable set: `NativeAttachmentFileJobsTests.testCrossLibraryAndSymlinkInitializationRefuse`
    and `NativeForegroundCleanupTests.testActualEditorSidecarAndPhysicalJournalRefuseBeforeCallbackIO` ("Sync is busy").

## Next

- See the [cold start breakdown](native-ios-cold-start-2026-12-11.md). The boot SQL reads are about 64 ms of the phone's cold start.
- The 2 suite failures above predate this experiment and are not fixed here.
