# Desktop startup data read at 10k tasks, December 11, 2026

## Result

- **The startup data read spent most of its time looking up column names.** The desktop reads all tasks from SQLite with one `get_data` call. For each field of each task, the old code asked SQLite for the column by name. rusqlite (the Rust SQLite library) finds a name by checking every column name in order, so one task row cost 1,225 name checks (49 fields read by name from 49 columns).
- **The fix finds each column's position once per query.** The snapshot read reuses those positions for all rows. Other callers find them once per row instead of once per field. The data read is unchanged.
- **Warm start at 10,000 tasks got about 370 ms faster.** In a matched A/B/B/A run, warm readiness fell from a median of **1069 ms to 701.5 ms** (n = 20 per build). An A/B/B/A run alternates batches of the old build (A) and the new build (B), so slow drift on the host affects both builds equally.
- **Saves got faster too, because each save reads the tasks.** A captured task became durable in SQLite **754 ms sooner** (1816 → 1062 ms), and the save queue settled **1133 ms sooner** (2572 → 1439 ms). Enter-to-row time did not change.

## Setup

The baseline is `77768cbe0`. The setup matches [desktop capture at 10k tasks](desktop-capture-2026-12-11.md): the same Linux host, 10k fixture (`mixed-v1-10000-c5d46363f404ddd5`), 1200×800 viewport at scale 2, save-idle checks, lock file and build recipe. Evidence is in `/home/dd/.cache/mindwtr-performance-tmp/desktop-getdata-20261211/`.

| Build | Executable SHA-256 |
|---|---|
| Control (`77768cbe0`) | `ab832022df056487a72fa1df2813f9035f80a58036ff09babcef040a573c0954` |
| Timing diagnostic build (control + step timings on stderr, not shipped) | `f28611741f96308211ee19dd847733518ee29b7dd0743843d796e68d16c67db2` |
| Candidate (control + this change) | `7a2b4321ab929645b78ed782e53c25d2280db3c5b3300788d13e4713b169a50e` |

Control and candidate use the same web bundle: all 105 `dist` files have equal hashes. Only native code differs. The committed source equals the candidate's source outside the test module.

Two instruments were used:

- **The runner** (`scripts/performance/native-desktop.mjs`, 10 runs per batch) measures warm readiness, reload readiness, capture, durable save and settle, with its correctness checks.
- **The reload probe** (`scripts/reload-probe.mjs` in the evidence directory, not in the repo) refreshes the WebView in a running app and records every startup mark. Each batch has 2 fresh launches with 5 reloads each. Reloads from the same launch are not independent. After each reload, the probe also times three in-page `get_data` calls, two `read_data_json` calls and two `get_data_path_cmd` calls. These in-page calls are also not independent.

## Where the time went

**Step 1: the page is not the cost.** In-page timings on the control build, medians over 20 reloads (60 `get_data` calls and 40 `read_data_json` calls):

| Call | Reply size | Round trip |
|---|---:|---:|
| `get_data` (SQLite read) | 3,070,506 bytes | 587 ms |
| `read_data_json` (the same bytes from `data.json`) | 3,070,506 bytes | 84 ms |
| `get_data_path_cmd` (tiny reply) | 12 bytes | under 1 ms |

`JSON.parse` of the reply took about 18 ms. So moving and parsing 3 MB costs at most about 85 ms, and about 500 ms was inside the native read.

**Step 2: the native read is not SQLite stepping.** The timing diagnostic build printed each step of the native read (15 warm reads in one launch; the first read of that launch was the one-time import and is left out):

| Step | Time |
|---|---:|
| Open and check the database | about 1 ms |
| Step through all 10,000 task rows without reading fields | about 12 ms |
| Convert the 10,000 task rows to JSON values (`row_to_task_value`) | **about 455 ms** |
| Serialize the reply | about 8 ms |

Converting one row reads 49 fields by name. rusqlite's `column_index` compares the name with each column name in turn, so each row made 1,225 SQLite column-name calls, about 12 million for 10,000 rows. The same conversion runs in every save (`read_sqlite_data` inside the save transaction), so it was also a large part of the durable save time in the [capture report](desktop-capture-2026-12-11.md). It does not explain why the September binary got slower on this host.

## Change

`apps/desktop/src-tauri/src/storage.rs`:

- `ColumnPositions` maps each column name of a statement to its position. A duplicate name keeps its first position, as rusqlite does.
- `PositionedRow::get` reads by position. A name that is not in the map falls back to rusqlite's own lookup, so a case-insensitive match and the "missing column" error behave as before.
- `task_value_from_row` holds the old `row_to_task_value` body unchanged. `row_to_task_value` now builds the positions once per row. The snapshot read builds them once, at the first row of the query.

Project, section, area and person rows still use the by-name lookup. They are few at 10k tasks.

## Correctness

- **Guard test** `snapshot_task_rows_map_like_single_row_reads`. It writes a full row, a minimal row, and a row with values of the wrong type in fields that tolerate errors. Then it checks four things:
  - the snapshot read equals a single-row read for every task;
  - fields with a wrong type are left out;
  - a narrowed `SELECT` maps only the columns it has;
  - uppercase aliases still match, and a missing required column still fails with `InvalidColumnName`.

  The test passed on the old code before the change.
