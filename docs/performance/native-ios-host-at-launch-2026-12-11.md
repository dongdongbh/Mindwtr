# Native iOS: start the core host at scene connection, 2026-12-11 (REJECTED)

**Result: no gain.** A candidate started the core host when the first scene connects. Before, the host started from the root
view's SwiftUI `.task`. Over 18 timed starts per arm at 5k tasks, the median time to content was 1055 ms for base and
1086 ms for the candidate. The candidate was 30 ms slower, which is inside the noise. The candidate also had more slow
outliers (up to 1712 ms).

## Setup

- iPhone 12, iOS 17.5.1, Debug device builds with `-D NATIVE_DEVICE_TEST` and the startup markers from `markers-base.patch`.
- Base: main at 869d889d6. Candidate: the same commit plus `early-start.patch` (sha256 `0c9f4d56…6add23`).
- Each block reinstalls the app, stages a fresh 5k library, waits 120 s, then runs 1 warm-up start and 9 timed starts.
  Timed starts use `devicectl process launch` 22 s apart.
- WebDriverAgent holds a session the whole time, so the screen stays on. There is **no xctrace recording**.
- The time is the in-app timer: `sinceProcessStartMs` on the first `perf.screen_ready` marker. It is measured from
  process start to the frame after the Inbox shows its data.
- Battery temperature comes from `idevicediagnostics ioregentry AppleSmartBattery` after every start.
- Order: base, candidate, candidate, base, then a 21-start base block for a budget. The phone was charging for all of it.
- Evidence: `/home/dd/.cache/mindwtr-performance-tmp/ios-host-at-launch-20261211/evidence/` (syslogs, logs, scripts).

## Why the earlier xctrace batches were slow

Earlier batches showed a step: from the third start on, starts were 2 to 3 times slower. The plain run with the screen
on (`wdaslow2`, 21:09 Mac time) had no step:

| Start | 0 (warm-up) | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Content (ms) | 1704 | 997 | 981 | 1019 | 1042 | 1035 | 993 | 1072 | 1067 | 1057 |
| Battery (°C) | 26.3 | 26.3 | 26.5 | 26.5 | 26.7 | 27.5 | 27.3 | 27.1 | 27.4 | 27.5 |

With the same in-app timer, the xctrace batch `measure-bootread-base2-20261211` read 2053, 2720, then 3015 to 4416 ms.
**The App Launch and Time Profiler recording causes the step, so users do not see it.** It also adds about 1 s to every
start, even the first. So xctrace numbers and plain numbers cannot be compared.

**Rule for later iOS cold A/Bs:**

- Time plain `devicectl` starts with the in-app timer and keep the screen on.
- Use xctrace only to find which phase takes the time, and only on the first start after an install.

An earlier plain run with the screen off is not valid. The app went to the background and came back, so its starts took
10 to 15 s.

## A/B per block (timed starts 1 to 9)

| Block | Arm | Median | p90 | Min to max | `perf.sqlread` median | Battery |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| b1 | base | 1044 | 1123 | 986 to 1133 | 837 | 28.7 to 29.7 °C |
| c1 | candidate | 1121 | 1538 | 1010 to 1712 | 923 | 29.9 to 31.1 °C |
| c2 | candidate | 1045 | 1142 | 1014 to 1509 | 871 | 30.6 to 31.1 °C |
| b2 | base | 1089 | 1555 | 1012 to 1560 | 881 | 31.2 to 31.8 °C |

`perf.foreground` came about 500 ms after process start in both arms. The database read (`perf.sqlread`) did not move
earlier.

**Not checked:** the run has no marker for when the host starts. So it does not show whether the candidate started the
host earlier and gained nothing, or did not start it earlier at all. One xctrace App Launch run of the candidate on the
first start after install would answer this.

## The candidate

- `NativeAppModel.start(binding:)` runs the existing start steps. These are the quick-capture intent target, the
  notification callbacks and `model.start()`.
- The scene delegate's `scene(_:willConnectTo:)` calls it once. The root `.task` calls it only if no scene start came
  first.
- `NativeLaunchStartGate` (MindwtrNativeCore) decides who starts. Four unit tests cover it, and three mutants of the gate
  each fail them.
- A new UI test, `testAppLockColdLaunchConcealsLibraryAfterStartupFinishes`, checks that the library stays hidden on a
  cold start with app lock on until unlock. It passed on the simulator with the candidate (M6, 11 passed, 1 skipped). It
  also guards base, because base keeps the same lock rule.

## Provisional budget (base, plain starts, screen on, 5k tasks)

The 21-start budget block was **not calm**. Charging heated the phone from 31.9 to 34.4 °C. Slow outliers grew with the
heat: 2192, 1966, 1887, 1818, 1668 and 1651 ms. All 40 timed base starts (b1, b2 and the budget block) give a median of
1114 ms, a p75 of 1343 ms, a p90 of 1716 ms and a maximum of 2192 ms. The cool run at 26 to 28 °C had a median of 1035 ms.
First opens after install took 1338 to 1704 ms.

| Metric | Provisional budget |
| --- | ---: |
| Cold start to Inbox content, median | 1200 ms |
| Cold start to Inbox content, p90 | 1800 ms |
| First open after install | 2000 ms |

These numbers are provisional and no gate uses them. Repeat the run on battery power (not charging) below 30 °C before
a gate adopts them.
