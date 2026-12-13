# Mindwtr Unreleased

Changes collected since the latest stable release.

- Desktop: Convert to Section now shows what it made. The app opens the project, scrolls to the new section and outlines it for a moment. The message names the section and the project, for example "Created section "Plan the move" in Home", and has Undo. Before, the task just disappeared, and the new section sat at the bottom of the project, often out of sight.
- Self-hosted Cloud: the Docker image is much smaller, about 190 MB on disk instead of 1.8 GB (61 MB to download instead of 386 MB). It now holds only the server, not the desktop and mobile dependencies. It also shuts down cleanly in under a second when Docker stops it (#1674).
