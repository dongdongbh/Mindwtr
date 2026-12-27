# Sync encryption format upgrade

The v1.3.9 upgrade changes the authenticated container version to 2. The `MWENC1` magic and header layout remain unchanged. The associated data is the header followed by UTF-8 `mindwtr-sync:2`, a NUL separator, the role, another NUL separator, and the logical identity. Primitive callers must supply the context explicitly.

| Role | Logical identity |
| --- | --- |
| `document` | `data.json`, including its backup and recovery generations |
| `attachment` | Canonical relative `attachments/...` cloud key |
| `recovery` | Stable original relative artifact name for retained transition generations, the final name of an encrypted leftover temp file (`data.json.enc.tmp.stale-...`), opaque keyed archive identifier, or `legacy-inventory` for the recovery inventory |

Version 1.4.1 encrypted leftover temp files with the `document` identity. Recovery, a passphrase change and turning encryption off still open such a file under its leftover name. The reader of `data.json.enc` accepts only the `document` identity, and no released reader of `data.json.enc` accepts a leftover that has the `recovery` identity. Version 1.4.1 on a phone keeps a leftover with the `recovery` identity unchanged, and its encryption changes still finish.

Normal readers reject version 1 and reject plaintext attachments while encryption is enabled. The explicit upgrade is the only legacy-decryption path. It uses a durable canonical local library, reads and validates `data.json.enc` before listing or downloading remote attachments, compares the remote document against that library without adopting remote data, and verifies referenced attachment bytes against trusted local hashes. A plaintext attachment can be upgraded only after that hash check. Missing, unreadable, fallback or mismatched sources stop the operation.

When `data.json.enc` decrypts and parses validly but differs from the trusted local copy, the upgrade stops immediately with a count-only difference summary (`reason=document-mismatch`, `canPublishTrustedLocal=true`) before downloading attachments. The UI then offers an explicit secondary confirmation (**Upgrade using this local library**, `allowTrustedLocalPublish: true`). That confirmation still never adopts or merges legacy remote document data, still archives every existing legacy remote file into `.mindwtr-legacy-*.bin` and `.mindwtr-legacy-inventory-*.json.enc`, and still requires every referenced remote attachment to match its trusted local `fileHash`. After the upgrade publishes the trusted local library in format 2, other devices run normal format-2 sync to merge their changes. Missing/invalid remote documents, local changes during upgrade, and missing or mismatched attachment hashes always refuse (`canPublishTrustedLocal=false`).

### Which remote files the upgrade keeps

The upgrade never deletes an attachment that a known library may still need and that it can verify. It decides per remote attachment:

| Remote attachment | Result |
| --- | --- |
| Referenced by the trusted local library | Must match its local `fileHash`, or the upgrade refuses before any write. Rewritten in format 2. |
| Referenced only by the remote library being replaced, already format 2, opens under its own name with the key, and matches the remote `fileHash` when there is one | Kept in place without a rewrite. Another device that still has the task merges it back through normal sync, and the file is still there for it. |
| Referenced only by the remote library, format 1 or plaintext, and its bytes match the remote `fileHash` | Rewritten in format 2 and kept. |
| Referenced only by the remote library, any other case: no hash on a format 1 or plaintext file, a different hash, or bytes that do not open with the key | Archived, then removed. Format 1 does not bind a file to its name, so without a hash match two swapped format 1 files could be sealed under the wrong names. A plaintext file is never rewritten as authenticated data without a hash match. If the owning device still has the file, its attachment presence check clears the cloud reference and uploads it again in format 2. |
| Referenced by neither library, format 2, and opens under its own name with the key | Kept in place. This covers a file whose task another device has not published yet, and a file kept by an earlier run whose cleanup was interrupted. |
| Referenced by neither library, any other case | Archived, then removed. |

Only a wrong key or an unreadable format counts as "does not open". Any other error while opening a file, such as a crypto bridge that is busy, stops the run before any remote write.

Every non-canonical document entry (`data.json`, `data.json.bak`, `data.json.enc.bak`) is archived and then removed. All removals run only after `data.json.enc` is published, and a remote change seen before publication stops the run with no removals. Normal sync deletes remote attachment files only for attachment tombstones, so files kept here stay on the server until a library deletes them.

The desktop source reader opens canonical SQLite read-only without initialization, migration or JSON/backup fallback. Mobile source readers use their canonical SQLite adapter. File Sync keeps its existing lease through the operation; other transports retain conditional-write and mutation-fence checks. Publication of the new canonical document follows attachment verification and preservation of the old artifacts. An incomplete upgrade can be retried; ordinary sync cannot bypass its transition journal. A retry finishes locally, with no remote write, when every remote entry is already version 2 and opens with the derived key: another device finished the upgrade, or this device's own run finished remotely before its local state was saved. It saves the key, clears the journal, and lets the next ordinary sync merge the libraries. If any remote entry is still version 1 or does not open with the key, the retry keeps the document-match requirement.

This upgrade requires an encrypted canonical document matching the trusted local library. It does not automatically repair older incomplete enable or passphrase-change operations, mixed-key histories, or a partially enabled location with only a plaintext canonical document and legacy encrypted attachments. Those states refuse without deleting bytes and require assisted reconciliation from trusted local copies and retained artifacts. Retrying an old transition is not permission to bypass version-1 rejection.

## Retained recovery material

The upgrade preserves the exact original bytes inside encrypted recovery containers. This includes original encrypted bytes, which are wrapped again rather than reinterpreted. Plaintext originals are never left as plaintext recovery archives.

- `.mindwtr-legacy-<archive-id>.bin` authenticates with recovery identity `<archive-id>` and unwraps to the exact original artifact bytes.
- `.mindwtr-legacy-inventory-<inventory-id>.json.enc` authenticates with recovery identity `legacy-inventory`. Its decrypted JSON maps the stable original relative name to `preservedName`, `sourceSha256` and `encoding=recovery-v2`.
- Archive and inventory identifiers use domain-separated HMAC-SHA256 under the upgrade key. Unkeyed original content hashes remain inside the encrypted inventory, so filenames do not expose dictionary-testable plaintext fingerprints. Existing archive and inventory names are verified, never overwritten. Ephemeral provider handles are not recovery names.
- Normal sync, cleanup, recovery discovery, passphrase changes and encryption disabling exclude these reserved historical files. Retain the passphrase used for the upgrade even after changing the active passphrase.

## Assisted recovery

Work on a separate copy of the complete sync folder with automatic sync stopped. Never restore directly over the active canonical document.

Use `inspectSyncArtifact` and `deriveSyncKeyMaterial` from `packages/core/src/sync-crypto.ts` with the upgrade passphrase and the retained container's own salt/KDF parameters. Authenticate the inventory with `decryptSyncArtifact` using its recovery context, and verify its keyed inventory identifier using the format’s domain-separated HMAC. For each selected entry, authenticate the archive with its opaque archive identifier as the recovery identity and verify the recovered bytes against `sourceSha256`.

Treat recovered names and contents as untrusted historical evidence. Validate names as relative paths without traversal, device paths or absolute prefixes before writing them into a separate empty recovery directory. Unwrapping restores the original bytes, which may still be encrypted under their original historical format/passphrase. It does not certify those historical documents as safe to merge. Inspect and reconcile them against trusted local copies before any import or publication. No automatic restore or legacy-format fallback is provided.

The provider's own version history is separate and remains subject to its original encryption and retention rules. The archives require additional storage; transport capacity checks must include the recovery wrapper and encrypted inventory before mutation.
