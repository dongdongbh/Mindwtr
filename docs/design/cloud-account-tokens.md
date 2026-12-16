# Design note: several tokens per Cloud account

**Goal:** Let one self-hosted Cloud account have several tokens, so each device or the MCP server has its own secret, one token can be revoked alone, and a leaked token can be replaced without moving files.

**Status:** Implemented in `apps/cloud` (`server-auth.ts`, `server-request.ts`).

## Syntax

Each entry in `MINDWTR_CLOUD_AUTH_TOKENS` (also `MINDWTR_CLOUD_AUTH_TOKENS_FILE` and the legacy `MINDWTR_CLOUD_TOKEN` variables, which feed the same parser) is one of:

- `TOKEN`: the account key is `sha256(TOKEN)`. This is the old behavior. Existing configs keep their accounts and files. N plain tokens stay N accounts.
- `TOKEN@ACCOUNTKEY`: TOKEN opens the account whose key is ACCOUNTKEY. ACCOUNTKEY is 64 lowercase hex characters: the sha256 of that account's first token (`printf %s "$FIRST" | sha256sum | cut -d' ' -f1`). `@` is not allowed in a token, so the split is unambiguous.

Examples:

- Rotate a leaked token: replace `OLD` with `NEW@<sha256(OLD)>` and restart.
- Rotate with an overlap: set `OLD,NEW@<sha256(OLD)>` and restart, move each client to NEW, then set `NEW@<sha256(OLD)>` and restart. OLD's own account key is `sha256(OLD)`, so both tokens open one account during the overlap.
- Per-client tokens: `PHONE@K,LAPTOP@K,MCP@K`.
- Revoke one client: remove its entry and restart. The removed token gets 401.

## Rules

1. `withNamespace` resolves the account in one place with `resolveAccountKey`. In allowlist mode the key comes from the matching entry. The check compares the token digest with every allowed digest using `timingSafeEqual` and does not stop at the first match. In any-token mode (`MINDWTR_CLOUD_ALLOW_ANY_TOKEN`) the key stays `sha256(token)`.
2. Everything after `withNamespace` uses `ctx.key`, the account key: the data file, the write lock, the rate-limit key, attachments, the calendar feed and capture tokens. Two tokens of one account share one write lock, so their writes cannot interleave. Auth-failure rate limits and the `.ics` rate limit still hash the presented secret, because they limit a secret, not an account.
3. `allowedAuthTokens.keys` is the set of account keys. The startup calendar-feed prune and the capture-token check use it, so after a rotation the account's feed and capture tokens keep working.
4. Startup fails with a message that names the entry number only (never a token or a key) when: one token is listed with two different accounts (also plain `T` together with `T@K` where K is not `sha256(T)`); an account key is not 64 lowercase hex characters; either side of `@` is empty; an entry has more than one `@`. The same token listed twice with the same account is accepted once.
5. A `TOKEN@ACCOUNTKEY` entry must name an account that already exists in the data directory (`<key>.json` or `<key>/`), or the account of a plain token in the same list. Otherwise the server refuses to start, before the calendar-feed cleanup runs. The message names the entry number. A brand-new account starts with a plain token; later tokens join it with `@`.
6. A token that is not in the allowlist gets the usual 401 and never creates an account.
7. The startup line `token auth allowlist enabled` logs `allowedTokens` and `accounts` counts only.

## Why config grouping and not an API

- **The first token can be rotated without moving files.** The account key stays the hash of the first token forever, and the new token simply points at it.
- **No new mutable state.** The allowlist stays the single source of truth. An API would need a stored token table, its own access control and its own recovery path.
- **Restart-based changes fit how operators already manage this secret** (env var or Docker secret file).

## Known limits

- A wrong account key stops startup (rule 5). A new token written as a plain token is not caught: it opens a new empty account. If OLD is then removed, the startup cleanup deletes the real account's calendar-feed sidecar, so its feed URL stops working. The docs warn about this.
- All tokens of one account share one rate-limit budget.

## Out of scope

- Read-only or scoped tokens. Every allowlist token has full access.
- Adding or revoking tokens over HTTP, and any new stored state.
- Merging existing separate accounts.
