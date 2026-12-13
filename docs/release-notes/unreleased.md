# Mindwtr Unreleased

Changes collected since the latest stable release.

- iPhone and iPad: after you finish a Weekly Review, the app may ask you to rate Mindwtr, as the earlier app did. It asks at most once every 90 days, only after two weeks of use, and never in TestFlight builds.

- Desktop: the global Quick Add window now opens in the upper third of the screen, like Spotlight, instead of in the middle. On macOS it also has rounded corners and a shadow.

- macOS: the title bar now takes the color of your Mindwtr theme and changes with it, so a dark or colored theme no longer sits under a grey system bar. Settings › Advanced › Window decorations is now on macOS too: turn it off to hide the window title and the close, minimize and zoom buttons, which suits tiling window managers. Cmd+W, Cmd+M, resizing and dragging the top of the window keep working.

- Desktop: saving a task in the editor now keeps a change made to the same task by the MCP server, the local API or the CLI while the editor was open. Before, the save could erase that change, and if the task had been changed twice, the save could drop your own edit while it looked saved. If both changed the same field, your edit wins.

- Desktop: edits from the built-in MCP server or the local API now appear right away while Mindwtr is open, and edits from the external MCP server or another app appear within a few seconds, without leaving the view. Before, on Windows, the Calendar and other views could keep showing the old task title until you opened another view and came back.

