# Mindwtr Unreleased

Changes collected since the latest stable release.

- Linux: Mindwtr no longer stops working when the password store of the system (GNOME Keyring or KWallet) does not answer, for example because its unlock window is hidden behind other windows. It waits 20 seconds and then goes on. Sync says that the password is not available and works again after you unlock the store. If you save a password or key meanwhile, Mindwtr saves nothing and asks you to unlock the store and try again.
||||||| parent of f0389ba1a (fix(sync): a file above 8 MiB no longer stops Dropbox or WebDAV sync on iPhone, because the check for a partly encrypted folder reads only the first 64 bytes of a file)
- iPhone: a file above 8 MB no longer stops sync with Dropbox. Without sync encryption, one such file could end every sync with "Response exceeds the 8388608 byte download limit". WebDAV servers that always send the whole file had the same problem, and it is fixed for them too.
||||||| parent of b0270d3cb (fix(sync): before a restore, every app says what it changes on your other devices and how many tasks and projects it deletes there)
- All apps: before you restore a backup or a recovery snapshot, or undo an import, Mindwtr now tells you what happens on your other devices when sync is on. It also says how many tasks and projects the restore deletes on all of them.
- Desktop, file sync: when the sync file and this computer both changed, the question now says what Use external, Merge and Keep local each do. It also says how many tasks and projects you lose here or in the file.
- Linux: when WebKit, the part of the system that draws the Mindwtr window, crashes, the window now loads again by itself. Before, the app stayed frozen until you restarted it. If it crashes again within a minute, Mindwtr asks before it reloads. (#1721)
- Linux: on-device transcription now works on ARM computers with an ordinary processor, such as a Raspberry Pi or an Apple Silicon Mac that runs Linux. In 1.4.1 the ARM files needed processor features that these computers do not have, and the app could close when you transcribed a recording.
