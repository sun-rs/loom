# Accounts

`loom accounts --json` reads the project's masked quota snapshot. The Accounts panel in the Status TUI Cost tab and `loom status` read the same store. `R` in the TUI reloads the snapshot. An authenticated Super or a Worker with an active host grant can request a provider probe with `loom accounts --refresh`. An external Super uses `LOOM_EXTERNAL_SUPER=1` with the project's existing socket capability.

| Responsibility | Files and interfaces |
| --- | --- |
| Collection and passive extraction | `adapters/accounts/passive.mjs` normalizes Codex rollout and push records, Claude raw events and statuslines, and agy statuslines. `transcript.mjs` incrementally reads the bound session. `statusline.mjs` collects masked observations and passes stdin and output through the existing statusline command. `versions.mjs` identifies previously verified versions. |
| Session binding | `daemon/account-collection.mjs` binds evidence to the owned session and generation. `daemon/sessions.mjs`, `daemon/oar.mjs`, and `daemon/codex-pipe-session.mjs` pass session evidence through those interfaces. `daemon/tui.mjs`, `runtimes/tui/transport.mjs`, `tui/providers.mjs`, and the agy launch adapter pass launch-scoped statusline settings for agy; Claude runs through CCP without `--settings` statusline injection and relies on transcript/headless passive events plus `loom accounts --refresh`. |
| Store and public projection | `daemon/accounts.mjs` exposes `createAccountStore` and `readAccounts`. It writes `.project/loomd/accounts.json` atomically, merges passive and refresh evidence, and renders the public accounts document without internal identity keys. [JSON contract](ACCOUNTS-SCHEMA.md) |
| Refresh | `daemon/account-refresh.mjs` selects an account and returns normalized observations and per-provider outcomes. `daemon/account-refresh/providers.mjs` validates native replies, `claude-time.mjs` parses provider reset times, and `process.mjs` owns bounded subprocesses and cancellation. Per user ruling (2026-11-27), `daemon/executables.mjs` requires Claude to launch through its CCP entry (`/Users/sun/.local/bin/claude`, never realpathing or falling back to native versions, rejecting non-CCP paths with `ccp-required`) while continuing to reject CCP paths for other CLIs. |
| RPC and alerts | `daemon/account-service.mjs` coalesces refresh, stores observations, and publishes durable warnings. `daemon/main.mjs`, `daemon/socket-auth.mjs`, `daemon/rpc.mjs`, and `daemon/supervisor.mjs` expose authenticated refresh and the board snapshot. `daemon/notifications.mjs` routes account notices to Super. `accounts.warningPercent` in `cli/policy.mjs` defaults to 85. |
| CLI and rendering | `cli/accounts.mjs` implements the snapshot reader and text renderer. `cli/loom.mjs` registers the command. `cli/status.mjs`, `cli/status-tui.mjs`, `cli/status-view.mjs`, and `cli/status-accounts.mjs` consume the public projection. |

The native providers manage their own login. Loom receives bounded, structured responses, masks account labels before persistence, and uses a project-local opaque identity for aggregation. Passive collection takes priority for the same quota window while it is fresh. A recorded snapshot becomes stale after two hours or at its recorded reset.

The allowlist identifies previously verified CLI versions. Valid payloads from other versions remain visible with `unverified version`, and loomd sends Super one notice per provider and version. A structural mismatch emits a diagnostic and supplies no new usage numbers. Earlier valid samples retain their timestamps and freshness.

## Manual Codex operations

`loom admin accounts [--json]` reads the project snapshot. Where available, the Codex row includes the masked identity, plan, 5-hour and weekly quota windows, weekly reset time, and reset card counts, IDs, and UTC expiry times. `loom admin accounts refresh --cli codex` can query the dedicated active `CODEX_HOME` using GET requests and its existing access token. Inactive archives use stored evidence.

`loom admin accounts switch codex <account> [--codex-home DIR] [--json]` calls the `accounts.codexHotswap` loomd RPC. An operator shell can use `LOOM_EXTERNAL_SUPER=1` to send its project capability. The handler authorizes Super, drains matching sessions, stops the credential writer, swaps the vault login, restarts the dedicated app-server, and verifies the selected identity through `account/read` with refresh disabled. The switch journal stays pending until verification. A failed verification can be reconciled by rerunning the same target. The command rejects `next` and `--offline`. Attempts write masked records to `.project/loomd/codex-switch-audit.jsonl`.

`loom admin accounts codex reset-card consume [account] [--card ID] [--codex-home DIR] [--json]` previews the active login's available card IDs and UTC expiries through loomd. Submit with `--card ID --confirm`. Loom checks the selected credit's availability and expiry again and records the submission before making the request. A pending or unknown attempt blocks another submission of that credit. An optional account selector must identify the live login by ID, alias, or masked email. `loom admin accounts codex reset-card history [--json]` displays the five newest masked outcomes from `${LOOM_STATE_DIR:-$HOME/.loom}/codex-resets-used.json`.

`loom admin accounts add codex --from-home DIR [--alias NAME] [--codex-home DIR]` registers a prepared native login from a separate dedicated home whose app-server has stopped. Retire the prepared copy after import so a second client cannot rotate the same credentials. `loom admin accounts remove codex <account>` removes an archive through loomd. Both require the same Super capability and write masked records to `.project/loomd/codex-vault-audit.jsonl`.

The `loom accounts` spelling remains available. Codex auto-switch and account scheduling default to off. The legacy auto-switch policy remains readable. Loom's runtime routes switch and reset requests only through the authenticated manual RPCs.

### Magpie custody handoff

| Super command under `loom admin accounts codex magpie` | Purpose |
| --- | --- |
| `import <magpie-id> --from-logins FILE --operation-id UUID --confirm-source-paused` | Archive the exact saved Codex ID after pausing its Magpie renewal. Use the returned account reference with the existing manual switch command to activate it. |
| `reconcile` | Resolve interrupted imports and report handbacks awaiting completion. |
| `export <account-ref> --output FILE --operation-id UUID` | Freeze the drained account and publish its latest native Codex credential file. |
| `ack --operation-id UUID --confirm-received` | Confirm receipt using the export UUID and permanently retire the Loom copy. |

Use absolute input and output paths. Export requires a new JSON path in a user-owned `0700` receiver directory on the vault filesystem. Switch away and drain the managed Codex home before exporting. If export is interrupted, reconcile and rerun it with the original UUID and path. Resume Magpie renewal only after acknowledgement. Import leaves the source file byte-for-byte intact. The vault records custody in `handoff/state.json` and emits redacted receipts.
