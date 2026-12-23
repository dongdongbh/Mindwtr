# Sync local reconcile merge in slices (#853), December 22

## Result

- **The merge no longer blocks in one piece.** When a sync finds that the saved library and the library in memory differ, it merges them (`sync:reconcileMerge`). Before `1cc38e15e` that merge ran as one block on native Android. Now it runs through `runSliced` with `mergeAppDataWithStatsPass`, the way the main sync merge does.
- **Host A/B at 5,000 tasks:** the longest merge block fell from **600-665 ms to 12-17 ms**. A command sent when the merge starts waited **644-964 ms before, 40-127 ms after**.
- **The S23 was not measured.** The plan's device numbers (870-948 ms merge, 647-709 ms next tap, measured 12-06) are the only device evidence. They were not re-run.

## Setup

- Runner: `reconcile-timing.mjs` (kept in `/home/dd/scratch/w1-syncrun/evidence/`, with the raw logs). It loads the real Android bundle (`apps/android-native/scripts/build-bundle.mjs`) through `apps/android-native/scripts/sync-harness.mjs`: a fake native bridge with `node:sqlite` and a local WebDAV server on `127.0.0.1` with throwaway credentials. The bundle runs in a `node:vm` context on V8 with JIT, so absolute times are not S23 times.
- Bundles: before = `eb62621d7` (sha256 `a729cec2…d75a4`), after = `1cc38e15e` (sha256 `d944e34e…d5eaea`).
- Scenario: one device joins a 5,000-task WebDAV folder. Each round edits 250 remote tasks, completes one local task (so the idle snapshot cannot be reused), starts a sync, completes a second task when `sync:storeSnapshot` starts, and a third when `sync:reconcileMerge` starts. Every round logged `Sync local reconcile` with `reconcile=merged`.
- Order A/B/B/A, 3 rounds per batch, 12 rounds in all, on the shared Linux host (load average 2-5).

## Numbers

| Batch | Longest merge block (ms) | Merge blocks | Command at merge start (ms) | Reconcile wall time (ms) |
|---|---:|---:|---:|---:|
| before A1 | 658, 665, 640 | 1 | 964, 731, 683 | 941, 948, 921 |
| after B1 | 13, 15, 12 | 62-69 | 127, 51, 40 | 1078, 937, 906 |
| after B2 | 17, 16, 14 | 62-67 | 124, 49, 44 | 1035, 978, 938 |
| before A2 | 625, 612, 600 | 1 | 736, 664, 644 | 911, 898, 884 |

The reconcile wall time stays about the same: slicing moves the work between commands; it does not remove it. The cycle's `longestSliceMs` stayed at 49-52 ms in both builds; that slice is elsewhere in the cycle.

## Not changed

- **`sync:readPersisted`:** about 150 ms on this host: `sqlite:readRows` about 103 ms and `sqlite:decodeTasks` about 40 ms. The row read runs inside the adapter's epoch check, which proves that no other writer changed the database during the read. Splitting it would change that check, so it was not done. Slicing only the decode would save about 40 of the 150 ms and needs a slicer passed into `SqliteAdapter.getData`.
- **Upload serialize (`sync:serialize`, 13-16 ms here, about 80 ms on the S23):** one native `JSON.stringify` call. It cannot be split without a hand-written serializer, so it was not done.

## Next step

Measure on the S23 with `apps/android-native/scripts/measure-merge-device.mjs` and an edit during `sync:storeSnapshot`; compare `Sync local reconcile` `durationMs` (before) with the merge slices in `Sync cycle ran in slices` (after).
