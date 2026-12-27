# Rust audit exceptions

## RUSTSEC-2026-0543: chrono

The [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0543) classifies every chrono version as unmaintained and provides no patched version. This is a maintenance warning, not a reported exploit. Mindwtr uses chrono 0.4.42 only through the existing imap 2.4.1 dependency; application code does not import it directly.

The dependency audit permits this advisory while asserting that exact immediate dependency tree. Any version change or additional consumer fails the guard and requires review. Remove the exception when the IMAP dependency no longer requires chrono. Replacing the IMAP implementation is separate work and must preserve email capture behavior.

## RUSTSEC-2026-0717: tao

The [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0717) reports a null pointer dereference in tao before 0.37.2 when no X11 display can be opened. Tauri 2.9.4 brings in tao 0.34.5. Every affected call in that version runs only when GTK already uses the X11 backend, so GTK has opened the display before. The fault needs a second connection to fail after the first one worked. The app would then crash. It does not affect Wayland, Windows or macOS.

The patched tao needs tauri-runtime-wry 2.12.4 or later, which is a Tauri upgrade of several minor versions. Remove the exception with that upgrade.
