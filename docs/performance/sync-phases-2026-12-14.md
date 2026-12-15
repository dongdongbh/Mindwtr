# Where a sync spends its time, December 14, 2026 (Phase 1, measure only)

Status: host, engine and M4 measurements done. **No S23 or iPhone run yet** (see [Open items](#open-items)). No code changed.

## Result

- **On the phones, one JavaScript function is the largest single cost.** `hashStableSyncJsonPass` (`packages/core/src/sync-helpers.ts:433`) hashes the whole sync document one character at a time. At 5,000 tasks the document is about 2.8 million characters. One hash takes 1,396 ms in QuickJS on this Linux host, 1,100 ms in Bun's JavaScriptCore without JIT, and **128-137 ms in JavaScriptCore without JIT on the M4**. With JIT it takes 14-16 ms. JIT (just-in-time compiling) turns hot JavaScript into machine code. Android's QuickJS has none, and iOS does not allow it for app-owned JavaScriptCore.
- **The hash is 42-71% of every interpreter sync that does work** (host run without JIT, 5k). A merge cycle hashes the document 3 times. The first automatic check after any change hashes it once.
- **Merge is the second cost**, about 21% of a merge cycle. Stable JSON (the sorted text form of the document) is third, about 15%; a merge cycle builds it 5 times.
- **On WebDAV, a read check that finds no change never saves the fast-check state.** Until the device's next local write, every automatic sync then downloads the whole document and hashes it, instead of sending one HEAD request. The harness showed this after sync setup. At 5k each such automatic sync took 3,958 ms in the interpreter (two document hashes, 2.6 s) plus a 3.5 MB download. After one local write, the same sync took 33 ms.
- **Encryption more than doubles the interpreter cost.** Binary data crosses the native bridge as base64, encoded and decoded in JavaScript. An encrypted 5k manual no-change sync took 5.1 s instead of 1.2 s.
- **After any sync that changed data, the next automatic check re-reads the whole library.** Mobile keeps the last snapshot in memory only after a cycle that changed nothing. At 5k without JIT this check takes 2.4 s instead of 30 ms.
- **A merge cycle makes 13-14 WebDAV requests in a row.** Each one waits a full round trip: about 2 s at 150 ms per round trip. Two of them download the full document (3.5 MB at 5k).
- **Uploads use pretty-printed JSON**, about 25% more bytes than compact JSON.
- **Desktop (JIT engine) pays for different things:** network round trips, the full upload, and the native `save_data`/`get_data` calls. The hash is 7% of a desktop-style merge cycle. Desktop also calls `get_data` on every automatic cycle, because only mobile keeps the idle snapshot.

## Setup

- Source: `origin/main` at `bb45016bf`, worktree `/home/dd/worktrees/Mindwtr/perf-sync`.
- Fixture: a seeded synthetic library (`/home/dd/scratch/perf-sync/fixture.mjs`, seed 853). At 5k it has 4,749 live tasks after deleted ones are dropped, 50 projects, 6 areas, 3,001 checklist items and no attachments. All timestamps are in the past.
- Host harness: the Android bundle (`apps/android-native/scripts/build-bundle.mjs`) runs with a fake native bridge (SQLite through `node:sqlite`) and a WebDAV server on `127.0.0.1` with throwaway credentials. A trace hook records each `sync:*` section, each SQL statement and each HTTP request. Scripts: `/home/dd/scratch/perf-sync/` (`bench-host.mjs`, `sync-harness-main.mjs`, `agg.mjs`).
- Engines for the whole cycle: Node (V8 with JIT), Bun's JavaScriptCore with JIT, and Bun's JavaScriptCore with `BUN_JSC_useJIT=0`. QuickJS and the M4 were measured per pass (below).
- Samples: Node 10 warm samples per scenario at 1k and 5k. Bun without JIT 5 samples at 1k and 3 at 5k. Bun with JIT 5 samples at 5k. Every host run held `flock /home/dd/scratch/linux-heavy.lock`. Load averages are in each results file. The 150 ms delay run had a load of about 12 and is noisier.

### Two harness traps

- **`node:vm` makes globals slow.** The stock `apps/android-native/scripts/sync-harness.mjs` runs the bundle inside a `node:vm` context. There every global lookup (such as `Math.imul`) is about 60 times slower: the hash took 368 ms in a vm context and 6 ms in the main realm. All host timings here use a main-realm copy. Earlier host timings from the vm harness overstate JavaScript costs.
- **macOS ignores the `JSC_useJIT` environment variables, but a command-line `JSContext` runs without JIT anyway.** On the M4, a 50-million-step integer loop took 266-288 ms in a Swift `JSContext` program, 256-279 ms in the system `jsc` shell with `--useJIT=false`, and 15-30 ms in `jsc` with JIT. Setting `JSC_useJIT=0` or signing with the hardened runtime changed nothing. So the M4 `JSContext` numbers here, and those in the [iOS boot read](native-ios-boot-read-2026-12-11.md) report, are without JIT, as on iOS.

## Which sync runs which path

- **Automatic sync can skip work; manual sync cannot.** Android background sync (`backgroundSync`), the iOS foreground controller and desktop automatic sync pass `manual: false`, so they can take the fast check. A sync the user starts (`syncNow`, pull to sync, the desktop button) passes `manual: true` and always downloads the remote.
- **Fast check** (`trySkipUnchangedFastSync`): reads the local data, computes the local fingerprint (stable JSON plus the hash) and sends one HEAD request. If both fingerprints match the saved fast-check state, the cycle ends. When the last cycle's in-memory snapshot is still valid, the local part costs nothing.
- **Read check** (`trySkipUnchangedReadSync`): downloads the remote document, fingerprints both sides, and ends the cycle if they match.
- **Local-only upload** (`tryArmLocalOnlyUploadFastPath`): an automatic cycle with only local changes uploads without merging.
- **Full cycle**: lock-file fence, read local, read remote, merge, write local, write remote, attachments, refresh.

## Whole-cycle timings at 5,000 tasks, no network delay

Median wall time in ms. The share is the section's time divided by the wall time. "Hash" is the `sync:fingerprint` trace section. "Change check" is `sync:reconcileCheck`, which compares two change fingerprints (each one hashes a 400k-character list of revisions).

### Interpreter: Bun's JavaScriptCore without JIT on the Linux host

| Scenario | Wall | Hash | Merge | Stable JSON | Change check | Requests |
|---|---:|---:|---:|---:|---:|---:|
| Automatic, nothing changed since the last check | 30 | 0 | 0 | 0 | 0 | 1 |
| Automatic, first check after a sync that changed data | 2,374 | 1,300 (55%) | 0 | 299 (13%) | 419 (18%) | 1 |
| Manual, nothing changed (snapshot in memory) | 1,238 | 879 (71%) | 0 | 164 (13%) | 0 | 1 |
| Automatic, one local change (upload without merge) | 4,119 | 2,525 (61%) | 0 | 608 (15%) | 406 (10%) | 13 |
| Manual, one remote change | 7,978 | 3,414 (43%) | 1,689 (21%) | 1,213 (15%) | 387 (5%) | 13 |
| Automatic, one remote change | 7,987 | 3,891 (49%) | 1,675 (21%) | 1,224 (15%) | 0 | 14 |
| Manual, one local change | 7,591-16,025 | 4,502 | 2,675 | 2,571 | 423 | 14 |
| First sync, empty device joins a 5k remote | 5,672 | 2,390 (42%) | 278 (5%) | 926 (16%) | 0 | 38 |
| First upload, 5k device to an empty folder | 4,763 | 2,399 (50%) | 201 (4%) | 454 (10%) | 645 (14%) | 8 |

The manual local-change cycles had idle gaps in 2 of 3 samples (wall time far above CPU time; CPU was about 8,000 ms in all 3). Their section medians include those gaps, so use the remote-change rows as the clean merge-cycle figure.

At 1k the same shape holds at about one fifth of the time: a merge cycle takes 1.6-1.9 s, the first automatic check after a change 0.5 s, and a manual no-change sync 0.33 s. The hash is 38-71% of each.

**How this maps to the phones.** Bun's interpreter on this host is slow: the M4 interpreter runs the same passes 5.5-8.7 times faster (table below). So these absolute times overstate the iPhone. The shares hold roughly, with the hash a little smaller on Apple chips. At M4 speed a 5k merge cycle is about 0.9 s of JavaScript: 3 hashes (about 390 ms, 45%), the merge (290 ms, 33%), 5 stable JSON builds (150 ms, 17%) and 2 change fingerprints (44 ms). The [iOS boot read](native-ios-boot-read-2026-12-11.md) found the phone about 4 times slower than the M4 on its boot read, so an iPhone 12 merge cycle is likely 2-4 s at 5k. QuickJS on this host is about 1.2-1.3 times slower than Bun's interpreter. The S23's speed relative to this host is not known yet.

### Engines with JIT (desktop stand-ins)

| Scenario | JavaScriptCore with JIT | V8 (Node) |
|---|---:|---:|
| Automatic, nothing changed, snapshot in memory (mobile only) | 10 | 12 |
| Automatic, first check after a change; **every desktop automatic cycle** | 216 | 356 |
| Manual, nothing changed | 103 | 135 |
| Automatic, one local change | 346 | 545 |
| Manual, one remote change | 833 | 1,569 |

With JIT the hash is 59 ms of an 833 ms merge cycle (7%). The largest sections are merge (197-206 ms), stable JSON (126-131 ms) and the store snapshot copy (84 ms).

## Network round trips

A merge cycle makes 13-14 requests one after another: 2 full GETs of `data.json`, about 9 GETs of the lock file `.mindwtr-sync-fence-v1.json`, a lock PUT and DELETE, and the document PUT. The test server can add a fixed delay to every request. Medians on Node at 5k:

| Scenario | No delay | 50 ms per request | 150 ms per request |
|---|---:|---:|---:|
| Manual, one local change | 1,571 | 2,156 | 3,545 |
| Manual, one remote change | 1,569 | 2,146 | 3,434 |
| Manual, nothing changed | 135 | 183 | 283 |
| Automatic, nothing changed | 12 | 57 | 167 |

Each request adds its full delay: a merge cycle waits about 13 times the round-trip time.

| Payload at 5k | Bytes |
|---|---:|
| Full document download (each of the 2 GETs) | 3.5 MB |
| Upload after a one-task change (pretty JSON, `JSON.stringify(data, null, 2)`) | 3.6 MB |
| Same document as compact JSON (measured at 1k: 585 KB vs 778 KB) | about 25% smaller |

Pretty-printing happens in `webdav.ts:528`, `cloud.ts:362` and `mobile-file-sync.ts:860`.

## Engine microbenchmarks at 5,000 tasks

Median ms per call, each core pass timed alone on the same fixture.

| Pass | QuickJS, Linux host | Bun JavaScriptCore, no JIT, Linux host | JavaScriptCore, no JIT, M4 | V8, Linux host | Bun JavaScriptCore, JIT, Linux host |
|---|---:|---:|---:|---:|---:|
| Whole-document hash (`fingerprintStableSyncJsonPass`) | 1,396 | 1,100 | 128-137 | 14 | 16 |
| Merge, nothing changed | 2,082 | 1,582 | 283-303 | 468 | 215 |
| Stable JSON (sanitize, normalize, stringify) | 205 | 172 | 29-32 | 38 | 24 |
| Change fingerprint (`computeSyncChangeFingerprintPass`) | 238 | 184 | 23-25 | 7 | 5 |
| `JSON.parse` of the pretty document | 31 | 6.5 | 6 | 13 | 6.5 |
| `JSON.stringify` pretty | 43 | 6 | 1.5 | 9 | 5 |

QuickJS is the vendored engine (`apps/android-native/android/third_party/quickjs-wrapper/quickjs`) built with `gcc -O2`. The M4 column is a Swift `JSContext` program, 3 runs (scripts in `/home/dd/scratch/perf-sync/mac/`). At 1k in QuickJS: hash 282, merge 420, stable JSON 41, change fingerprint 48.

## Work per cycle at 5k

Counted with a marked copy of the bundle, tagged with the sync step that was running. "Document" means the 2.8-million-character stable JSON.

| Scenario | Stable JSON builds (step) | Document hashes (step) | Change-fingerprint hashes |
|---|---|---|---:|
| Merge cycle, remote change | 2 read check, 1 write local, 2 write remote | 2 read check, 1 write local | 2 |
| Merge cycle, local change | 2 read check, 3 write remote | 2 read check, 1 write remote | 2 |
| Automatic, one local change | 1 fast check, 1 write remote | 1 fast check, 1 write remote | 2 |
| Automatic, first check after a change | 1 fast check | 1 fast check | 2 |
| Manual, nothing changed | 1 read check | 1 read check | 0 |

- **The 2 read-check hashes only compare two strings that are both in memory** (`sync-run.ts:1522-1525`): the local and the remote stable JSON. In a merge cycle they differ, and the local fingerprint is computed again after the merge. That later hash (in write local or write remote) is the one saved in the fast-check state.
- **All 5 builds go through `stableDocument` (`sync-run.ts:1593`)**, which caches by object identity. Each build is for a different object, so the cache never hits. The remote write builds the previous remote copy and the new remote document (`sync-run.ts:1318`) to skip an unchanged upload.

## WebDAV fast-check state is not saved after a read check

- **What happens.** `trySkipUnchangedReadSync` calls `recordFastSyncState(localData, { allowRemoteFingerprintRead: false })`. That needs a remote fingerprint from `io.getCachedRemoteFingerprint()`, and for WebDAV this always returns `null` (`sync-backend-io.ts:253`; only Dropbox returns its revision). So the state is not written.
- **What the harness showed.** After setting up a new folder (a first upload plus two manual syncs), every automatic sync downloaded the full document. The saved state still belonged to the old folder. After one local change was uploaded, the next automatic syncs sent only a HEAD. At 5k, medians of 2 each:

| Engine | Automatic sync before the first local write | After it |
|---|---:|---:|
| Bun interpreter | 3,958 ms, 3.5 MB download | 33 ms, HEAD only |
| Bun JavaScriptCore with JIT | 276 ms, 3.5 MB download | 10 ms |
| Node | 407 ms, 3.5 MB download | 10 ms |

- **Who is affected.** A WebDAV device whose saved state does not match, with no local edits: after setup, or after the remote file got a new ETag with the same content. Each automatic sync then costs a full download plus parse, stable JSON and hash, until the next local write.
- **Possible fix.** The GET that the read check makes returns the document's strong ETag with the body (`webdavDocumentVersion.strongEtag`). Using it as the cached remote fingerprint, the way Dropbox uses its revision, lets the read check save the state. The ETag belongs to the same response as the compared body, so no race is added.

## Encrypted WebDAV

Encrypted sync stores `data.json.enc` and uses the same request pattern. Medians at 5k (Bun interpreter: 3 samples; Node: 5 samples):

| Scenario | Plain, interpreter | Encrypted, interpreter | Plain, Node | Encrypted, Node |
|---|---:|---:|---:|---:|
| Manual, nothing changed | 1,238 | 5,148 | 135 | 553 |
| Manual, one local change (merge cycle) | about 8,000 CPU | 18,907 | 1,571 | 2,668 |
| Automatic, one local change | 4,119 | 7,780 | 545 | 923 |
| Automatic, first check after a change (no remote read) | 2,374 | 2,414 | 356 | 321 |

- **The extra time is base64 work in JavaScript.** Binary data crosses the native bridge as base64 text, and the bundle's polyfill encodes and decodes it one character at a time (`toBase64` and `fromBase64`, `apps/android-native/bundle/host-polyfills.js:530-560`). A V8 CPU profile of the encrypted manual no-change sync put `toBase64` and `fromBase64` at the top of the bundle's own code, after garbage collection.
- An encrypted read passes the 3.5 MB body through `fromBase64` (line 975), then `toBase64` into the native decrypt call (line 1101), then `fromBase64` again on the reply (line 1104). An encrypted upload does the reverse. In the interpreter that adds about 3.9 s to a read and about 3.7 s to an upload at 5k.
- The AES decryption itself is native and cheap. The harness's "enable encryption" step took 53 s in the interpreter, but that was Argon2 running in the harness's own JavaScript; the phones run Argon2 natively, so that number does not apply.

## Desktop

- Desktop runs the same core cycle on JavaScriptCore with JIT (the "JIT" table above: about 0.8 s of JavaScript per 5k merge cycle).
- Storage is native Rust over IPC. The [startup data read](desktop-getdata-2026-12-11.md) measured `get_data` at about 200 ms for 10k tasks. The [full save](desktop-save-2026-12-12.md) measured `save_data` at about 1,000 ms for 10k tasks; its fix cut the merge step inside it from 338 ms to 62 ms. A merge cycle that changes data calls both.
- **Every desktop automatic cycle calls `get_data`, even with no change.** `readLocalDataForSyncCycle` reuses an in-memory snapshot only when `policy.carryIdleCycleSnapshot` is set, and only `mobile-sync-service.ts:1050` sets it. So a desktop no-change automatic cycle is the 216 ms row with `get_data` in place of the harness's SQLite read: roughly 200-300 ms at 5k. Desktop automatic sync runs on window focus (at most every 30 s), every 15 minutes, and 5 s after a data change.
- The desktop app itself was not timed. A Tauri run needs a fresh benchmark build, and the WebDAV password needs a keyring inside the test profile.

## Ranked costs and proposed fixes

### Android and iOS (interpreter)

Gains are measured as time removed at 5k with Bun's interpreter on the Linux host. Divide by about 5-9 for the M4; the iPhone 12 is likely in between.

| Rank | Cost | Proposed fix | Gain per scenario | Risk |
|---:|---|---|---|---|
| 1 | The document hash, computed in JavaScript (42-71% of every cycle that does work) | A native hash call (for example SHA-256 in Kotlin and Swift), with the JavaScript hash as the fallback; new fingerprint prefix `stable-v3` | Merge cycle −3.3 to −3.8 s (about 45%). First check after a change −1.3 s (55%). Local upload −2.5 s (61%). Manual no-change −0.9 s (71%) | Low to medium. One extra full sync after the upgrade, because the saved fingerprint changes. Adds a bridge call; on iOS it is a `CoreHost` binding, not scheduling; coordinate with fix-1682 |
| 2 | WebDAV read check never saves the fast-check state | Cache the GET's strong ETag as the remote fingerprint | For an affected device, each automatic sync goes from a full download plus about 4.0 s (two document hashes, stable JSON, change check) to one HEAD (about 30 ms) | Low to medium. Weak ETags must stay excluded |
| 2b | Encrypted sync: base64 encode and decode of the whole document in JavaScript, 3 passes per read | Decrypt from the native response without returning to JavaScript, or pass bytes without base64 | About −3.9 s per encrypted read and −3.7 s per encrypted upload; an encrypted merge cycle does both | Medium. Bridge change on both platforms; encryption is a guarded area |
| 3 | First automatic check after any sync that wrote data re-reads and re-fingerprints the library | Carry the snapshot and its fingerprint out of a cycle that wrote, once the write is confirmed | 2.4 s → about 30 ms on that check | Medium. The snapshot must equal what is on disk; that is why the code refuses today |
| 4 | Merge of a library where almost nothing changed (about 21%) | Skip unchanged entities before computing content signatures (an earlier profile found signature-cache hits of only 4.6%) | Likely −1 s or more per merge cycle | Medium to high. Merge rules (revision guard, tombstones) are a guarded area |
| 5 | Read check hashes both sides only to compare them | Compare the two stable JSON strings with `===`; hash only when the result is saved | Merge cycle −2.2 to −2.6 s; manual no-change about −0.6 s (the local string must be built instead). Nothing for the fast-check cases. Small once rank 1 lands | Low. Pure JavaScript; string equality is exact |
| 6 | Stable JSON built 5 times per merge cycle (about 15%) | Reuse the read-check strings in the write steps | About −0.5 s per merge cycle | Low |

Ranks 1 and 5 overlap: rank 1 removes most of the hash time in every scenario, and rank 5 is the pure-JavaScript option for merge cycles only.

### All platforms (network and payload)

| Rank | Cost | Proposed fix | Gain | Risk |
|---:|---|---|---|---|
| 7 | 13-14 sequential WebDAV requests per merge cycle, 2 full downloads | Conditional GET (`If-None-Match`) for the second download; fewer repeated lock-file reads where the fence is already confirmed | 0.3-1.5 s per merge cycle at 50-150 ms per round trip, and 3.5 MB less download | Low for the conditional GET; high for the fence part (it protects concurrent writers) |
| 8 | Pretty-printed uploads | Upload compact JSON | About 25% fewer bytes per upload (0.9 MB at 5k) | Low. Readers accept both |

### Desktop

| Rank | Cost | Proposed fix | Gain | Risk |
|---:|---|---|---|---|
| 9 | `get_data` plus fingerprint work on every automatic cycle | Turn on `carryIdleCycleSnapshot` for desktop | About 200-300 ms → about 10 ms per no-change automatic cycle | Low to medium; same snapshot rules as mobile |

Ranks 7 and 8 also apply to desktop and are its largest per-sync costs on a slow network.

## Measured results: fix 1 (WebDAV read-check fast-check state)

Host benchmark (`bench-host.mjs`, Bun interpreter `BUN_JSC_useJIT=0`, `EXTRA=1`, `SIZE=5000`, `SAMPLES=3`) on an empty-folder first-device setup (`UPLOAD = /dav/perf-up-5000`, where the initial compatibility probe returns `legacy-plaintext` before the first upload and later GETs return strong ETags):

| Scenario | Before | After |
|---|---|---|
| `settle` (2nd manual read check on existing folder) | 3,975.9 ms, 1 req, `down=3,680,781 B` | 3,970.7 ms, 1 req, `down=3,680,781 B` (manual always reads) |
| `settle-upload` (2x manual after `first-upload`) | 3,934.7 ms / 3,913.9 ms, 1 req, `down=3,683,666 B`, `sql=22` | 1,635.2 ms / 1,643.1 ms, 1 req, `down=3,683,666 B`, `sql=0` |
| `auto-upload-folder` (2x automatic no-change after `first-upload`) | 3,947.1 ms / 3,926.3 ms, 1 req, `down=3,683,666 B` | **29.4 ms / 29.7 ms, 1 HEAD req, `down=0 B`** |

- The first device on a newly created WebDAV folder is the exact case this fixes: saving the strong ETag from the no-change read check drops later automatic no-change syncs from ~3.94 s and 3.68 MB downloaded to ~29.5 ms and 0 bytes downloaded (one HEAD request).
- **S23 row not measured:** the existing S23 harness (`measure-sync-device.mjs`) edits remote tasks on every round rather than repeating no-change automatic syncs.

## Open items

- **S23 (Android): no device row.** APKs are built: `app-play-benchmark.apk` sha256 `68e3ea46f9dc968337f19dd66ee138594abe295fc19b4eb4ef44812c1a4eb9c7`, `app-play-benchmarkSeed.apk` sha256 `790ff903bd3c0cd2a1cf2bb7283301ed29f4a43cd26b54a7b4cb3dbab332845a`. The run waits on dd's approval to clear the installed benchmark package's data (`tech.dongdongbh.mindwtr.nativeclient.dev.benchmark`), which the repo's seed tool does.
- **iPhone: no device row.** The M4 interpreter numbers are the stand-in.
- **Fresh-process runs** (app restarted, nothing changed; 3 processes each at 5k): automatic sync 2,399 ms in the interpreter (hash 1,307 ms, 55%), 275 ms with JavaScriptCore JIT and 374 ms on Node, each with one HEAD. Manual sync 1,685 ms in the interpreter (hash 78%), 128 ms and 161 ms with JIT. A fresh process has no in-memory snapshot, so it pays the full local fingerprint. The first fresh-process batch was invalid: each bench process made new random WebDAV credentials (401s). The bench now keeps them, and its warm run ends with a local write so the saved fast-check state is current.
- **File backend:** not measured; the host harness has no file bridge. The ranked JavaScript costs are in the shared core and do not depend on the backend. The file backend has no HTTP requests.
- **Attachments:** the fixture has none. The attachment phases logged "skipped: no pending work" and cost about 5 ms.

## Other notes

- The earlier harness folder `/home/dd/scratch/perf853` no longer exists. Only the worktree `/home/dd/worktrees/Mindwtr/perf853` remains, with uncommitted iOS marker code. No earlier S23 sync numbers were found.