- **Mutant checks.** Shifting every position by one failed the test. Removing the case-insensitive fallback also failed it. A mutant is a deliberately broken copy of the code; a good test must fail on it.
- **Native tests.** `cargo test`: 1002 passed, 11 ignored. Existing mapper tests (`rust_task_mapper_matches_core_schema_fixture`, `show_future_recurrence_round_trips_as_true_or_absent`, `completed_at_reads_absent_unless_done_or_archived`) pass.
- **Same data on the device.** After every reload, the probe hashed the tasks that `get_data` returned. A startup step archives 2,000 done tasks and stamps them with the launch time and the profile's device id. So the hash masks `archivedAt`, `updatedAt` and `revBy` on archived tasks only. The masked hash was `c1bf47b3…` in all 20 control reloads and all 20 candidate reloads. Two control launches differ from each other in exactly the same fields.
- All 40 runner samples passed the save-idle, exact-once, SQLite readback, reload and viewport checks.

## A/B/B/A results

The order was control, candidate, candidate, control. The 95% interval is a bootstrap interval of the median difference: a bootstrap repeatedly resamples the data to show how stable a result is (10,000 resamples, seed 7). p90 is the value that 90% of samples are at or below.

**Runner, 10 runs per batch, n = 20 per build (ms):**

| Metric | Control median (p90) | Candidate median (p90) | Difference | 95% interval |
|---|---:|---:|---:|---:|
| Warm readiness | 1069 (1092.8) | 701.5 (710.6) | −367.5 | −375 to −361.5 |
| Warm `local_data_ready` | 973.5 (990.6) | 599.5 (611.5) | −374 | −382 to −367 |
| Reload readiness | 1090 (1126.2) | 717 (764.3) | −373 | −388.5 to −351.5 |
| First-import readiness | 4148 (4281.7) | 4127 (4276) | −21 | −76 to 5.5 |
| Enter to row in DOM | 131.5 (142.2) | 131.5 (146.8) | 0 | −9 to 9 |
| Capture visible | 142.3 (190.9) | 139.7 (179.9) | −2.7 | −17 to 14.2 |
| Capture durable | 1816 (1858.5) | 1061.8 (1093.9) | −754.2 | −769.7 to −728.2 |
| Save settled | 2571.5 (2667.4) | 1439 (1467.5) | −1132.5 | −1160.5 to −1111 |

**Reload probe, n = 20 reloads per build (ms):**

| Phase | Control median (p90) | Candidate median (p90) | Difference | 95% interval |
|---|---:|---:|---:|---:|
| `interactive_ready` | 1067.5 (1088.4) | 681 (711.2) | −386.5 | −402 to −361 |
| `storage_adapter_ready` to `shell_ready` | 96 (105.7) | 96.5 (100) | 0.5 | −2.5 to 3 |
| `shell_ready` to `local_data_ready` | 749.5 (770.2) | 371 (411.7) | −378.5 | −390 to −365.5 |
| `local_data_ready` to `interactive_ready` | 95 (110.1) | 99 (108.6) | 4 | 1.5 to 6 |
| In-page `get_data` (n = 60) | 587 (620) | 197.5 (235) | −389.5 | −392 to −379 |
| In-page `read_data_json` (n = 40) | 84 (87.1) | 82 (85) | −2 | −3.5 to 0 |

On the first launch the app imports `data.json` into SQLite. There, local data arrived sooner (median `local_data_ready` 3100 → 2326 ms, n = 20 per build), but first-import readiness did not change. The cause is not known.

## Diagnostic line

`get_data` writes `Desktop data read` once per app start, with `tasks` and `elapsedMs`, tagged `v1.4.0/desktop-data-read-columns` (see the [ledger](../release-notes/diagnostics-ledger.md)). On a new profile the first read includes the one-time import, about 1.55 s on this host.

## Limits

- One shared Linux host (WebKitGTK 2.54.2, 97% full disk). Windows and macOS were not measured. The change is platform-independent Rust.
- The reload probe and in-page samples are not independent within a launch.
- `local_data_ready` to `interactive_ready` grew by about 4 ms. The interval excludes zero, but the change is small next to the 378 ms gain. The cause is not known.

## Next

- **The save path is the largest remaining lead.** A save still reads every task in its transaction and then rewrites `data.json` from SQLite. Save settled is still 1439 ms at 10k.
- **About 200 ms of `get_data` remains.** About 85 ms is the floor for moving and parsing 3 MB (the `read_data_json` time). The other ~110 ms is native and not yet split. Project and other row conversion and SQLite stepping are guesses to check first.
- **Windows regional-date wait** (`loadWindowsRegionalDate` in `main.tsx`) is a serial wait before the App import on Windows. It cannot be measured on this Linux host.
- **Calendar push subscriber** diffs every task on each change even with push off (about 10 ms per capture).
