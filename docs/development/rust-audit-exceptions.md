# Rust audit exceptions

## RUSTSEC-2026-0543: chrono

The [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0543) classifies every chrono version as unmaintained and provides no patched version. This is a maintenance warning, not a reported exploit. Mindwtr uses chrono 0.4.42 only through the existing imap 2.4.1 dependency; application code does not import it directly.

The dependency audit permits this advisory while asserting that exact immediate dependency tree. Any version change or additional consumer fails the guard and requires review. Remove the exception when the IMAP dependency no longer requires chrono. Replacing the IMAP implementation is separate work and must preserve email capture behavior.

## RUSTSEC-2026-0717: tao

The [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0717) reports a null pointer dereference in tao before 0.37.2 when no X11 display can be opened. Tauri 2.9.4 brings in tao 0.34.5. Every affected call in that version runs only when GTK already uses the X11 backend, so GTK has opened the display before. The fault needs a second connection to fail after the first one worked. The app would then crash. It does not affect Wayland, Windows or macOS.

The patched tao needs tauri-runtime-wry 2.12.4 or later, which is a Tauri upgrade of several minor versions. Remove the exception with that upgrade.

## RUSTSEC-2026-0724: zbus

The [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0724) reports that zbus stops reading from D-Bus when a message carries an unknown header field or flag. Another program in the same login session can use this to cut an app off from the bus. In Mindwtr 1.4.1 that stops reminders, and a second start then opens a second copy of the app instead of showing the first one. It affects Linux only.

Mindwtr's own D-Bus code, the desktop portals and the notifications use the patched zbus 5.19.1. The exception covers zbus 3.15.2, which has no patched release and comes in through keyring 2.3.3 and secret-service 3.1.0. The app opens that connection to read or save one credential in the system password store. If it is cut off, that one read or save fails with an error.

The dependency audit permits this advisory while asserting the exact two zbus versions and the exact consumers of 3.15.2. Remove the exception with the upgrade to a keyring release that uses a patched zbus. That upgrade must keep reading credentials that earlier versions saved.
