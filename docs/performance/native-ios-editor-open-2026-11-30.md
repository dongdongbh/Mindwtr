# Native iOS task editor open, 2026-11-30

**Result:** opening the task editor takes about **97 ms** to the first painted sheet frame on native iOS. RN takes 99 ms.
Most of that time is the iOS sheet presentation itself, which RN also pays. The one app-side fix we tried gave no
measurable gain, so it did not land.

## Setup

- **Phone:** iPhone 12, iOS 17.5.1, sync off, the synthetic `mixed-v1` 5k library (`099f2950…`).
- **Build:** `1bcc4815c` built optimized (`-O`, whole module, `NATIVE_PERF_SIGNPOSTS`) with the run H timing markers plus
  extra markers on the open path, installed as `tech.dongdongbh.mindwtr.native.dev`.
- **Scenario:** tap a task row on Focus, wait for the editor, close it, repeat. Appium + WebDriverAgent taps, xctrace
  `os_log` markers. The first open of each batch is a warm-up and is dropped.
- **Headline marker:** `editor_shown` is two display frames after the sheet's `onAppear`, the same rule as the earlier
  reports. "Content painted" is two frames after the editor's data read lands.

## Where the time goes (18 opens, ms after the row tap)

| Marker | Median | p90 |
| --- | ---: | ---: |
| `openTask` starts | 1.1 | 1.8 |
| Sheet requested (`taskPresented = true`) | 3.5 | 5.5 |
| First editor body | 21.1 | 23.0 |
| Sheet `onAppear` | 34.5 | 35.4 |
| First frame after `onAppear` | 75.6 | 79.8 |
| `editor_shown` | 96.5 | 102.8 |
| Editor data read done | 99.4 | 103.0 |
| Content painted | 128.6 | 131.4 |

The largest gap is between `onAppear` and the next frame: the main thread is busy for about 40 ms. The editor's data
read is a chain of nine calls into the shared core. It finishes after the sheet's first frame, so it does not hold up
`editor_shown`.

## What the main thread does (Time Profiler, 6 opens)

Main-thread time per open, first open excluded:

- **Tap to `onAppear`, 29.6 ms busy:** SwiftUI layout 11.4, other system work 7.8, app code about 6, accessibility 3.8.
- **`onAppear` to the first frame, 32.8 ms busy:** SwiftUI graph updates inside layout 16.4, the UIKit sheet
  transition 10.6, app code 1.6.

App code is about 8 ms of roughly 62 ms of main-thread work. The rest is SwiftUI building and laying out the sheet, and
UIKit running the sheet transition. The accessibility share appears because Appium drives the app; it is the same for
every build measured this way. RN presents its editor as a `pageSheet` too (`apps/mobile/components/task-edit-modal.tsx`),
so it pays the same transition.

## The fix we tried

The profile showed the root view's body running on every open. The root read the startup prompt gate and the
"clean context" check, and both depend on the busy flag and about 30 presentation flags. Moving those reads into a small
leaf view stopped the root from rebuilding. The change was `a1fb2dfbc` (not merged).

Paired A/B on the phone, order base, fix, fix, base, 10 opens per batch, 20 per arm:

| Measure | Base median / p90 | Fix median / p90 | Fix minus base (95% bootstrap interval) |
| --- | ---: | ---: | ---: |
| `editor_shown` | 97.1 / 102.4 | 98.4 / 104.0 | +1.2 (−0.1 to +3.4) |
| Content painted | 128.4 / 131.5 | 115.9 / 131.5 | −12.5 (−15.9 to +9.1) |

Per-batch `editor_shown` medians were 97.1, 98.5, 98.3 and 97.1, so the batch order did not shift the result.
Content painted lands on whole frames (about 112 to 118 ms or about 128 to 132 ms). The fix reached the earlier frame in
12 of 20 opens and base in 8 of 20, which is noise at this sample size.

## Verdict

- **No landing.** The root rebuild was real, but it costs about 1 ms. It is not what delays the first frame.
- **Skipped: batching the editor's nine core reads.** It could move content painted by about one frame, but not
  `editor_shown`. It changes how the editor loads its draft and checklist, which is a medium-risk area for saved drafts.
  That trade is not worth a gain this small.
- **Editor open stays level with RN** for a structural reason: both apps pay for the sheet presentation. A real cut would
  need a different presentation, which is a design and parity decision.

Raw traces, builds and packets stay outside Git (task `ios-editor-open-perf-20261130-01`).
