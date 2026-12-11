# Desktop warm reload at 10k tasks, December 11, 2026

## Result

- **A warm reload got about 80 ms slower after September.** A warm reload is a WebView refresh in a running app with an existing database. Main took 1125 ms to reach canonical interactive readiness; the September binary took 1046 ms.
- **The cause is one serial wait added with app lock** (`6d3559334`, #1472). Startup awaited the `get_app_lock_state` call (median 66 ms) before it started loading the App chunk (59 ms).
- **The fix loads both at the same time.** Render still waits for both. In a matched A/B/B/A run, warm readiness fell from a median of **1123.5 ms to 1067 ms** (n = 20 per build). An A/B/B/A run alternates batches of the old build (A) and the new build (B), so slow drift on the host affects both builds equally.

dd approved the commit on 2026-12-11.

## Setup

The baseline is `2317159ca`. The control and candidate builds were not rebased onto `9bfeba023`, the Inbox suggestions commit. That commit does not touch the three files changed here. It only changes Inbox rendering, which the default Agenda reload never shows. The setup matches [desktop capture at 10k tasks](desktop-capture-2026-12-11.md): the same host, fixture, viewport, save-idle checks, lock file and build recipe. Evidence is in `/home/dd/.cache/mindwtr-performance-tmp/desktop-20261211/reload/` and in the `rab-*` batches.

| Build | Executable SHA-256 |
|---|---|
| Control (`2317159ca`) | `44a08cdbb2ecc4abfeeccae32350a326fba20ed0801ffe053c2fa408ec844470` |
| September reference | `e663e22d45b7ffbeaaeadde0fad14ad0a07a85584399840a6d4021dfb35cc87a` |
| Marked diagnostic build (control + `performance.mark` around each await, not shipped) | `e3512618a57228f681f0baaa44ae36b07986c9af5e0f9a19562bdd9cd986dee0` |
| Candidate (control + this change) | `83e2c256dc902f62760d1844fd55692520b31f6a813d3e81700aa5dfe9ef6937` |

A separate reload probe (`scripts/reload-probe.mjs` in the evidence directory, not in the repo) gave the phase split. Each batch has 3 fresh launches. Each launch has 5 warm reloads, so a batch has 15 reloads. Reloads from the same launch are not independent. The probe records every startup mark after each reload. It checks the isolated profile, the Benchmark product name, the viewport, an idle save queue and the 10,000-task count.

## Which phase grew

Medians in ms, from interleaved batches in the order September, main, main, September:

| Phase | September binary (30 reloads) | Main (30 reloads) |
|---|---:|---:|
| `bootstrap` to `storage_adapter_ready` | 5 | 4–5 |
| `storage_adapter_ready` to `shell_ready` | 94–96 | 154–155 |
| `shell_ready` to `local_data_ready` | 729–730 | 742–745 |
| `local_data_ready` to `interactive_ready` | 91–93 | 93–95 |

JSC sampling records the JavaScript stack every 1 ms. Over sampled reloads, main ran *less* JavaScript than September (219 vs 236 samples per reload). So the extra time was waiting, not computing.

The marked diagnostic build split the grown phase (15 reloads, medians):

| Step | ms |
|---|---:|
| Restoring fullscreen and zoom | 0 |
| Awaiting `loadAppLockState()` | 66 |
| Importing `App.tsx` | 59 |
| Calling `render` | 1 |
| Waiting for the next frame (`shell_ready`) | 27 |

The native command does almost nothing on a reload: `init` runs once per process. The 66 ms is round-trip latency in early startup. This session did not split it further.

About 13 ms of growth in `shell_ready` to `local_data_ready` is still not attributed.

## Change

- `apps/desktop/src/lib/app-lock.ts`: adds `loadWithAppLockState(load)`. It starts `load()` and `loadAppLockState()` together and resolves only after both finish. `loadAppLockState` keeps its fail-closed catch.
- `apps/desktop/src/main.tsx`: the main window loads `App.tsx` through `loadWithAppLockState`. Render still happens only after the lock state is applied. The Quick Add window path is unchanged.
- `apps/desktop/src/lib/app-lock.test.ts`: three new tests.
  - The app module load starts before the lock-state reply arrives, and the result is not returned until the lock state is applied.
  - A failed lock-state read still returns the app locked.
  - A failed module load rejects.

Before writing the concurrent form, I checked the App import graph for module-load reads of lock state. Every reader runs at call time, after render: `desktop-widget-sync.ts`, `notification-service.tsx`, `QuickAddModal.tsx` and `AppLockGate.tsx`. So no module sees the default unlocked state before the real one is applied.

**Test history:**

- With the helper written serially (today's behavior), the ordering test failed: the module load was not called before the lock state arrived.
- With the concurrent helper, all 14 app-lock tests passed.
- A mutant that stopped awaiting the lock state failed the security check. The returned app had `enabled: false` instead of locked.

App lock cannot be turned on in Linux builds (`SUPPORTED` is Windows and macOS only). So the locked startup path has unit-test cover only. It was not run in a native locked reload.

No new diagnostic line was added. The existing `Startup screen ready` line (`v1.3.0/startup-readiness`) already logs the elapsed time. The `App lock engaged` startup line (`v1.3.8/desktop-app-lock`) still fires.

Checks passed:

- all desktop tests (4420 passed, 3 skipped)
- the desktop `tsc --noEmit`
- ESLint and `check_comments.py` on the changed files
- `git diff --check`

Not run:

- the core, mobile and e2e suites
- Windows and macOS builds

## A/B/B/A

This comparison used the documented runner (`native-desktop.mjs`, render and invoke probes, 10 measured runs per batch) in the order `rab-a1`, `rab-b1`, `rab-b2`, `rab-a2`. All 40 measured runs and 4 warm-ups passed the correctness checks:

- The capture was saved exactly once.
- A separate read-only SQLite reader found the exact row.
- The save queue was idle before and after the capture.
- The capture survived a reload.
- The viewport did not change.

The interval column is a bootstrap: it resamples the runs 10,000 times to show how much the median difference could move. It ignores batch-to-batch drift, so it only describes these runs.

| Metric, ms | Control median (p90) | Candidate median (p90) | Difference (95% bootstrap interval) |
|---|---|---|---|
| Warm reload to interactive readiness | 1123.5 (1148.2) | 1067.0 (1117.2) | −56.5 (−68.0 to −42.0) |
| Warm reload to canonical data | 1026.0 (1046.4) | 973.5 (1008.3) | −52.5 (−64.5 to −43.5) |
| Reload after capture to interactive readiness | 1138.5 (1198.0) | 1110.0 (1153.3) | −28.5 (−79.0 to −10.0) |
| First launch with import | 4187.5 | 4165.5 | −22.0 (−97.0 to 88.0) |
| Enter to row in DOM | 152.0 | 159.5 | +7.5 (−8.5 to 13.0) |
| SQLite readback | 1816.9 | 1824.3 | +7.4 (−31.3 to 24.9) |

Both candidate batch medians for warm readiness (1078.5 and 1061) were below both control batch medians (1127.5 and 1122). In the reload probe, `storage_adapter_ready` to `shell_ready` fell from 154 ms to 94 ms, which is September's value.

Capture and save times did not change; their intervals include zero.

## Next

- Windows has a second serial await in the same place (`loadWindowsRegionalDate`). It was not measured here.
- `shell_ready` to `local_data_ready` (about 740 ms) is now the largest reload phase. Most of it is the `get_data` round trip for 10,000 tasks.
