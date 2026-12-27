# Large screens and foldables (#1192)

This page sets the layout rules for the native iOS and Android apps on tablets, unfolded phones and wide windows. Both apps follow the same rules. Each app uses its own platform's controls and placement.

## 1. The problem

Before this change, a wide window showed the phone screen stretched to full width. Opening a task covered the whole window. Opening a project on Android also removed the side navigation. A wide screen gave the user nothing extra.

## 2. The model

A **pane** is one column of the window that scrolls on its own. The app has three:

- **Navigation:** where the user can go (Focus, Inbox, Projects, Review and the Menu entries).
- **List:** the screen the user chose.
- **Detail:** the open task.

Apple Notes, Apple Mail, Apple Reminders and Things use this order. The order never changes with the window. A wider window only shows more of it at once. Every action exists at every size.

## 3. Which panes show

The app measures the window, never the device model or the orientation. The one exception is on iOS: an ordinary iPhone always keeps the task sheet and the bottom bar. "Content width" is the window width minus the safe-area insets and minus the navigation pane.

| Window | Navigation | Content |
| --- | --- | --- |
| Narrower than 600, or less than 480 usable height | Tab bar | One pane |
| 600 or wider, content width under 640 | Icon rail | One pane |
| 600 or wider, content width 640 or more | Icon rail | List and detail |
| 1100 or wider, with 640 left for content | Sidebar with labels, 240 wide | List and detail |

- Units are dp on Android and points on iOS.
- The 640 limit grows with the text size, up to 1.35 times. Large text falls back to fewer panes.
- The list pane is 40% of the content width, between 320 and 400. The detail pane takes the rest. Its text column stops at 600 wide and is centered.
- A user can hide the sidebar; the icon rail then takes its place. The choice stays on the device.
- iPhone Duo in inner portrait keeps the bottom tab bar, as Apple's own bars do there, and still shows list and detail.
- iPhone Duo on the outer display and in inner landscape puts the navigation on the edge that the system reports for vertical bars. It never mirrors that edge for right-to-left text, because the edge follows the hardware.
- Android puts the rail on the start edge.

## 4. List screens and wide screens

- **List screens** (Inbox, Focus, Projects, one project, Waiting, Someday, Reference, Contexts, Done, Archive, Trash, Search, Review lists, saved searches): list and detail always show together. With no open task, the detail pane shows a short placeholder.
- **Wide screens** (Board, Calendar, Settings): they use the full content width. An open task takes a detail pane of 400 at the trailing side, and the screen shrinks beside it. If less than 480 would remain, the task covers the content instead.
- **Guided flows** (Process Inbox, Daily Review, Weekly Review, Mind Sweep) stay one centered column, at most 640 wide. The navigation stays visible beside them.

## 5. The open task

- The detail pane holds the one-column task screen from `single-task-screen.md`. It has the same draft, header and actions.
- The list marks the open task with a selected background, and says "selected" to a screen reader.
- Tapping another row changes the detail pane. The list keeps its scroll position.
- **Unsaved edits are never lost.** Before the app opens another task, or runs a list action on the open task, it saves the open draft. If the save is refused, the open task stays with its error and nothing else happens.
- **Save keeps the task open while it sits beside a list.** Save and "Try again" write the draft, and the task stays in the detail pane with no unsaved edits. Close, Escape and Back close it. Where the task covers the screen, and on phones, Save still closes the task.
- Close still offers Save, Discard and Cancel, as on a phone. Save in that dialog saves and then closes the task.
- While a dialog of the list beside the task is open, Back closes that dialog first. The task stays open.
- **A list action is never dropped.** If the user picks another screen or opens a link while the draft is being saved, the list action runs first, and then the newest request. On Android, a menu action chosen in the task runs after the list actions and before the newest request, and each step starts only when the one before has ended. The pane shows what the list action changed before the menu action starts. A step that can no longer run, for example because the task is in Trash, shows a message. A newer request still replaces an older one that waits. On Android, rows and stars ignore taps while a save runs, as in the rest of the app, so a second row tap in that moment does nothing.
- After a sync changes the open task, the detail pane reads it again if it has no unsaved edits.
- After a list action changes the open task, the detail pane reads it again. If the action removed the task, the pane shows the placeholder.
- **Going to another screen** (another navigation entry, another project, or Back out of a project) saves the open draft, closes the task, and then goes there. If the save is refused, the app stays on the current screen with the task and its error. Filters, sorting, folding a section, and capture do not close the task.
- **Links, widgets and notifications** follow the save-first rule while the task sits beside a list. While the task covers the list, today's phone behavior stays: the draft stays open and the incoming item waits.

## 6. Changing size

Folding, unfolding, rotating, and resizing a window keep all of these: the open task, unsaved text, keyboard focus, list position, the selected screen, and open dialogs.

- Two panes to one: an open task stays in front. Back shows the list. With no open task, the list shows.
- One pane to two: the list appears beside the open task, with its row marked.

## 7. The fold

A **separating fold** is a hinge that is bent or that hides pixels.

- Flat, the split ignores the crease.
- With a bent vertical fold, the list and the detail take one half each, and the split sits on the fold. No control sits on the fold.
- With a bent horizontal fold in a window 600 wide or more, the app uses one pane in the larger half.
- With a bent horizontal fold in a window narrower than 600, the screen keeps its full height. The list, the open task and other screen content run across the fold. Dialogs, sheets, drop-down lists, the Calendar day panel and the capture sheet stay inside one half. The tab bar and messages do not sit on the fold. If the space above or below the fold is under 260 high, the app uses one pane in the larger part.
- Scrolling lists may run across a flat crease.

## 8. Dialogs and capture

- On a wide window, capture and other sheets are centered cards, at most 560 wide. They do not span the window.
- A dialog that belongs to the detail pane is centered on that pane. With a bent fold, every dialog stays inside one half.
- Full-width buttons stop growing at 480.

## 9. Keyboard and pointer

- Up and Down move through the list, Return opens the task, and Escape closes the open task.
- Existing shortcuts keep working in every layout.

## 10. Checks

Both apps have a unit test for the pane rule at these sizes: 390x844, 466x678, 669x951, 951x669, 750x832, 851x883, 800x1280, 1280x800, 834x1210, 1210x834.

On a simulator or emulator, each app also proves:

1. Type into a task, fold, unfold and rotate. The text, the focus and the open task survive.
2. Type into a task, then tap another row. The first task holds the text.
3. A refused save keeps the first task open.
4. Every navigation entry is reachable at every size.
5. No control crosses a bent fold. In a window narrower than 600 with a horizontal fold, this covers fixed controls: the top bar, the tab bar, messages, dialogs and sheets. Screen content may cross.
