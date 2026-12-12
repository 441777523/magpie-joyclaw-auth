# Changelog

All notable changes to **magpie-joyclaw-auth** are documented in this file.

## [0.1.7] - 2026-12-13

### Added
- **Midnight 0-point auto-claim (Beijing Time `UTC+8`)**: `auth.usage` automatically triggers pure-HTTP `report-client-wakeup` once per Beijing day as soon as a 0-point balance is observed after midnight (with per-account deduplication, 5-minute failure cooldown, and cross-midnight reset), and `auth.loader().fetch` also auto-claims and retries once if the first post-midnight chat request hits `403/1058`.
- **Stable account identity (`auth.same`)**: Added `auth.same(a, b)` matching by `uid` / `ptKey` / `apiKey` so renaming an account note (`accountId`) no longer creates duplicate entries.

### Fixed
- **Issue #2 / HTTP 200 `code: 0` missing key (`B0`)**: `exchangeApiKey()` and `fetchUserAmount()` now validate required `data` fields and key shape (`JoyClaw-...`) and return explicit errors instead of echoing upstream `"成功"` as a failure reason.
- **Separate chat Key vs optional `ptKey` state (`B1`)**: Method 2 validates final `apiKey` shape and drops invalid/expired optional `ptKey` instead of persisting it; `readUsage()` distinguishes expired `ptKey` from expired chat API Key so an expired `ptKey` never marks a working chat account as signed out.
- **Chat error classification & `Retry-After` preservation (`B5`, `B12`, `B4`)**: Normal `200` JSON completions containing words like `"insufficient"` and non-quota `403` permission errors are no longer misclassified as `429` insufficient points; true `429` responses preserve `Retry-After`; string business codes (`"401"`/`"403"`) and `HEAD`/`204`/`304` null-body responses are handled cleanly without throwing `TypeError`.
- **SSE & non-streaming assembly hardening (`B2`, `B6`)**: Unexpected non-SSE responses (e.g. HTML/WAF pages) and empty SSE streams now return explicit `502` errors instead of synthetic empty `finish_reason: "stop"` completions; `sseToJson()` guards against `data: null` and aggregates multiple `choices` by index; streaming sanitizer drops trailing frames after `[DONE]` and only appends `[DONE]` when valid data was received.
- **Check-in balance & status accuracy (`B7`)**: `runJoyClawCheckin()` separates observed balance delta from upstream `report-client-wakeup` record IDs, distinguishes network/503 errors from expired `ptKey`, and avoids fabricating balance numbers when follow-up balance queries lag or fail.
- **Usage cache & display accuracy (`B8`)**: Cache keys now include `ptKey` and `accountId`, invalidate across Beijing midnight, deduplicate concurrent cold reads, honor `force`/`refresh` and `signal`, treat `null` points as unknown (not `0`), and keep tiny positive balances below `100%` used.
- **Conservative multi-account import grouping (`B9`)**: `auth.import()` resolves UID via `userInfo` before grouping by stable `userId` or matching `ptKey`, keeping ambiguous files separate instead of stitching unrelated credentials.
- **AbortSignal composition, logout guard, transport injection & model overrides (`B3`, `B11`, `B13`, `B14`)**: Added Node 20-compatible timeout + caller `AbortSignal` composition; `loader().fetch` returns `401` immediately on logout instead of falling back to stale snapshots; all upstream calls honor injected `fetchImpl`; `mergeLocalModels()` respects explicit `toolCall: false` and ignores non-positive token limits.

## [0.1.6] - 2026-12-11

### Fixed
- **SSE streaming response headers (`error decoding response body`)**: `joyclawFetch()` now strips upstream `content-encoding` and `transfer-encoding` headers (in addition to `content-length`) when piping through the decoded UTF-8 SSE sanitizer, and sets explicit `text/event-stream; charset=utf-8` + `cache-control: no-cache` headers.
- **HTTP 200 business `code: 401` on chat completions**: `joyclawFetch()` now maps upstream HTTP 200 `{ code: 401 }` responses to HTTP `401` with `X-Magpie-Sign-In: expired` instead of `502`.
- **Credential parsing & Method 2 optional `ptKey` guard**:
  - Prioritized `env.PT_KEY` / `ptKey` over generic `token` fields (avoiding accidental match on `gateway.auth.token` in concatenated `joyteam.json` uploads) and widened `JoyClaw-...` character matching to preserve base64-style characters (`/`, `+`, `=`).
  - Rejected JD shopping web cookies (`app_open...` / `AAJ...`) pasted into Method 2's optional `ptKey` field with clear guidance instead of saving an unusable `ptKey`.

