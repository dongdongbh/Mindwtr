# Performance and stability

Start with the [session handoff](stability-handoff.md): completed work, findings,
rejected experiments, remaining coverage, and the prioritized improvement plan.

- [Baselines and profiling](baselines.md): reproducible commands, measurement
  boundaries, device/build identity, isolation, and artifact requirements.
- [Performance budgets](budgets.md): existing fast CI regression gates.

## Investigation reports

Reports retain the evidence and limitations of each experiment. Read later
follow-ups before acting on an older report's next-step recommendation.

### Desktop and shared core

- [Desktop Settings loading](desktop-settings-2026-09.md)
- [Focus derivation](focus-derivation-2026-09-21.md)
- [Sync merge profile](merge-profile-2026-09-21.md)
- [Full-merge allocation](merge-allocation-2026-09.md)
- [Native desktop interactions and Android scrolling](native-interactions-2026-09.md)
- [Native snapshot statement reuse](native-snapshot-save-2026-09.md)
- [Native save-queue boundaries](native-save-idle-2026-09.md)
- [Append-only snapshot captures](native-append-capture-2026-09.md)
- [Native capture sampling](native-capture-sampling-2026-09.md)
- [Save-baseline structural equality](storage-baseline-equality-2026-09.md)
- [Shared serialization property ordering](watcher-property-order-2026-09.md)
- [Fixed-viewport comparisons](fixed-viewport-2026-09.md)

### Android

- [Settings navigation and scrolling](mobile-navigation-2026-09.md)
- [Capture focus and rejected presentation experiments](capture-focus-2026-09.md)
- [Profiling-cache isolation](profiling-cache-2026-09.md)
- [Capture context rendering and native frame findings](capture-context-2026-09.md)
- [Native Android QuickJS engine upgrade](native-android-quickjs-2026-11-11.md)
- [Native Android memory over repeated use](native-android-memory-2026-11-28.md)
- [Native Android interactions after the parity passes](native-android-interactions-2026-11-28.md)
- [Native Android fling frames at 5k](native-android-fling-frames-2026-11-28.md)

### Native iOS

- [Native iOS cold start](native-ios-startup-2026-11-08.md)
- [Native iOS interactions vs RN](native-ios-interactions-2026-11-11.md)
- [Native iOS task editor open](native-ios-editor-open-2026-11-30.md)

Raw traces, builds, maps, and synthetic databases stay outside Git. The
[diagnostics ledger](../release-notes/diagnostics-ledger.md) remains the source of
truth for release markers and what a tester's log can prove.
