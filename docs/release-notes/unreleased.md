# Mindwtr Unreleased

Changes collected since the latest stable release.

- Linux: when WebKit, the part of the system that draws the Mindwtr window, crashes, the window now loads again by itself. Before, the app stayed frozen until you restarted it. If it crashes again within a minute, Mindwtr asks before it reloads. (#1721)
- Linux: on-device transcription now works on ARM computers with an ordinary processor, such as a Raspberry Pi or an Apple Silicon Mac that runs Linux. In 1.4.1 the ARM files needed processor features that these computers do not have, and the app could close when you transcribed a recording.
