# Desktop capture at 10k tasks, December 11, 2026

## Result

- **The slow capture tail did not reproduce.** In September, some captures took about 300 ms from Enter to the new row. Here, 0 of 85 measured captures did, across three binaries.
- **One change is accepted.** The Inbox processing hook now reads the store's token statistics instead of scanning all tasks four more times on every task change. An A/B/B/A run alternates batches of the old build (A) and the new build (B), so slow drift on the host affects both builds equally. In that run, Enter-to-row fell from a median of **145 ms to 131 ms** (n = 20 per build).
- **Save and durable readback did not change.** They are about twice as slow as in September. The September binary is equally slow on this host today, so the slowdown is not in the app. This session did not find which host factor causes it. Candidates are the newer kernel (7.2.11 vs 7.1.11) and a 97% full disk.

dd approved the commit on 2026-12-11.

## Setup

- Source: `main` at `2317159ca`, worktree `/home/dd/worktrees/Mindwtr/perf-desktop-20261211`.
- Evidence: `/home/dd/.cache/mindwtr-performance-tmp/desktop-20261211/`.
- Runner: `scripts/performance/native-desktop.mjs`. Its only changes since the September source (`e282fa6e1`) are removed comments (`86d153093`); `git diff` on the five `native-*.mjs` files shows no other change.
- Builds: release Tauri Benchmark product, `VITE_STARTUP_PROFILING=1`, hidden source maps. Both builds have the same `bun.lock` and `Cargo.lock` hashes and the same tool versions (bun 1.3.3, node 22.23.4, rustc 1.91.1, webkit2gtk-4.1 2.54.2).

| Build | Executable SHA-256 |
|---|---|
| Control (`2317159ca`) | `44a08cdbb2ecc4abfeeccae32350a326fba20ed0801ffe053c2fa408ec844470` |
| Candidate (control + this change) | `a4c6db4f088db7fe0773dd86b0e43f288e52ec562f6c7eb11da696c89f59e661` |
| September reference (`builds/invoke-probe` of the 2026-09-13 report) | `e663e22d45b7ffbeaaeadde0fad14ad0a07a85584399840a6d4021dfb35cc87a` |

Each archive under `builds/` keeps the executable, `dist/` with maps, `build.json` (file hashes, lockfile hashes, versions) and `source.patch`.

Every run used a fresh portable profile and the `mixed-v1-10000-c5d46363f404ddd5` fixture: 10,000 synthetic tasks, 20 projects, sync off. The viewport was 1200 x 800 at scale 2, set only on the owned Benchmark window. The save-idle mode was on. Each batch started with one warm-up: a full run that is checked but left out of the numbers. Every batch held `/home/dd/scratch/gates.lock`, so no build or test that uses that lock could run during it. Host load, pressure and temperature are kept in each batch's `host-before.json` and `host-after.json`.

## Correctness

All 85 measured runs and all 11 warm-ups (11 batches) passed these checks:

- The capture was saved exactly once.
- An independent read-only SQLite reader found the exact captured row.
- The save queue was idle before and after the capture.
- The capture survived a WebView reload.
- The viewport did not change during the run.

The runner checked the binary hash before and after each batch. The final lab check found the session unlocked, the display outputs unchanged, and no Benchmark window or driver process left running (`final-lab-state.json`).

## Control numbers

These runs used the render probe and the invoke-completion probe. They did not use JSC sampling. Times are in ms after Enter. The p90 is the value that 90% of runs stay under.

| Metric | Control, n = 30 | September binary, n = 20 |
|---|---|---|
| Enter to row in DOM | median 146.5, p90 168.5 (130–173) | 149.0, p90 161.9 |
| Automation-visible capture | 162.3, p90 198.5 | 159.6, p90 199.7 |
| `save_data` invoke entry | 195.0 (177–226) | 196.5 |
| Synchronous dispatch | 50.0 | 46.0 |
| Invoke settlement | 2567.5, p90 2656.2 (max 3502) | 2612.5 |
| Independent SQLite readback | 1812.5, p90 1870.8 | 1838.3 |

With fewer than 30 runs, a p90 only describes these runs. No p90 here is a release threshold.

One slow run is kept, not dropped. The sampled smoke run (`smoke-sampled`) had a readback of 4083 ms and a settlement of 5336 ms. One control run settled at 3502 ms.

**Second control: readiness at 10k.** The runner has no true cold start on an existing database, so two boundaries are reported:

- First launch, including the JSON-to-SQLite import, to canonical interactive readiness: median **4262 ms** (p90 4392, n = 30).
- WebView reload in a warm process to interactive readiness: median **1125 ms** (p90 1155). The September binary reaches it in **1046 ms** in two batches that bracket the A/B run. Most of the gap is before `local_data_ready` (1033 vs 944.5 ms).

## Attribution

**The September tail is consistent with a race against the save timer, but this was not tested.** No slow capture happened today, so nothing could test it. Core flushes a capture save 120 ms after Enter (`SAVE_FLUSH_DELAY_MS`). Save preparation and the 50 ms dispatch then block the page. A row that has not committed by then would wait behind that work.

