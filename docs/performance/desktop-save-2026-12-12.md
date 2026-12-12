# Desktop full save at 10k tasks, December 12, 2026

## Result

- **A large part of each save went to re-deciding items that had not changed.** Each capture sends the whole library to `save_data`. The native merge then compared each of the 10,000 tasks with its stored copy using the full winner rules. When revision, time and writer all tie, the last rule (`entity_tie_break_order`) serializes both copies' signatures to JSON. The merge step took 338 ms of a ~1,000 ms native save; with the fix it takes 62 ms.
- **The fix keeps an identical item as stored.** Every branch of the old rules pushes one of the two copies, so when they are equal the result is the same value. Items that differ still use the full rules.
- **A captured task became durable about 270 ms sooner.** In a matched A/B/B/A run, capture-to-durable fell from a median of **1043 ms to 777 ms**, and the save queue settled in **1142 ms instead of 1420 ms** (n = 20 per build). An A/B/B/A run alternates batches of the old build (A) and the new build (B), so slow drift on the host affects both builds equally.
- **Startup and typing are unchanged.** Warm readiness and Enter-to-row did not move.

## Setup

The baseline is `b6541ffa4`, the [startup data read](desktop-getdata-2026-12-11.md) commit. The setup matches that report: the same Linux host, 10k fixture, viewport, save-idle checks, lock file and build recipe. Evidence is in `/home/dd/.cache/mindwtr-performance-tmp/desktop-getdata-20261211/` (`sd-diag*` and `sab-*` batches).

| Build | Executable SHA-256 |
|---|---|
| Control (non-test source equal to `b6541ffa4`; built from a working tree at `77768cbe0`) | `7a2b4321ab929645b78ed782e53c25d2280db3c5b3300788d13e4713b169a50e` |
| Save timing diagnostic build (control + step timings on stderr, not shipped) | `b497357f0082ff8fee7a79ede6a3f50491e22f1726f79d3c3a706d51511f53c0` |
| Diagnostic build + fast path + hit counter (not shipped) | `f95a3da89254c4243f121e19406c451c52e41b8213835cef5531cb17b059357b` |
| Candidate (control + this change) | `370b34e7a8562b1f4364104e45453bf8cea823bcaf0b8dabffd400c169409df3` |

Control and candidate use the same web bundle (all 105 `dist` files have equal hashes); only native code differs. The committed source equals the candidate's source outside the test module.

## Where the time went

The invoke probe shows the capture's `save_data` call leaving the page about 200 ms after the key press. The page posts it within 50 ms, and the reply arrives about 1,200 ms later. The diagnostic build timed each native step of the capture save (2 runs):

| Step | Time |
|---|---:|
| Read all rows in the save transaction | 148–189 ms |
| **Merge the incoming snapshot with the stored rows** | **338 ms** |
| Append the new task, then read all rows again | 180–200 ms |
| Commit | 18–21 ms |
| Read all rows again and rewrite `data.json` (write and fsync about 140 ms) | 294–300 ms |
| Native total | 990–1,061 ms |

An fsync forces the written file onto the disk before the call returns.

With the fast path and a temporary counter, the fast path matched **10,020 of 10,020** stored items (10,000 tasks and 20 projects; the fixture has no sections, areas or people), and the merge took **62 ms** instead of 338 ms.

## Change

`merge_entity_snapshots` in `apps/desktop/src-tauri/src/storage.rs` gets one new first match arm: when the incoming item equals the stored item, keep the stored item. Every other case reaches the same rules as before, in the same order. No safety step changed:

- The save still runs in a `BEGIN IMMEDIATE` transaction.
- The revision guard and the `kept-live` and tombstone rules are unchanged.
- The commit, the `data.json` refresh with its version check, and the WAL settings are unchanged.

## Correctness

- **New guard test** `unchanged_entities_keep_stored_rows_while_changed_ones_follow_arbitration`. Identical items (plain, far-future timestamp, no revision, tombstone) stay exactly as stored. In the same snapshot, a stale incoming item loses and a newer one wins. Merging the stored data with itself returns it unchanged. The test passes on the old code too: the change does not alter any result, so no test can fail first. The proof of the speed-up is the timing above.
- **Mutant check.** A mutant is a deliberately broken copy of the code; a good test must fail on it. A fast path that matched on id alone (skipping the rules for changed items) failed the new test and at least 8 existing merge tests, including the shared core arbitration fixture.
- **Native tests.** `cargo test`: 1003 passed, 11 ignored.
- **Same saved data.** Each run's saved `data.json` was hashed after masking per-launch values: launch stamps on archived tasks, and the captured task's id, timestamps and `revBy`. The 11 runs of a batch give 11 different hashes, because each run captures its own title. All four batches gave the same set of 11 hashes, and every file held exactly one captured task.
- **Runner checks.** All 40 runner samples passed exact-once capture, independent SQLite readback, reload survival, save-idle and viewport checks.

## A/B/B/A results

The order was control, candidate, candidate, control, 10 runs per batch, n = 20 per build. The 95% interval is a bootstrap interval of the median difference: a bootstrap repeatedly resamples the data to show how stable a result is (10,000 resamples, seed 7). p90 is the value that 90% of samples are at or below.

| Metric (ms) | Control median (p90) | Candidate median (p90) | Difference | 95% interval |
|---|---:|---:|---:|---:|
| Capture durable | 1043 (1079.7) | 777.3 (816.8) | −265.7 | −291.6 to −245.1 |
| Save settled | 1420 (1571.2) | 1142 (1216.4) | −278 | −298 to −257.5 |
| Capture visible | 151.2 (200.4) | 144 (178.7) | −7.2 | −36.5 to 20.4 |
| Enter to row in DOM | 130 (151.1) | 127.5 (146.8) | −2.5 | −14.5 to 6.5 |
| Warm readiness | 696 (709.2) | 698 (719.4) | 2 | −14 to 13 |
| Reload readiness | 699.5 (729) | 703 (736.1) | 3.5 | −22 to 21 |
| First-import readiness | 4130.5 (4282.1) | 4125.5 (4277.2) | −5 | −153 to 18 |

Together with the startup data read commit, capture-to-durable went from about 1,816 ms to 777 ms at 10k on this host. The two numbers come from different control batches.

## Diagnostic line

`save_data` writes `Desktop data saved` once per app start, with `tasks` and `elapsedMs`, tagged `v1.4.0/desktop-save-unchanged-rows` (see the [ledger](../release-notes/diagnostics-ledger.md)). On a new profile the first save follows the one-time import, so it is slower.

## Limits

- One shared Linux host with a nearly full disk. Windows and macOS were not measured. The change is platform-independent Rust.
- The step timings come from 2 diagnostic runs; they locate the cost but are not a distribution. In one of the two fast-path diagnostic runs the commit took 559 ms, against 18–21 ms elsewhere, so fsync time on this disk varies a lot.

## Next

- **Two full re-reads remain in each save** (about 150 ms each): one after the append, and one for the `data.json` refresh. Each read is a check of what SQLite holds. Any shortcut needs an explicit fallback when another process wrote in between (the refresh already checks `PRAGMA data_version`).
- **The `data.json` rewrite with fsync** takes about 140 ms per save on this disk.
- **Windows regional-date wait** (`loadWindowsRegionalDate`): skipped, not rejected. This Linux host cannot measure it.
- **Calendar push subscriber**: about 10 ms per capture.
