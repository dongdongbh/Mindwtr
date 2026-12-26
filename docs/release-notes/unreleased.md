# Mindwtr Unreleased

Changes collected since the latest stable release.

- Linux: Mindwtr no longer stops working when the password store of the system (GNOME Keyring or KWallet) does not answer, for example because its unlock window is hidden behind other windows. It waits 20 seconds and then goes on. Sync says that the password is not available and works again after you unlock the store. If you save a password or key meanwhile, Mindwtr saves nothing and asks you to unlock the store and try again.
- Linux: when WebKit, the part of the system that draws the Mindwtr window, crashes, the window now loads again by itself. Before, the app stayed frozen until you restarted it. If it crashes again within a minute, Mindwtr asks before it reloads. (#1721)
- Linux: on-device transcription now works on ARM computers with an ordinary processor, such as a Raspberry Pi or an Apple Silicon Mac that runs Linux. In 1.4.1 the ARM files needed processor features that these computers do not have, and the app could close when you transcribed a recording.
