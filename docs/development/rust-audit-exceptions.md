# Rust audit exceptions

## RUSTSEC-2026-0543: chrono

The [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0543) classifies every chrono version as unmaintained and provides no patched version. This is a maintenance warning, not a reported exploit. Mindwtr uses chrono 0.4.42 only through the existing imap 2.4.1 dependency; application code does not import it directly.

The dependency audit permits this advisory while asserting that exact immediate dependency tree. Any version change or additional consumer fails the guard and requires review. Remove the exception when the IMAP dependency no longer requires chrono. Replacing the IMAP implementation is separate work and must preserve email capture behavior.

## RUSTSEC-2026-0717: tao

The [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0717) reports a null pointer dereference in tao before 0.37.2 when no X11 display can be opened. Tauri 2.9.4 brings in tao 0.34.5. Every affected call in that version runs only when GTK already uses the X11 backend, so GTK has opened the display before. The fault needs a second connection to fail after the first one worked. The app would then crash. It does not affect Wayland, Windows or macOS.

The patched tao needs tauri-runtime-wry 2.12.4 or later, which is a Tauri upgrade of several minor versions. Remove the exception with that upgrade.

## RUSTSEC-2026-0724, RUSTSEC-2026-0740, RUSTSEC-2026-0741 and RUSTSEC-2026-0752: zbus and zvariant

[RUSTSEC-2026-0724](https://rustsec.org/advisories/RUSTSEC-2026-0724) and [RUSTSEC-2026-0740](https://rustsec.org/advisories/RUSTSEC-2026-0740) report that one unusual or invalid D-Bus message can end the connection of a program that uses zbus. [RUSTSEC-2026-0741](https://rustsec.org/advisories/RUSTSEC-2026-0741) reports that zvariant, the data format library of zbus, can panic when a program converts a structure to a type with more fields. Two memory faults in these advisories need zbus 5 or 6, or zvariant 5. All of this affects Linux only, and the sender must be another program in the same login session.

Mindwtr's own D-Bus code, the desktop portals, the notifications and the single-instance check use the patched zbus 5.19.3 and zvariant 5.15.2. The exceptions cover zbus 3.15.2 and zvariant 3.15.2. These have no patched release and come in through keyring 2.3.3 and secret-service 3.1.0. The Flatpak and Snap packages do not use them at run time; they keep credentials in an encrypted file through the secret portal.

The app opens a zbus 3 connection only to read or save one credential in the system password store, and closes it afterwards. If another program cuts that connection off, that one read or save fails with an error, and the stored credential stays unchanged. If the cut comes while the password store waits for the user to unlock it, the app stops using the store until the next start. A credential that could not be saved goes to `secrets.toml` with a warning. A program that can send such a message can also ask the unlocked password store for the credential itself, so the exceptions give it no new access.

[RUSTSEC-2026-0752](https://rustsec.org/advisories/RUSTSEC-2026-0752) reports a deadlock in programs that offer their own D-Bus objects with zbus and change them while they answer a call. secret-service 3.1.0 offers no objects; it only calls the password store. So this fault cannot happen through the zbus 3 copy.

The dependency audit permits these advisories only for 3.15.2. It compares the zbus and zvariant versions that cargo-audit reports with the reviewed list, so a 5.x version that becomes vulnerable fails the audit even though its advisory is ignored. It also asserts the exact consumers of both 3.15.2 packages. Remove the exceptions when Linux credentials no longer go through keyring 2. The replacement must read credentials that earlier versions saved: the item attributes `service`, `username`, `target` (`default`) and `application` (`rust-keyring`) must stay the same.
