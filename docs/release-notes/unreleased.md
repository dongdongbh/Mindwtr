# Mindwtr Unreleased

Changes collected since the latest stable release.

- Android: in desktop mode (a floating window on Android desktop windowing, DeX or Samsung pop-up view) or with a mouse or touchpad connected, the side rail's Focus, Inbox, Capture, quick-access and Menu buttons now sit at the top, like the desktop app's sidebar, and Menu opens its card at the top beside them. On a touch tablet they stay at the bottom, within reach of your thumb (#1672).
- Desktop: each person now has a page. Open it from the task count in Settings › Manage › People, or from the person button on a heading in Waiting For grouped by People. The page lists what you are waiting for from that person, longest wait first, and what you want to discuss with them: their Next Actions and Inbox items. All tasks opens the full search for that person, finished tasks included.
- Desktop: every Waiting For task shows how long you have been waiting, for example "Waiting since 12/1/2026 · 12 days". The count starts on the day the task moved to Waiting For, not on the day you created it, and it shows even when Show task age is off. A task that was already waiting before this version counts from the day it was created.
- MCP, Local API and self-hosted Cloud: a task now records when it moved to Waiting For, in a read-only `waitingSince` field. Moving it to another active list clears the field; completing it keeps the date, so Undo or reopening it to Waiting For continues the same wait. Tasks read through the MCP tools and the APIs include it.
- Desktop: a task you complete now stays in the list, checked and dimmed, until you leave the view. This works in Focus, Inbox, Next, Waiting, Someday, projects, contexts and saved searches, and for every way of completing: the circle, the keyboard, the task menu and bulk complete. The task is done at once, and the counts update. Click the check again to bring the task back. When you complete a task with the keyboard, the selection moves to the next task, so you can work down a list. (#1302)
- Desktop: Convert to Section now shows what it made. The app opens the project, scrolls to the new section and outlines it for a moment. The message names the section and the project, for example "Created section "Plan the move" in Home", and has Undo. Before, the task just disappeared, and the new section sat at the bottom of the project, often out of sight.
- Self-hosted Cloud: the Docker image is much smaller, about 190 MB on disk instead of 1.8 GB (61 MB to download instead of 386 MB). It now holds only the server, not the desktop and mobile dependencies. It also shuts down cleanly in under a second when Docker stops it (#1674).
- Desktop: opening a date panel from the task menu with its letter key, Enter or the right arrow puts the cursor in the date field as soon as the panel appears. (#1660)
- Desktop: an expanded task's checklist and details now use the full width of the row. The status and hover buttons stay on the title line, so long checklist items no longer wrap early. (#1665)
- Desktop: the keyboard shortcut help (press ?) opens with a search field. Type to narrow the list by name or key, and use the arrow keys to move through it.

- Desktop: Ctrl+Shift+B (Cmd+Shift+B on a Mac) hides or shows the projects panel in Projects. The panel buttons and the keyboard shortcut help list the shortcut.

- Desktop: the global Quick Add window opens on the display that has the mouse pointer. Before, on a Mac with a Retina screen and a second display, it could open on the second display while you worked on the first.

- Desktop: page titles now have one size in every view. A project's name is no longer larger than the Inbox or Focus title, and the Board, Timeline, Search and context titles match them too.
- Sync encryption: a device whose upgrade was interrupted, for example by a WebDAV timeout, can finish it again. Press Upgrade once more: if another device already upgraded the server, this device saves the key, resumes sync and merges the changes. Before, the retry kept asking to reconcile libraries and sync stayed paused (#1673).
- Sync encryption: a single timeout or server error no longer stops an encryption change (enable, upgrade, passphrase change, turning it off). The app now tries each read up to three times before it gives up. This helps on slow WebDAV servers (#1673).
