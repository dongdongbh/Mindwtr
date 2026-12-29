# Contributing to Mindwtr

Thanks for your interest in improving Mindwtr. This guide covers:

- Before you begin
- Code contribution process
- Development setup and workflow
- Testing and quality checks
- Pull request guidelines
- Documentation and translation contributions

Mindwtr is a Bun monorepo with:

- Desktop app (`apps/desktop`): Tauri + React + Vite
- iOS app (`apps/ios-native`): Swift + SwiftUI, running `@mindwtr/core` in JavaScriptCore
- Android app (`apps/android-native`): Kotlin + Jetpack Compose, running `@mindwtr/core` in QuickJS
- Shared core package (`packages/core`): state models, storage adapters, and shared logic
- Cloud sync server (`apps/cloud`) and MCP server (`apps/mcp-server`)
- Legacy mobile app (`apps/mobile`): Expo + React Native, frozen at 1.3.x (last release 1.3.9) with no new work


## Before you begin

### 1) Follow our community standards

- Read and follow the [Code of Conduct](https://github.com/dongdongbh/Mindwtr/blob/main/.github/CODE_OF_CONDUCT.md).
- Be respectful in issues, discussions, reviews, and commits.

### 2) Report security issues privately

- Do not open public issues for security vulnerabilities.
- Use [SECURITY.md](https://github.com/dongdongbh/Mindwtr/blob/main/SECURITY.md) for responsible disclosure instructions.

### 3) Start with an issue for non-trivial changes

For behavior changes, significant bug fixes, or new features, open (or confirm) an issue first.
This helps avoid duplicated work and keeps changes aligned with project goals.

When opening an issue, include:

- Platform (Linux, macOS, Windows, Android, or iOS), app version, and where you installed it from
- Reproduction steps and expected behavior
- Actual behavior
- Screenshots, screen recordings, and logs when relevant

### 4) Keep product fit in mind

Mindwtr focuses on GTD and practical execution, and is built to be **simple by default and powerful when you need it**: progressive disclosure, less by default, no feature creep. *Don't show me a cockpit when I just want to ride a bike.* Contributions are most likely to be accepted when they:

- Keep workflows simple by default
- Avoid unnecessary UI complexity
- Prefer automatic over manual: if the right outcome can be inferred (platform, install channel, existing data, context), the app should just do it — no new setting, no prompt, no extra workflow step or UI control — and reuse an existing switch before minting a new one (for example, update checks adapt to the install channel instead of offering a toggle)
- Preserve data safety and reliability
- Work consistently across platforms when applicable

## Code contribution process

1. Find an issue to work on, or open one for discussion.
2. Fork the repository and create a branch in your fork.
3. Implement the change with focused scope.
4. Run relevant checks locally.
5. Open a pull request to `dongdongbh/Mindwtr:main`.
6. Link the issue in the PR (example: `Fixes #123`).

Branch naming examples:

- `fix/tray-preference-persistence`
- `feature/date-format-setting`
- `docs/contributing-update`

## Development setup and workflow

Run all commands from the repository root.

### Prerequisites

- Bun (workspace/package manager): use the version in `.bun-version`
- Node.js 20 or newer — `apps/mcp-server` declares `"node": ">=20"` and is published to npm, so it must build and run on plain Node
- Python 3 — `bun run verify` runs the governance tests, which include `scripts/ci/google-play-edit.test.py`
- PowerShell 7 (`pwsh`), optional — the governance tests in `bun run verify` run script blocks from the Windows release workflows through it (`scripts/ci/msstore-rollout.test.js`, `scripts/ci/publish-msstore-flight.test.js`). Without it those tests are skipped with a notice; CI always runs them
- Git
- Rust toolchain (required for Tauri desktop build/dev)
- System webview dependencies for Tauri on your OS
- On Windows: Visual Studio C++ Build Tools, CMake, and LLVM (`libclang` for `whisper-rs` `bindgen`). Release builds run on GitHub's Visual Studio 2026 image. If the `whisper-rs` transcription bindings fail to link with LNK1120 (unresolved C-runtime externals) on your machine, use the MSVC v143 toolset from Visual Studio 2022. Windows 10 and 11 normally include WebView2.
- For native Android (`apps/android-native`): JDK 17 and the Android SDK (`compileSdk` 36) with Android NDK `27.1.12297006` and CMake `3.22.1` (SDK packages `ndk;27.1.12297006` and `cmake;3.22.1`)
- For native iOS (`apps/ios-native`): macOS with Xcode 27 (the version CI uses) and Python 3

### Install dependencies

```bash
bun install
```

On Windows, run the install workaround first to bypass Bun's Windows patch cache for `query-string` (revert `package.json` and `bun.lock` before committing):

```powershell
node scripts/ci/prepare-windows-bun-install.js
bun install --frozen-lockfile --backend copyfile
```

### Run the apps

Desktop (Tauri):

```bash
bun desktop:dev
```

Desktop production build (binary only, faster for local testing):

```bash
cd apps/desktop
bunx tauri build --no-bundle
```

Use `bun desktop:build` from the repo root (or `bun run build` in `apps/desktop`) to also build platform installers. On Windows, unpackaged local builds use `%APPDATA%\mindwtr\` rather than the Microsoft Store's redirected package folder; to test an MSIX package locally, pack `apps/desktop/src-tauri/target/release` with `scripts/ci/build-msstore-package.ps1` (requires `makeappx.exe` from the Windows SDK) and sign it with a local certificate matching `-Publisher`.

Desktop UI only (browser/Vite):

```bash
bun desktop:web
```

Native Android (`apps/android-native`):

Build the QuickJS core bundle from the repository root, then assemble the isolated debug APK (`tech.dongdongbh.mindwtr.nativeclient.dev`, output at `apps/android-native/android/app/build/outputs/apk/play/debug/app-play-debug.apk` or `apps/android-native/android/app/build/outputs/apk/foss/debug/app-foss-debug.apk`):

```bash
node apps/android-native/scripts/build-bundle.mjs
cd apps/android-native/android
./gradlew :app:assembleDebug
```

Native iOS (`apps/ios-native`, on macOS with Xcode):

Prepare the local Whisper vendor files, build the JavaScriptCore bundle (`apps/ios-native/Resources/core-host.js` and `apps/ios-native/Resources/label-keys.json`), and open `apps/ios-native/MindwtrNative.xcodeproj` (scheme `MindwtrNative`) in Xcode, or run the full local validation script:

```bash
python3 apps/mobile/modules/whisper-engine/scripts/prepare_vendor.py node_modules/whisper.rn
bun apps/ios-native/scripts/build-bundle.mjs
bash apps/ios-native/scripts/validate.sh
```

For an isolated device or simulator development variant (`tech.dongdongbh.mindwtr.native.dev`), generate `apps/ios-native/MindwtrNativeDev.generated.xcodeproj` with `python3 apps/ios-native/scripts/create-dev-project.py`. Release builds on both iOS and Android use `tech.dongdongbh.mindwtr` so they install as an update over React Native 1.3.x with data and settings kept. Since 1.4.0, these are the apps in the App Store, Google Play, F-Droid, and IzzyOnDroid. See [`apps/ios-native/README.md`](https://github.com/dongdongbh/Mindwtr/blob/main/apps/ios-native/README.md) and [`apps/android-native/README.md`](https://github.com/dongdongbh/Mindwtr/blob/main/apps/android-native/README.md) for details.

Legacy mobile (`apps/mobile`): frozen at 1.3.x (last release 1.3.9) and receives no new work. All new mobile changes go to `apps/ios-native` and `apps/android-native`. `apps/mobile` remains in the repository for now because the native apps still build from parts of it: shared modules in `apps/mobile/modules` (such as `sync-file-lock`, `attachment-file-installer`, `cloudkit-sync`, `watch-connectivity`, `whisper-engine`, and `android-widget`), the iOS widget and Watch sources (`apps/mobile/widgets-ios`, `apps/mobile/targets/watch`), and the Android shortcut and widget resources (`apps/mobile/plugins`, `apps/mobile/assets/images`). Parity test fixtures were also captured from it. The plan is to retire it after the native apps have been fully rolled out for at least 30 days and two native maintenance releases have shipped.

### Useful structure reference

- `apps/desktop/src`: desktop UI and desktop integrations
- `apps/ios-native`: native iOS app (Swift + SwiftUI) and JavaScriptCore host
- `apps/android-native`: native Android app (Kotlin + Jetpack Compose), QuickJS host, and shared native bundle contracts (`apps/android-native/bundle`)
- `apps/mobile`: legacy 1.3.x React Native app, plus shared native modules and iOS widget/Watch sources still compiled by the native apps
- `packages/core/src`: shared business logic, store, sync, and utilities
- `scripts/`: release and utility scripts
- `docs/`: markdown docs used by the project
- `docs/feature-map/`: one page per surface with the user path, the owning files, and the checks. Update the page when you add, move, or remove a user-facing feature

Desktop code must not import `invoke` from `@tauri-apps/api/core` directly. Call
`invokeNative` (rejects when there is no Tauri runtime) or `invokeNativeOr(fallback, ...)`
(resolves to the fallback) from `apps/desktop/src/lib/tauri-invoke.ts`, so each call site
states what it should do in the browser dev build. A ratchet test in
`tauri-invoke.test.ts` fails CI on a raw import.

## Testing and quality checks

Before pushing, run the baseline local verification gate:

```bash
bun run verify
```

Both `verify` and `governance` stop at once when the running Bun has another
major or minor version than `.bun-version`. Another patch version gives a warning.

`bun run verify` chains typecheck (core, native-host, cloud, desktop, and mcp),
lint for core, cloud, desktop, and mcp, the four workspace unit-test suites
(core, desktop, cloud, and mcp), the Rust suite (`native:test`), the governance
checks, and schema checks. The governance checks
(`bun run governance`, which is `scripts/ci/governance.sh`) are the same script
the CI governance job runs: locale parity, README parity, store and workflow
metadata, and the release script tests. Add a new governance check to that
script, not to the workflow. A check whose tool is not installed locally is
skipped with a message; in CI a missing tool fails.

CI also runs checks that `bun run verify` does not: the comment policy, the native
core-bundle tests (`bun run test:native-bundle`), the browser tests
(`bun run test:e2e`), performance budgets, and coverage thresholds. A change that
touches native code or the shared core also builds the native Android and iOS apps
and runs the Android JVM tests and the Swift unit tests on GitHub's runners. See
[Native mobile CI](https://github.com/dongdongbh/Mindwtr/blob/main/docs/development/native-ci.md) for the jobs and
their typical times. Neither CI nor `bun run verify` typechecks, lints, or tests the
frozen React Native app in `apps/mobile`. CI still tests the `apps/mobile` modules and
sources that the native apps build.

Run `bun run native:test` on its own while iterating on
`apps/desktop/src-tauri/`, and run
`bun run test:perf` for list, store, recurrence, or other hot-path changes.
`bun run test:e2e` needs a browser (`bunx playwright install chromium`), so it is
optional locally. CI does not check Rust formatting: run
`bun run lint:rust:changed <base-commit>`, which reports only the lines you changed.

While iterating, the per-area commands below are faster.

Desktop lint:

```bash
bun run --filter mindwtr lint
```

Desktop tests (single pass, non-watch):

```bash
bun run --filter mindwtr test -- --run
```

Core tests:

```bash
bun run --filter @mindwtr/core test
```

Cloud sync server and MCP server tests:

```bash
bun run --filter mindwtr-cloud test
bun run --filter mindwtr-mcp test
```

Native core-bundle host tests (shared Android and iOS JS host contracts):

```bash
bun run test:native-bundle
```

Native Android JVM unit and variant identity tests (run `node apps/android-native/scripts/build-bundle.mjs` from the repo root first):

```bash
cd apps/android-native/android
./gradlew :app:testDebugUnitTest
```

Native iOS bundle, Swift package JavaScriptCore/SQLite tests, and simulator build check (macOS):

```bash
python3 apps/mobile/modules/whisper-engine/scripts/prepare_vendor.py node_modules/whisper.rn
bash apps/ios-native/scripts/validate.sh
```

Legacy React Native tests (CI no longer runs them; run them by hand only when you change `apps/mobile`):

```bash
bun run --filter mobile test
```

Optional e2e:

```bash
bun run test:e2e
```

## Coding conventions

- TypeScript first.
- Prefer functional React components and hooks.
- Keep imports grouped: external, workspace/internal, then relative.
- Match file-local formatting conventions:
  - desktop/core usually 4 spaces
  - native iOS Swift (`apps/ios-native`) and native Android Kotlin (`apps/android-native`) follow surrounding file indentation (4 spaces); legacy `apps/mobile` uses 2 spaces
- Do not add explanatory comments, doc comments, docstrings, or commented-out code to project-owned source or configuration files, including YAML manifests. Use clear names and tests to express intent. Put design rationale in engineering docs.
- Preserve required license and attribution notices, shebangs, and directives used by compilers, type checkers, linters, and test runners. See the [code style guide](https://github.com/dongdongbh/Mindwtr/blob/main/docs/development/code-style.md) for exceptions and how to run the **Comment Policy** check locally.
- Favor accessibility-oriented test queries (`getByRole`, `getByLabelText`).
- Keep mobile domain, view-projection, and sync rules in `packages/core` and the shared host bundle (`apps/android-native/bundle`), not duplicated in Swift or Kotlin.
- Markdown editor changes need regression tests for the historical failure modes (cursor jump on tap, scroll-into-view, keyboard-height padding, toolbar timing) — these have each shipped as production bugs before.

Naming:

- Components/providers: `PascalCase`
- Hooks: `useSomething`
- Utility modules: kebab-case (example: `storage-adapter.ts`)
- Tests: mirror source filename with `.test.ts`/`.test.tsx`

## LLM-assisted coding ("vibe coding")

Mindwtr is not strictly against LLM-assisted coding. LLM tools are improving quickly and can be productive when used correctly.

If you use LLM/coding agents for contributions, follow these rules:

1. Do not use web chat interfaces as your main coding tool.
   Use coding agents in an IDE or CLI with repository indexing and full codebase context.
2. Use coding-focused agents, not general chat models.
   Example: use Codex or Claude Code agent for coding tasks, not generic chatbot mode.
3. Start with a clear implementation goal.
   Define the bug/feature, expected behavior, and intended implementation before prompting.
4. Avoid over-engineering.
   Prefer small, maintainable changes that match Mindwtr's "simple by default" philosophy.
5. YOU review the output before opening a non-Draft PR.
   Do not request review until you have read and understood every generated change, run relevant tests, and verified behavior on real devices/platforms. You are responsible for the code you submit, not the tool.
6. Remove verbosity and blathering.
   Keep names precise and remove filler from documentation, PR descriptions, and commit messages.
7. Remove and deduplicate redundant code, tests, and explanations.
   Explicitness and clarity are good; verbosity, over-explanation, and redundancy are bad.
8. Keep security in scope.
   Do not introduce insecure defaults, unsafe parsing, token leaks, or new attack surfaces.
9. Do not credit AI tools in commits or PR descriptions.
   Leave out lines such as `Co-authored-by: Claude ...` or `Generated with Claude Code`. In Claude Code, set `"attribution": {"commit": "", "pr": ""}` in your settings. People who worked on the change are welcome as co-authors. If your PR contains such a line, it is still welcome: we remove the line when we merge.

## Pull request guidelines

All submissions go through GitHub pull requests and maintainer review.

Please keep PRs small and focused:

- One bug fix, one feature, or one isolated refactor per PR
- Avoid bundling unrelated changes

Before opening a PR:

- Ensure relevant checks pass locally
- Rebase/merge your branch as needed to resolve conflicts
- Verify no unrelated files are included

In your PR description, include:

- What changed
- Why it changed
- Linked issue (`Fixes #...`)
- Test evidence (commands run and outcomes)
- Screenshots/recordings for UI changes
- Platform impact (`desktop`, `ios`, `android`, `core`, `cloud`, `mcp`, or combinations)

Commit style:

- Use Conventional Commits when possible
- Examples:
  - `fix(desktop): persist tray preference on macOS`
  - `feat(core): add date format normalization`
  - `docs: clarify sync troubleshooting`

## Contributor License Agreement

Before we can merge your pull request, you'll need to sign our
[Contributor License Agreement (CLA)](https://gist.github.com/dongdongbh/0446c35e1d5c1a73c344b16cba4aeeaa).

This is a one-time process — CLA Assistant will automatically check
when you open a PR and prompt you if needed. Signing takes about
30 seconds via your GitHub account.

### Why a CLA?

Mindwtr is free, open-source, and licensed under AGPL-3.0. The CLA
ensures the project has the flexibility to explore sustainability
options (like dual licensing) in the future, so we can keep the
project alive long-term. You retain full ownership of your
contributions — the CLA just grants the project a license to use them.

The core of Mindwtr will always remain available under an
OSI-approved open-source license.

## Documentation contributions

Documentation updates are welcome in the docs site repo, `README.md`, `README_zh.md`, and repository-local docs.

Most user-facing documentation should go in the Mindwtr web docs source, which builds the public docs site at https://docs.mindwtr.app/. Use this repository's `docs/` directory for repository-local documentation such as contribution guides, architecture summaries, ADRs, and release notes. The `wiki/` directory holds only the retired GitHub Wiki's landing page, which points readers to the docs site; do not add content pages there.

When changing docs:

- Keep instructions accurate and runnable
- Prefer concrete examples over vague guidance
- Validate links
- Update `README.md` and `README_zh.md` together and keep their heading structure aligned; CI runs `bun run docs:check-readme`
- The docs site has six languages (English, German, Spanish, French, Simplified and Traditional Chinese) whose pages keep the same structure. If you cannot translate a change, say so in the PR
- Prefer updating the [Mindwtr web docs source](https://github.com/dongdongbh/mindwtr-web/tree/main/docs) when the content is public user/developer documentation

Useful references:

- [Official docs](https://docs.mindwtr.app/)
- [Docs source](https://github.com/dongdongbh/mindwtr-web/tree/main/docs)
- [Developer Guide](https://docs.mindwtr.app/developers/developer-guide)
- [Architecture](https://docs.mindwtr.app/developers/architecture)

## Translation contributions

Most translation strings live in:

- [`packages/core/src/i18n/locales/`](https://github.com/dongdongbh/Mindwtr/tree/main/packages/core/src/i18n/locales/)

When updating translations:

- Keep placeholders and interpolation keys unchanged
- Keep command tokens intact where parser behavior depends on English commands
- For a new language, follow the steps in the [locale contribution guide](https://github.com/dongdongbh/Mindwtr/blob/main/packages/core/src/i18n/locales/README.md). The language pickers and parity checks read the locale table, so there is no separate picker list to edit
- After changing any `starter.*` string, run `bun run scripts/i18n-locale-parity.ts --fix` to regenerate `packages/core/src/i18n/starter-seed-strings.ts`. That file is generated, never hand-edited, and `bun run i18n:check` fails until it is back in sync
- Run `bun run i18n:check` and relevant core i18n tests
- Confirm UI still fits in small mobile layouts

## Need help?

If you are unsure about scope or implementation details:

- Open a GitHub issue with a short proposal
- Join community chat on Discord: https://discord.gg/gc4h5t58PR
- Ask for maintainer feedback before implementing large changes

Thanks again for contributing to Mindwtr.
