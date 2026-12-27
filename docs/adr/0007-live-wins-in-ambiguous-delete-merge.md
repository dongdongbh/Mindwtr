# ADR 0007: Prefer Live Data in Ambiguous Delete-vs-Live Merges

Date: 2026-04-14
Status: Accepted, extended 2026-12-26

## Context

ADR 0003 established revision-aware sync with tombstones and deterministic tie-breakers. Its original delete-vs-live rule preferred the tombstone when operation times were equal.

After more real-world sync traffic, that rule proved too aggressive around close-together edits and clock-skewed devices. Mindwtr 0.8.2 changed the shipped behavior and release notes to prefer live data in ambiguous delete-vs-live merges.

## Decision

We keep revision-aware sync, tombstones, and deterministic tie-breakers from ADR 0003, but change the delete-vs-live ambiguity rule:

1. Compare delete-vs-live conflicts using operation time (`max(updatedAt, deletedAt)` for tombstones).
2. If the two operations are more than 30 seconds apart, the newer operation wins.
3. If the two operations fall within the 30-second ambiguity window and one side has a higher revision number, the higher revision wins.
4. Otherwise, preserve the live item instead of letting the tombstone win by default.

This supersedes the delete-vs-live winner rule in ADR 0003.

### Extension for 1.4.2: the merged row

Rules 1 to 4 choose the state of the merged row: live, in Trash, or purged. Until 1.4.1 the merge then stored the winning copy as it was. Two live copies compare by revision and a live and a deleted copy compare by time, so three copies could win in a circle. A winner with a lower revision was also refused by the database guard, and the devices stayed different forever.

The rules above stay. When at least one copy has a revision, the merge now also does this for tasks, projects, sections, areas and people:

5. The merged row takes the highest revision of both copies.
6. A row that takes its revision from the losing copy keeps the revision of its own text. It is stored in `revBy` as `!<16 digits>:<device>`. Two copies compare their text by this text revision, then by `updatedAt`, then as before. `!` sorts before every device id, so 1.4.1 makes the same choice when two revisions are equal. A `backup-restore` row keeps its mark.
7. Two live copies keep the later `updatedAt`. Two deleted copies keep the later delete or purge.
8. A row in Trash keeps the text with the higher text revision. Its `updatedAt` and `deletedAt` are the time of the delete. For a section, the marks of an archived project move with the delete. A purged row keeps no text.
9. When both copies have a time more than 5 minutes ahead of the merge clock, a live and a deleted copy compare those times as written. In all other cases a far-ahead time counts as now, as before.
10. A time taken from the losing copy is never later than the merge clock.

The desktop save in Rust (`merged_row.rs`) follows the same rules, and `sync-entity-arbitration-parity.fixtures.json` checks both.

## Consequences

- The ADR set now matches the shipped 0.8.2 sync behavior and release notes.
- Near-simultaneous delete/live races are less likely to discard a valid live edit because of clock skew or stale delete propagation.
- With correct clocks, the order in which copies meet no longer changes the state of a row when the changes are more than 30 seconds apart. It can still change which text wins when three different copies meet.
- A live copy that 1.4.1 kept on one device by accident moves to Trash after the update, with its text.
- A purge keeps no text, so an edit within 30 seconds of a purge with a higher revision is lost, as before.
- Delete/live ambiguity remains a behavioral sync rule: future changes still require explicit ADR and test updates.