- Desktop: Focus mode (`Ctrl+Shift+\`, `Cmd+Shift+\` on macOS) now shows only the view title, its task count and the list. It hides the toolbars, search boxes, the Inbox Process Inbox button and add-task bar, the Projects list beside a project, and the project buttons, details and notes. A project keeps one line with its progress under the title. If a filter or search still narrows the list, a small chip shows it with a Clear button. Press the shortcut again to get every control back.

- Desktop: a list with one task now says "1 task" instead of "1 tasks". This covers the list headers, the selection bar, Board View, Timeline, Trash, the folded Board column button, the move-section summary and the project-to-section summary. The two summaries also change on Android and iOS. The archive retention confirmation now reads "Eligible now: tasks 1, projects 0, sections 0." in English.

- Desktop: the task editor shows the Status choices as one-click buttons again. When there is room, each button shows its name. In narrower places, such as the right column of the Pop-up editor, the buttons show only their icons, with the name of the selected status, and the status name appears when you point at an icon. If you drag the Pop-up divider to make the right column wide enough, the names come back, on the line under "Status". Only very narrow layouts keep the menu. The selected button shows its status color.

- Android: in a desktop window (Android desktop mode, Samsung DeX or pop-up view) you can move through the app with a keyboard. Tab and Shift+Tab now reach Board cards, and Enter or Space opens the focused card. A focused tab or card shows a colored ring, and a tab or card under the mouse pointer is lightly shaded. Before, Board cards could only be opened with a tap or a click, and nothing showed which tab had keyboard focus.

- Search: searching "Task" now finds a task written in styled letters such as "𝚃𝚊𝚜𝚔" or fullwidth "Ｔａｓｋ", and searching "𝚃𝚊𝚜𝚔" finds "Task". The matching letters are highlighted. Ligatures such as "ﬁ" match "fi" too. This works on desktop, Android and iOS.

- Desktop: a large library now opens and saves faster. At 10,000 tasks the app is ready about 0.37 s sooner, and a new task is saved to disk about 1 s sooner.

- iCloud sync on iPhone and iPad: a sync now asks iCloud only for what changed since the last sync, and downloads your whole library only when another device changed something. Before, every sync downloaded every task, project and setting, which used many iCloud requests and could hit iCloud's limit with a large library.

- iCloud sync: when iCloud asks the app to slow down, the next upload now waits at least as long as iCloud asked, and longer on each repeat. Before, the app tried again after a few seconds, so the limit never cleared and sync kept failing.

- iCloud sync: each sync now uploads only the tasks, projects and other items that changed since the last successful upload, and makes no upload at all when nothing changed. Before, each upload downloaded and compared your whole library, and on a Mac every sync uploaded, even when nothing had changed. With a large library this hit iCloud's request limit, and sync kept failing on your Mac and iPhone until the app was closed for a while. The first upload of a large library now goes in batches of 200 items, and if iCloud asks the app to wait, the next try continues where it stopped. This works on macOS and iOS. On iPhone and iPad, a library of more than about 11,700 items still uploads its oldest items again on each sync.

- iCloud sync: when Mindwtr 1.3.x on another device or app permanently deletes a task, this version no longer uploads and deletes that task again. Before, the two apps kept syncing each other about every 20 seconds while both were open. If this version was closed during that delete, it keeps its copy of the task and does not upload it again unless you edit it.

- iCloud sync on Mac: after you delete Mindwtr's iCloud data, the Mac recreates it and uploads your tasks again. Before, every sync on the Mac failed with an iCloud error.

- iCloud sync: a task you permanently delete in this version no longer comes back from a device that runs Mindwtr 1.3.x. iCloud now keeps a small deletion record for up to 90 days, so older versions learn about the delete. A 1.3.x device removes that record on its next upload, after it has seen it. Before, the record was removed at once, and an older device could upload its copy of the task again.

- iCloud sync now keeps Board card order across devices. Before, a card you dragged to a new place in a Board column stayed in its old place on your other devices.

- iCloud sync: a new file attachment now appears on your other devices only after its upload finishes. Before, another device could see it before the file arrived, and its next sync could delete the attachment on every device, including the one that had the file.

- Sync: on WebDAV and Dropbox, an attachment the server always refuses, for example a file larger than the server allows, no longer stops your other changes from syncing. After 3 refused tries the app stops trying, keeps the attachment on this device, and syncs everything else. Before, no change from that device reached the server and the sync error never cleared. The attachment does not appear on your other devices; the app tries it again after a restart or after you change your sync settings. This works on desktop, Android and iOS.

- Attachments: a file the sync server refused 3 times now shows "Not synced: the server refused this file" under its name. Before, sync finished without an error and nothing showed that the file stayed on this device only. The label goes away when the file uploads, when you change your sync settings, or when you restart the app. This works on desktop, Android and iOS.

- Self-hosted: a new attachment the server refuses, for example a file larger than the server allows, now stays on this device after 3 refused tries. Before, the app removed the attachment from the task on every device. The attachment does not appear on your other devices. This works on desktop, Android and iOS.

- Sync: on Dropbox and iCloud, an attachment that fails to download now waits 2 minutes before the app tries it again. Before, the app downloaded the whole file again on every sync, and a few such files could stop other attachments from downloading.

- Self-hosted: sync no longer repeats without end once you have an item deleted more than 90 days ago. The server now drops deleted items older than 90 days, as the apps already do. Before, the server kept them, every sync uploaded all your data again, and the app started another sync right away.

- Self-hosted: `POST /v1/tasks` and `PATCH /v1/tasks/<id>` now answer with a 400 error that names the field when a value has the wrong type, such as `"tags": "work"` or a number as the description. Before, the server saved the wrong type or failed with a 500 error.

- Self-hosted: behind a trusted reverse proxy, the server now finds the client address by reading `X-Forwarded-For` from the right and skipping the addresses in `MINDWTR_CLOUD_TRUSTED_PROXY_IPS`. Before, it used the leftmost address, which a client can set to anything, so changing it on each request got past the limit on failed sign-in attempts. If requests pass through more than one proxy, list every proxy address in `MINDWTR_CLOUD_TRUSTED_PROXY_IPS`.

- Self-hosted: a task made by `POST /v1/capture` with a version 7 UUID as its `captureId` can now be read and changed through `/v1/tasks/<id>`. Before, the task routes answered that the id was invalid.

- Self-hosted: the server now refuses an upload that has an area or section with a blank ID, or an area with a blank name, and answers with an error. Before, it saved the upload. Every device then failed to sync, and after a server restart every request failed with "Stored data failed validation".

- Desktop: when you type a different WebDAV server address and leave the password empty, Test connection and Sync now no longer send the saved password to that new server. Enter the new server's password to connect. Before, the saved password for the old server was sent to the new one.

- MCP server: in desktop Local API mode, an `--api-url` with `[::1]` is now refused at start with a message to use `127.0.0.1`. The desktop Local API listens only on `127.0.0.1`, so before, the README allowed `[::1]` and every request then failed to connect.

- MCP server: in local database mode without `--db`, the server now opens the workspace the desktop app has open. Before, it always opened the default workspace, so an assistant read and changed tasks you could not see in the app.

- Desktop MCP server: task search now reads relative dates the same way as the app's search. `created:>=30d` finds tasks created in the last 30 days, signed amounts such as `due:>=-3d` and `due:<=+7d` work, and `yesterday` is understood. Before, the built-in server read `created:>=30d` as 30 days in the future and found nothing, and signed amounts never matched.

- Desktop: switching workspace or quitting with the window close button while a task has unsaved edits now asks you to save, discard or keep editing first. Before, Mindwtr restarted or quit at once and the unsaved text was lost.

- Desktop: the app now opens when config.toml was edited by hand and no longer reads, as long as no Dropbox sign-in was half finished. Before, the window never opened and every launch stopped at startup.

- Desktop: when config.toml is missing, for example after you deleted it by hand, the app makes a new one and keeps secrets.toml. Your calendar feed links, Local API and MCP tokens, and passwords saved in that file stay. Before, the next start deleted secrets.toml.

- Desktop: File Sync keeps working after a crash or power loss in the middle of a sync. The app renames the leftover `data.json.tmp` in the sync folder to `data.json.tmp.stale-…` and syncs. Before, every sync from that computer failed with "File exists" until you deleted the hidden file by hand.

- Desktop: a task whose checklist holds a plain text item, for example one made through the self-hosted REST API, no longer stops the desktop app from saving. The plain text item is removed from the checklist. Before, every save and sync on that computer failed with "malformed JSON". Self-hosted: `POST /v1/tasks` and `PATCH /v1/tasks/<id>` now answer with a 400 error when a checklist item is not an object with a text `title`. Full-data sync still accepts such a task, so it cannot stop other devices from syncing.

- Desktop: search no longer shows an unrelated task for a word you removed from a task's title. Before, the old word stayed in the search index, and after a sync it could point to another task.

- Desktop: File Sync keeps working after the window reloads during a sync, for example after Try again on the error screen. Before, every later sync failed with "Sync lock held by another process" until you quit Mindwtr.

- Desktop: local Whisper transcription now works with a microphone that records more than 2 channels, such as a 4-microphone array or a multi-input USB audio interface. Before, it failed with "Unsupported audio channel count".

- iOS: in Daily Review, Follow up today on a waiting task is now a button, as on Android. It sets the task's review date to today. Before, it was plain text, and tapping it opened the task editor instead.

- iOS: when the app icon badge cannot be updated, Mindwtr tries again at the next refresh. Before, the badge could keep an old count until the number of tasks changed.

- iOS: tapping Complete, Snooze or Dismiss on a reminder while Mindwtr is in the background now keeps the app running until the action is saved. Before, iOS could close the app first, and the action was lost.

- iOS: the Add to Mindwtr shortcut now shows an error when the task and its note are too long to save (over 32 KB). Before, it said "Added to Mindwtr.", but the task never appeared.

- iOS: after you update from the previous Mindwtr app, task reminders and daily or weekly review reminders are scheduled again. Before, the update left the old app's reminders in place, so new reminders were never scheduled and the old ones kept firing.

- iOS: in a sequential project, the task you can do next now has a light accent background and border, as in the previous Mindwtr app and on Android. Before, every task in the project looked the same.

- iOS: in Focus, a long press on a Review Due task now offers Mark reviewed and Review in 1 week, as in the previous Mindwtr app. Before, a long press did nothing, and you could not mark a task reviewed from Focus.

- iOS: on Board, hold a card anywhere and drag it, on iPhone and iPad, as in the Android app and the previous Mindwtr app. Before, you had to drag a small handle at the right of each card, and that handle is gone. Holding a card no longer opens a menu. To duplicate or delete a task, swipe the card on iPhone, or open the task and use More. VoiceOver keeps the card actions, including Move to.

- iOS: on iPad and an unfolded iPhone Duo, Board now shows its status columns side by side, left to right. Each column scrolls on its own, and the board scrolls sideways and stops at a column edge. Hold a card and drag it to another column; near the edge of the screen the board scrolls for you, and near the top or bottom of a column that column scrolls. In this layout a quick sideways swipe on a card scrolls the board, so it never duplicates or deletes the task. To duplicate or delete a task here, open it and use More. On an iPhone Duo, no column sits across the fold. iPhone and a folded Duo keep the stacked columns and the card swipes. Before, the columns were always stacked.

- iOS: with App Lock on, tasks you capture on your Apple Watch are now saved once you unlock Mindwtr. Before, the Watch said Delivered, but the task never reached your Inbox while App Lock stayed on. The Watch also stops showing your Focus tasks while App Lock is on.

- Android: in Weekly Review › AI Insights, the Run button is dimmed while the analysis runs, and Apply is dimmed until you select a suggestion that can be applied, as in the old app and on iOS. Before, both looked ready, a tap did nothing, and TalkBack read them as enabled.

- Android: in Project details, the Color row now says "Use Area color", or shows the project's own color with a swatch, as in the old app. Before, the row was an empty box, and TalkBack read "Project color" with no value.

- Android: when the phone is almost out of storage, an update from the old app version now says "Cannot copy the previous app version's data to check it. Free some storage and open the app again". Before, it said "The previous app version's database failed its integrity check", as if the data were damaged, when only the space to check it was missing.

- Android: when a save takes too long and the app cannot cancel it cleanly, that save and the saves waiting behind it now show an error at once. To continue, swipe Mindwtr away from your recent apps and open it again. The app tries those saves again when it starts. Before, they could wait forever until the app was closed.

- Android: when one save fails before it reaches the core, such as a backup file that cannot be read, that save now shows its error and the next saves still go through. The failed save does not come back after a restart. Before, every later save, completion and capture waited forever until the app was closed.

- Android: on tablets and unfolded foldable phones, Board now shows its status columns side by side, left to right. Each column scrolls on its own, and the board scrolls sideways and stops at a column edge. Hold a card and drag it to another column; near the edge of the screen the board scrolls for you. In this layout a sideways drag on a card scrolls the board, so it never duplicates or deletes the task. To duplicate or delete a task, open it and use its More menu. When a foldable is half open, no column sits across the fold. Phones and folded screens keep the stacked columns and the card swipes. Before, the columns were always stacked.

- Sync encryption: Change passphrase now finishes when the attachments folder still holds an unencrypted copy that an earlier Disable encryption set aside. Before, it stopped with an "unsupported" error and kept the old passphrase. The set-aside copy is kept as it is.

- Desktop: a long checklist item in an expanded task, such as a URL, now wraps inside the row. The hover highlight covers every line, and the list no longer scrolls sideways. (#1665)

- Dates: when two quick date buttons fall on the same day, only the first one shows as selected. For example, on a Sunday "Tomorrow" and "Next week" are both Monday. Before, both looked selected, and tapping "Next week" cleared the due date instead of keeping Monday.

- Desktop: with Show task age on, every task row that shows details now shows the task's age, not only the row you clicked. Hover the age to see the exact date and time the task was captured. (#1655)

- Daily Review: the Today's Focus step now lists only tasks you can star. Before, it also showed overdue tasks you could not star there, such as a later step in a sequential project, an overdue Waiting or Someday task, or an Inbox task, so the list got long and some stars did nothing. Overdue tasks still show in the Today & Calendar step. This works on desktop, Android and iOS. (#1662)

- Focus: the Upcoming section header now reads "Upcoming · Next 7 Days". It only previews tasks that start within the next week, so a task set further ahead shows in Calendar until its date comes within 7 days. This works on desktop, Android and iOS.

- Projects: a section's menu now has Convert to project. It makes a new project from the section. The section name becomes the project name, the section notes become the project notes, and the tasks move into the new project in the same order with all their details. The new project goes in the same Area and gets the same status as the old project, so a section from a Someday project stays Someday. The section is removed from the old project, and nothing else there changes. Undo puts everything back. This works on desktop, Android and iOS. (#1288)

- Android and iOS: a project section with no tasks now stays on the project screen, with its + button to add a task to it. Before, a section disappeared after you deleted or completed its last task. A section with no matching tasks still hides while a task filter is on. (#1669)

- Projects: a section's menu now has Move to project. It moves the section and all its non-deleted tasks into another active project in the same order, keeps the section notes, and offers Undo. This works on desktop, Android and iOS. (#1632)

- Areas: Settings › Manage › Areas is now the one place to manage Areas on desktop, iOS and Android. You can add, rename, recolor (including no color), reorder, sort A–Z or by color, and delete Areas there; renaming an Area to another Area's name merges them. On iOS and Android, each Area row has a … menu with Move up, Move down and Color: None. The project page no longer opens a separate Area manager (desktop and iOS); you still pick or add a project's Area there.

- Cloud: `GET /v1/tasks` now lists tasks in status order (Inbox, Next, Waiting, Someday, Reference, Done, Archived), then by due date and creation time, before it splits them into pages. Before, tasks came back in storage order. (#1290)

- Desktop: you can now fold any Board column into a thin strip that shows its name and task count. Click the button in the column header to fold it, and click the strip to open it again. The Completed column starts folded, and Mindwtr remembers your choice on this device. A folded strip still takes dropped cards, so dropping a card on Completed still completes the task. (#1649)

- Focus: in a Sequential project or section, the first task in the list can now be starred from its menu, even when a later task is already starred or due today. A task in the Inbox shows "Clarify this task" instead of "Complete the earlier sequential action". On desktop, the star in the task editor and the Focus shortcut now follow the same rule as the menu. Before, the editor let you star a later step, which then blocked the first one. (#1647)

- Desktop: Next Actions can now have its own item in the sidebar, under Lists. It is off by default. Turn it on in Settings › General › Look & Feel › Sidebar views. (#1131)

- Desktop: you can now record your own global quick add shortcut. Go to Settings › General › Input, click Record next to Global quick add shortcut, and press the keys. Mindwtr won't take a combination that types a character, one that other apps use for commands such as copy or paste, or one that macOS keeps for itself (Cmd+Space, Ctrl+Space, Cmd+Tab). On Windows and Linux, if another app or the system already has the combination, your previous shortcut keeps working and Mindwtr tells you. Before, Mindwtr turned the shortcut off. If your saved shortcut is busy when Mindwtr starts, Mindwtr keeps your choice and tries it again at the next start. On Wayland, the setting now says the shortcut often doesn't work there. (#1645)

- iOS: searching a task's destination list after scrolling down a long list now shows the results at the top. Before, the list could look empty until you scrolled back up.
- iOS: while Sync now or an encryption change runs in Settings › Sync, you can now tap Back. The work keeps going, the Encryption card shows its progress (for example "Documents 5 / 7"), and Settings shows "Waiting for sync…" until it finishes. Before, the screen stayed locked for up to a minute with no sign of progress.
- iOS: choosing a folder for File sync saves it again in builds that include Dropbox (TestFlight). Before, once Settings › Sync had been opened, the folder was not saved, even right after a fresh start with sync Off, and Settings › Sync showed "Dropbox requires its current foreground owner".
- iOS: during that work you can also leave Settings. Focus, Inbox and Projects keep showing their content with a "Waiting for sync…" note, and refresh when the work ends.
- Android: long-press the app icon and tap Search to open search with the keyboard ready. (#1563)
- Sync: after a failed sync, the next successful sync is added to Sync history even when it found no changes, so the list no longer stops at an old error. Further syncs that change nothing are not added, so an earlier error stays visible and the list does not fill with "no changes" lines (desktop, iOS and Android).
- iOS: if that work fails while you are on another screen, the error now shows as a message at the bottom of the screen you are on. Before, nothing said that it had failed.
- iOS: a tap on Sync now, Test connection or Save in Settings › Sync is never silent anymore. When the app cannot run it right then (for example right after you come back from another app), it re-checks that it is in front and runs the sync, or says to try again in a moment.
- iOS: after you switch to another app and come back, Settings › Sync shows your sync settings again by itself. Before, it showed only "Reload saved settings to review them before trying again." and a Reload settings button. If you had typed something on the screen, it still asks you to reload. Also, iCloud changes from your other devices and your own edits now sync while a Settings page is open. Before, they waited until you left Settings. A sync still waits while you have unsaved typing on the page.
- iOS: Sync now or pull to sync while the phone is offline (for example in airplane mode) now says "No internet connection. Sync skipped." Before, it said the sync server could not be reached.
- iOS: pull to sync while offline now shows "No internet connection. Sync skipped." at the bottom of the screen, as the Android app does. Before, nothing happened.
- Sync: choosing a sync method again (for example Off, then Dropbox) adds a line for it to Sync history, even when that sync found no changes.
- Process Inbox: the Quick/Guided switch now shows only on the decision steps, where it changes what you see. Before, it stayed on the later filing steps, where it seemed to do nothing (desktop, iOS and Android). (#1206)
- iOS: the "System date format configured" Diagnostics line is written only when the date format changes, not on every refresh.
- iOS: an encryption passphrase that you paste or type quickly in Settings › Sync now keeps every character. Before, some characters could be lost, so Enable stayed off or the two fields did not match.
- iOS: opening and closing Settings › Sync no longer adds a line to the Diagnostics log each time, so a shared log keeps more of the sync work.
- iOS: the Projects tab at the bottom (when Projects is your quick access tab) also opens at once during that work.
- Sync: the first sync after you choose a different sync method is added to Sync history, even when it found no changes.
- Sync: Mindwtr no longer rewrites device storage on every read of a saved sync password, token or Dropbox sign-in; an old plain copy is removed only when one is there, also if one comes back later. On iOS this also stops the repeated "legacy secret retirement" line in the Diagnostics log.
- iOS and Android: the "Task reminder policy planned" Diagnostics line is written at most once a minute.
- iOS: the Diagnostics log writes a repeated "delivered" or "reconciled" line at most once a minute, so a shared log now covers much more than a few minutes of sync work.

- iOS: the full-screen "The operation could not be confirmed" message no longer appears after leaving Settings › Sync or when pulling to sync while Mindwtr is still saving. A pull that has to wait now shows "Mindwtr is finishing other work. Try again in a moment."

- Sync: when a sync location is not encrypted and still waits for your choice in the Encryption card, Sync now and pull to sync say so, instead of asking for a passphrase. Error messages under Last sync and in the sync history no longer show internal error names or a log file path, on desktop and the iOS and Android apps. An older history entry that still ended in "(log: [redacted-file-uri]" is cleaned too.

- Sync: when you switch to a sync location that is not encrypted while this device has sync encryption on, Mindwtr no longer stops with "the sync location is no longer encrypted". It saves the new location, writes nothing to it, and the Encryption card asks you to choose: encrypt the location with your passphrase, or turn off encryption on this device and use the location as it is. To go back, pick your previous sync method. This works the same on desktop and the iOS and Android apps.

- iOS: the Encryption card no longer shows a state with no buttons. When the selected sync method is not saved yet, the card says to finish setting it up first. A note that encryption was turned off at a sync location now shows only for that location, so the saved location shows its real state.

- iOS: an error from switching to one sync method no longer stays under another method's panel. The error shows with the method it belongs to and clears when you switch methods.

- iOS: About and sent feedback now show the full release version, such as 1.4.0-rc.1 in a test build, as Android does. Before, they showed only 1.4.0.

- iOS: opening Settings › Sync no longer writes a "fileList is not a function" error to the diagnostics log. The recovery snapshot list belongs to Android; iOS keeps its backup snapshots in Settings › Data.

- Android: in the task editor, the Status buttons now show their full names in every language. When a name is too long for three buttons in a row, the buttons use two columns, or one, instead of cutting the name off. Before, even English cut "Reference" on a 360 dp wide phone.

- Weekly Review: the Waiting For step now lists Waiting projects too, on desktop and the native iOS and Android apps. Reactivate a project from there, or open it. A project with a future review date waits under Not due yet. (#1581)

- Android: in the Weekly Review Waiting For and Someday steps, a project row now has the same space below it as a task row. Before, it touched the next row. (#1581)

- macOS: Mindwtr now needs macOS 12 Monterey or later, the same as the Mac App Store version. On macOS 10.15 and 11, keep using 1.3.9.

- Desktop: sync now deletes leftover temporary files in the attachments folder that older versions left behind, such as `.tmp-` copies and unfinished downloads. On some computers these used many gigabytes. Files used by a task or project are never deleted, and files newer than one day are kept. The iOS and Android apps also delete the old `.tmp-` copies left by the earlier mobile app, and unfinished downloads left when the app closed during an attachment download. (#1639)

- Desktop: completing the last next action of an active project now opens "What's the next action?" with Complete project again. Before, it never appeared in lists that hide completed tasks, such as Next Actions, Focus and the project view. It now also opens after the `x` shortcut, saving Done in the task editor, a Board drag to Completed, a drop on Done in the sidebar, Calendar and the Pomodoro timer.

- Windows: the Microsoft Store version adds a Mindwtr widget to the Windows 11 Widgets Board (Win+W). It shows Today's Focus, opens a task when you click it, and has a Quick capture button. A `mindwtr://capture` link now opens Quick Add on desktop.

- Desktop: while App lock is on, Tab can no longer reach the app behind the lock screen on macOS 12.0 to 12.3, Quick Add stays closed, and a `mindwtr://open?task=` link waits until you unlock before it opens the task.

- Desktop accessibility: Settings fields such as the WebDAV password and the self-hosted token now carry their visible names for screen readers, and notifications are announced reliably and show above open dialogs. The workspace switcher and the More options menus now move focus into the menu, support the arrow, Home and End keys, and return focus to their button on Escape. URL, user name, password and key fields no longer spell-check or auto-capitalize, and the project view no longer smooth-scrolls when the system asks for reduced motion. Escape now closes only the top layer: a date picker inside a dialog, or the Save Search prompt over search. A confirmation that deletes or discards data now starts on Cancel. Calendar month days open the day view from a real button, and the sidebar's last sync time follows your 12-hour or 24-hour setting.

- iOS and Android: App Lock no longer locks you out on a phone with no passcode, Face ID, Touch ID or screen lock. The app opens, and Settings › General says a device passcode is needed. Sync also can no longer turn App Lock back on after you turned it off.

- iOS: Settings › Sync always offers Dropbox when the app supports it. Before, it could be missing until the app restarted.

- iOS and Android: turning on Dropbox, WebDAV, self-hosted, File or iCloud sync no longer falls back to Off when a task has a file that only another device has. The chosen sync method now stays selected after you leave Settings or restart the app. Before, Dropbox could also show Not connected when you opened Settings › Sync again.

- iOS: choosing a File sync folder works on the iPhone again, a folder under On My iPhone keeps syncing after an app update, and a folder with attachments keeps syncing. File sync works with sync encryption again, and File and Dropbox sync run on their own again when the app opens, comes back, or after an edit, as in 1.3.9. A failed automatic sync no longer asks you to close and reopen the app.

- Sync: an encryption change on a File sync folder that stopped in the middle no longer leaves sync stuck. Before, a left-over copy made Check again report the folder as partly encrypted, and the next Enable reported a wrong passphrase. Now Check again clears the notice and Enable finishes with the right passphrase. Your files were never changed. An encryption change that stopped while it rewrote an attachment now finishes when you run it again, on iPhone, Android and desktop. The copy of that attachment that was set aside stays in the sync folder untouched.

- Sync: a sync warning that stayed after a failed upload, even though later syncs worked, now clears on the next good sync. A failed upload in a sync that changed nothing on the device now waits its retry time like other failed uploads.

- macOS: iCloud sync now brings in the tasks already in iCloud when you turn it on. Before, they could stay missing until something else changed. After this update, the first sync downloads everything once, so tasks that went missing this way appear again.

- Mobile: when Due date is moved into the Scheduling section, a task with a due date now shows that section open with its count badge.

- Mobile: the task editor opens Scheduling, Organization and Details when they hold values, as intended. Before, they could open folded.

- Mobile and desktop: a task saved as one web link takes the page's title, Wikipedia pages included. A Privacy setting, Look up page titles, turns these lookups off. (#1606)

- Mobile: the task editor's Edit/Preview highlight now covers exactly one half of the switch. In Bulk organize, a long Apply label now wraps at large font sizes instead of cutting off Cancel.

- Mobile: Weekly Review, Daily Review and project calendar links keep calendar-file (ICS) events when the device calendars cannot be read, and show a warning with them. Before, one device calendar error hid all calendar events there. (#1578)

- AI Clarify and task editor suggestions can offer an existing Area for an unassigned task. Choose the Area to apply it to the draft. (#1608)

- Snap: remote sync no longer reports the app as Offline when the system network is available, so Self-hosted, WebDAV, and Dropbox sync can be configured and run again. (#1612)

- AI: new default models on every platform. OpenAI uses GPT-6.1 Terra (Copilot: GPT-6 Luna), Anthropic uses Claude Sonnet 5.5 (Copilot: Claude Haiku 5.5), and Gemini uses Gemini 3.8 Flash for the assistant and for speech. A saved model that its provider has retired or will retire soon is sent as its current replacement, so AI features keep working without changing settings. OpenAI Smart Parse no longer sends a temperature value to GPT-5 and later models, which can reject it.

- Calendar push: a line under the push switch now explains that each device adds its own copy of each event. If your calendars sync between devices, turn push on for one device only, or each task shows up more than once.

- Desktop: Settings › Data › Import Data can now import from Microsoft To Do. Export your tasks as a Tasks CSV from classic Outlook for Windows, then choose Microsoft To Do to preview them before importing.

- Android: Show task age now shows each task's age on its row (Focus, Waiting For, Someday), as on iPhone. Areas are managed in Settings › Manage, which can now also reorder them (Move up, Move down, Sort by name, Sort by color). The Projects screen no longer has Manage areas, and the Area picker's New Area creates an area and moves the project into it. (#1302)

- iPhone: the app icon has dark and tinted versions, so it matches a dark or tinted Home Screen. (#1302)

- Focus: starred tasks now stand out with a light accent background and border on desktop, iPhone and Android. "Focus only" now keeps a section open while it holds overdue or due-today tasks, and Android task rows in projects, contexts, reviews and saved searches show the colored status icon instead of a text label. (#1302)

- Desktop: Someday tasks no longer turn yellow or red with age, task rows show checklist progress without opening the task, the editor's help icons go away once you have read them, and a project's color is now its last detail field. (#1302)

- Sync encryption upgrade: if the remote copy differs from your local library, the upgrade now stops at once and shows how many items differ. It offers Upgrade using this local library, which archives the old remote files and publishes your local library. Your other devices then merge on their next sync. (#1636)

- Desktop and Android: the task editor and Process Inbox now show when a task was captured, as a small line such as "Captured 2 days ago". Hover it on desktop, or use TalkBack on Android, for the exact date and time.

- Mindwtr is now fully available in Indonesian (Bahasa Indonesia).

- Mobile: in native Focus, the filter bar now places the Filters button, Details toggle, and saved filter chips in a consistent order so controls and saved views stay easy to reach. (#1302, #1574)

- Desktop: the task editor reads like a form. Status, Destination, dates, Repeat, Priority, Energy, Estimate and Person are now one-line rows with the label on the left and the value on the right, in color; click a row (or press Enter) to change it, and date popovers show the calendar and quick dates at once. Notes sit right under the title on every app, and the in-row editor scrolls with the list while Save and Cancel stay in view. (#1302)
- The daily anonymous diagnostics heartbeat on iOS and Android now includes the device model (for example iPhone13,2), so problems on specific devices such as foldables and tablets can be found. Turning off diagnostics in Settings stops it.
- iOS and Android: the task editor now groups Status, Destination, Section, dates, Repeat, Priority, Energy, Estimate and Person into one-line rows with the label on the left and the value on the right. Tap a choice row to pick from a native menu, tap a date, Repeat or Person row to open its sheet, and tap the list icon inside Contexts or Tags to browse saved values. Notes start as one line under the title and grow as you type. (#1302)
- Desktop: a search result or task link for a next action without a project now opens Focus and highlights the task. Before, it opened the Next Actions list, which is not in the sidebar unless you turn it on. If you turned on the Next Actions sidebar item, or hid Focus, it still opens Next Actions. Focus opens a folded section or group and clears its own filters when they hide the task. (#1668)
