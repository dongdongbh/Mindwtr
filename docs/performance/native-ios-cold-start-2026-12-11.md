# Native iOS cold start at 5,000 tasks: where the time goes, 2026-12-11

**Result: the biggest cost is evaluating the 11.7 MB core bundle, 225 to 290 ms in every start. It starts only after the
first frame, while the host thread sits idle during launch.** This is a measurement, not a fix.

## Setup

- **Phone:** iPhone 12, iOS 17.5.1, on the cable. Library `mixed-v1-5000`.
- **Build:** marker (timing) build of `869d889d6`: Debug with `-O`, whole module, `NATIVE_DEVICE_TEST` and
  `NATIVE_PERF_SIGNPOSTS`. App binary sha256 `aa975897…5a74`.
- **Run:** 1 first open, 1 warm-up (`cold-00`) and 8 measured cold starts (`cold-01` to `cold-08`), each recorded with
  xctrace's App Launch template. That template also takes Time Profiler samples: a stack snapshot of each app thread
  every 5 ms.
- **Raw files:** `/Volumes/DevSSD/mindwtr/test-artifacts/ios-perf-h2h-20261109-v1/measure-bootread-base1-20261211/` (M4).
  Copies of the analysis and scripts: `/home/dd/.cache/mindwtr-performance-tmp/ios-bootread-20261211/evidence/cold-start/`.

## Most starts were slow, in both batches

A second batch (`measure-bootread-base2-20261211`, 08:19 to 09:18) ran after dd replugged the cable and unlocked the
phone. It shows the same pattern.

| Start | Batch 1 first frame / content | Batch 2 first frame / content |
| --- | ---: | ---: |
| `cold-00` (warm-up) | 227 / 885 ms | 183 / 840 ms |
| `cold-01` | 345 / 1032 ms | 416 / 1179 ms |
| `cold-02` to `cold-08` | 1060-1388 / 2154-2493 ms | 1070-1233 / 2110-2300 ms |
| 11-11 run, median | 165 / 853 ms | |

**The slowdown is a step inside each batch, not noise.** The first start is normal. The second is a little slower.
From the third on, every start is 2 to 3 times slower. The slowdown sits mostly before the first frame. In `cold-03`
(batch 1), UIKit initialization took 489 ms instead of 56 to 81 ms, and the main thread spent the time in Objective-C and
Swift runtime setup (`map_images`, class and protocol-conformance lookups). **The cause is not known.** It may come from
the recording harness (for example, memory taken by the on-phone trace evicting the app's pages), or from the app or the
phone. The 11-29 run had milder slow starts (4 of 8, first frames of 320 to 420 ms); 11-11 had none.

**So these batches cannot set a budget.** The time after the first frame is stable, though: content minus first frame is
657 ms (batch 2 `cold-00`), 658 ms (batch 1 `cold-00`) and 687 ms (batch 1 `cold-01`), and 688 ms on 11-11.

## Breakdown of a normal start (ms after process start)

`cold-00` with `cold-01` in brackets. Phase starts come from the first Time Profiler sample in each phase (5 ms steps),
and from the app's markers.

| Phase | Starts at | Wall time | Evidence |
| --- | ---: | ---: | --- |
| System and runtime setup before `main` | 0 | ~110 [~120] | life-cycle periods; dyld on the main thread |
| App init, UIKit, SwiftUI, first frame | ~110 | ~115 [~225] | first frame at 227 [345] |
| Wait for SwiftUI `.task` to start the host | 227 [345] | 55 [70] | main thread idle in `mach_msg`; no host samples |
| Host setup before evaluation | 282 [415] | 25 [25] | `Engine.start` |
| **Bundle evaluation** | 307 [440] | **225 [230]** | `JSEvaluateScriptInternal`: parse 140, top-level run 80 (`cold-01`) |
| Database integrity check and recovery prep | 532 [670] | 80 [75] | `SQLiteBridge.checkIntegrity`, `prepareRecovery` |
| **Boot activate** to the `perf.sqlread` marker | 612 [745] | **123 [128]** | `activateMs` 103 [102], of which JS SQL reads 60.5 [61.5] |
| Settings and menu reads | 735 [873] | 50 [57] | `readStrings`, `areaFilter`, `menuRead` |
| Inbox read and first paint | 785 [930] | 100 [102] | `perf.screen_ready` fires 2 frames after the data |

In `cold-01` about 26 ms of the activate window is outside `activateMs`; it is not attributed. `activateMs` and the JS read
time were steady in all 8 measured starts (median 105 and 64 ms). The phone spent 29 ms of the 64 ms inside Swift.

**Bundle evaluation in all 9 starts** (first evaluation sample to first integrity-check sample): 225, 230, 265, 285, 280,
282, 275, 289, 290 ms. Median of the 8 measured starts: 281 ms. The integrity check to the first `Engine.invoke`:
75 to 160 ms (median 140).

## Top 3 costs

1. **Bundle evaluation, 225 to 290 ms.** `core-host.js` is 11.7 MB. JavaScriptCore parses all of it (140 ms in `cold-01`)
   and runs its top level (80 ms) on every cold start. iOS gives the app no JIT, and `CoreHost.swift:5441` evaluates the
   source text with no bytecode cache.
2. **Boot activate plus integrity check, about 210 ms.** The boot SQL reads are only 61 ms of it. Building the store from
   the rows (about 40 ms), the SQLite integrity check (75 to 80 ms) and unattributed time make up the rest.
3. **Launch to first frame, 227 ms in the warm-up start** (165 ms on 11-11). About 110 ms is system and runtime setup
   before `main`. It is also where the slow starts lose most of their time.

## Recommended next hypothesis

**Start the core host and evaluate the bundle at app launch, on the host queue, in parallel with UIKit and SwiftUI
setup.** Today `model.start()` runs from a SwiftUI `.task` (`MindwtrNativeApp.swift:1187`), so host creation waits for the
first frame. In `cold-00`, `main` begins about 110 ms after process start, but the host starts at 282 ms. Starting it at
app init could move evaluation, the integrity check and activate about 100 to 170 ms earlier. The upper bound is the
170 ms gap; the real saving will be lower if UIKit and JavaScriptCore compete for the same cores. The saving does not
depend on library size. Check before building it: what the host needs from the launch selection and the app lock before
it may open the database. Evaluation itself needs neither.

A JavaScriptCore bytecode cache (`JSScript` with a cache path) is the second option. It could cut most of the 140 ms parse,
but it is a larger change and needs a check that the API is public on iOS 17.

## Before the next cold A/B

**Done 12-11: the xctrace recording causes the step.** Plain starts with the screen on stayed at 981 to 1072 ms. The
host-at-launch hypothesis gave no gain. See `native-ios-host-at-launch-2026-12-11.md`.

**Find the cause of the step slowdown first.** Time 9 plain launches with `devicectl` and no xctrace recording, using the
in-app timer (`sinceProcessStartMs` on `perf.screen_ready`). If those stay normal, the App Launch recording causes the
slowdown, and cold A/Bs should use only the first one or two starts per install, or fewer heavy recordings. If they slow
down too, real users may see it after several launches, and it outranks the bundle work above.