The evidence that fits this: in all 85 runs, the row reached the DOM before the invoke started. Invoke entry stayed near 195 ms in both builds. With the control, it started about 48 ms after the row appeared. With the candidate, the gap grew to 71 ms, because the row came sooner while the timer did not move. The sampled window from Enter to the row has **0 storage-adapter or watcher samples**. The September gap of 31–68 ms between invoke return and row is still not attributed, because it never occurred here.

**What fills the Enter-to-row window.** JSC sampling records the JavaScript stack of the WebView every 1 ms. Over eight measured sampled control captures (warm-ups excluded) there were about 132 samples per capture. Counts include every stack that contains the item, so they overlap and do not add up:

| Stack contains | Samples per capture |
|---|---:|
| React synchronous render | 82 |
| Virtualizer `flushSync` and element measurement | 32 |
| `addTasks` (store write, sync subscribers) | 29 |
| Inbox processing controller | 26 |
| of which: Inbox token suggestions (`useInboxProcessingState`) | 18 |
| Calendar push store subscriber | 10.5 |
| Store derived state | 10.5 |

The suggestion hook ran `getRecentTaskTokens` and `getFrequentTaskTokens` for both contexts and tags. Each call parsed the timestamp of every task with tokens. The store already holds the same statistics for the same task list. This was the largest app-owned item, but it is not dominant: about 14% of the window.

**Settlement after return stays unsplit.** It is about 2.3 s and covers the native transaction, the `data.json` recovery copy and the canonical response. No per-phase native timing exists in the app. The only split timing is the ignored isolated test `profile_large_snapshot_save`, which was not run. Do not assign this time to SQL.

## Change

- `packages/core/src/task-token-usage.ts`: adds `getRecentTaskTokensFromUsage`, which sorts a copy. `getRecentTaskTokens` now calls it, so its output is unchanged.
- `apps/desktop/src/components/views/inbox/useInboxProcessingState.ts`: when the `tasks` prop is the store's `tasks` array, suggestions come from `getDerivedState().contextTokenUsage` and `.tagTokenUsage`. The derived cache is keyed on that same array. Any other list falls back to one `collectTaskTokenUsage` pass per token kind.
- New test `useInboxProcessingState.test.tsx`. Before the change, it read `updatedAt` 60 times for 15 eligible tasks. After the change, it reads it 0 times. The output equals the old functions on both paths. The test covers duplicates, ties, an invalid date, a deleted task and wrong-prefix tokens. It also checks that the store's usage arrays keep their order.

No diagnostic line was added. The change only alters how the screen computes values it already shows, and the output is identical. It does not touch saves, sync or storage. The September change of the same kind did add a line (`v1.3.0/derived-token-timestamps`), so this choice is open for dd to reverse.

Checks passed: the red test, then the focused tests (110), all desktop tests (4419 passed, 3 skipped), all core tests (16322 passed), `test:perf`, desktop and core `tsc --noEmit`, ESLint on the changed files, and `check_comments.py` on the changed files.

## A/B/B/A

The batches ran in order `ab-a1` (control), `ab-b1`, `ab-b2` (candidate), `ab-a2` (control). Each had 10 measured runs and identical probes. The interval column is a bootstrap: it resamples the runs 10,000 times to show how much the median difference could move. It treats all 20 runs of a build as one pool and ignores batch-to-batch drift, so it only describes these runs.

| Metric, ms | Control median (p90) | Candidate median (p90) | Difference (95% bootstrap interval) |
|---|---|---|---|
| Enter to row in DOM | 145.0 (162.2) | 131.0 (146.2) | −14.0 (−23.5 to −2.0) |
| Automation-visible capture | 159.4 (189.2) | 154.7 (191.6) | −4.7 (−28.8 to 19.2) |
| SQLite readback | 1812.5 (1850.7) | 1810.5 (1838.5) | −2.0 (−32.7 to 15.8) |
| Invoke settlement | 2573.0 | 2568.5 | −4.5 (−36.5 to 18.0) |

Compare the −14 ms with the spread of the same control binary. Its three batch medians for Enter-to-row were 143, 147.5 and 155 ms (`ab-a1`, `ab-a2`, `control-invoke-a`), a 12 ms spread. Both candidate batch medians (125.5 and 134 ms) were below all three.

The firm result is the removed work. A separate sampled candidate batch (5 measured runs, not part of the timing comparison) had **0** suggestion samples, down from 18. The controller fell from 26 to 9 samples. The derived-state cost stayed at about 11, so the work was removed, not moved elsewhere.

**Limits:**

- This is one Linux host with 20 runs per build.
- The automation-visible metric includes WebDriver polling and shows no clear change.
- The gain is about 14 ms of about 145 ms.
- Not run: the mobile, mcp-server and cloud test suites, `profile_large_snapshot_save`, and any native sampling.

## Next bounded hypothesis

The warm WebView reload reaches canonical data about 80–90 ms later than the September binary, on the same host and fixture. Look at `local_data_ready`: compare a sampled reload on both binaries before changing anything.

Smaller items:

- The always-on calendar push subscriber diffs all tasks on every change, even with push off. It costs about 10 ms per capture.
- The native settlement needs per-phase timing before any save-path change.