## [0.1.5] - 2026-12-11

### Fixed
- **Uploaded JoyClaw config files failed to add**: `parseCredentialInput()` now parses JoyClaw desktop JSON config files (`team-auth.json`, `team-user.json`, `joyteam.json`, `models.json`, including multi-file uploads/concatenated text) directly in both sign-in prompts and Magpie's native `auth.import(texts)` hook.
- **Misleading JD shopping web cookie hint & silent broken API Key saves**:
  - Clarified prompts that JoyClaw requires the 32-char hex `ptKey` from the JoyClaw desktop state directory (not JD shopping website `app_open...`/`AAJ...` cookies), and surfaced actionable Chinese guidance when a web cookie is pasted.
  - Updated `API Key` sign-in (`methods[2]`) to automatically exchange a pasted 32-char JoyClaw `ptKey` (or uploaded config JSON) into a real `JoyClaw-...` API Key instead of saving an unusable credential, while rejecting invalid web cookies cleanly.
- **HTTP 200 business `code: 401` expiry detection**: `fetchUserInfo()`, `exchangeApiKey()`, `fetchUserAmount()`, and `reportClientWakeup()` now recognize `agentrs.jd.com`'s HTTP 200 `{ code: 401 }` responses as `signIn: "expired"` and guard against invalid multiline HTTP header values.

## [0.1.4] - 2026-12-10

### Documentation & Community
- Added full 1:1 aligned English documentation (`README_EN.md`) alongside Chinese `README.md` with cross-language navigation.
- Added official QQ community group (`1103202551`) badges and Community & Support sections across Chinese and English READMEs.
- Synced updated docs to npm (`0.1.4`).

## [0.1.3] - 2026-12-05

### Fixed
- **Sign-in failure across all 3 auth methods (`joyclaw's sign-in gave nothing to finish it with`)**:
  - Updated local JoyClaw desktop import (`methods[0]`) to conform to Magpie's OAuth host contract: `authorize()` now returns immediately (`opened: true`, `method: "auto"`, `url: ""`) without opening a browser or blocking on network I/O, and performs local credential discovery / key exchange inside `callback()`.
  - Updated `ptKey` sign-in (`methods[1]`) and `API Key` sign-in (`methods[2]`) to `type: "api"` with password prompts (`keyAsked: true`) so Magpie renders the input form cleanly without triggering the OAuth browser flow or duplicate key fields.
- **Removed no-op `auth.refresh()` stub**: Eliminated the stub returning `undefined` that caused Magpie's `keepsAlive` background renewal loop to treat accounts as failing renewal.
- **Usage sign-in state recovery**: Omitted redundant `signIn: "kept"` on clean `usage()` responses so accounts recover cleanly after transient 401 errors.

### Improved
- **Broader local JoyClaw desktop state discovery**: `discoverLocalJoyClaw()` now also checks `joyteam.json` (`env.PT_KEY` and `models.providers["custom-ai-api-jdcloud-com"]`) and Windows `%LOCALAPPDATA%\JoyClaw\state` in addition to `team-auth.json`, `team-user.json`, and `agents/*/agent/models.json`.
- **Flexible token parsing**: Added `normalizePtKey()` and `normalizeApiKey()` so pasted `pt_key=...;` cookie strings, `ptKey=...`, quotes, or `Bearer ...` prefixes are automatically parsed cleanly.
- **Cancellation support**: Forwarded Magpie's abort `signal` into login API requests so cancelling a sign-in aborts in-flight HTTP calls promptly.

## [0.1.2] - 2026-12-04
- Switched daily 10,000-point check-in (`auth.checkin`) to pure HTTP (`POST /api/saas/joyclawbase/v1/report-client-wakeup`, `triggerMoment: "daily_first_wakeup"`) — works cross-platform without launching the JoyClaw desktop client.
- Added one-time startup cleanup for legacy `0.1.0` temp instance folders (`magpie-joyclaw-instances`).

## [0.1.1] - 2026-12-03
- Made background JoyClaw desktop launch strictly opt-in (`JOYCLAW_AUTO_LAUNCH=1`), moved off-Windows isolated dirs to user data dirs with `0700`/`0600` permissions, and cleaned seeded auth files immediately after check-in.

## [0.1.0] - 2026-12-03
- Initial release: local JoyClaw import, `ptKey` exchange, API Key sign-in, real-time points card, SSE sanitization, and 4 verified JoyClaw chat models (`Kimi-K2.5`, `DeepSeek-V4-Flash`, `DeepSeek-V4-pro`, `JoyAI-1.3T`).
