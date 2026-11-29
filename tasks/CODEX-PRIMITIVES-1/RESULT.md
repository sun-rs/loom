# CODEX-PRIMITIVES-1

Implemented the three manual Codex primitives authorized by C52 on `goal5/codex-switch`. The branch started at `main` commit `366e7af7169f16126c00cc5afb5833020de48663`. When `main` advanced during testing, the branch merged `acbc9b0c2e08452a3b8d2b0ef26210c1b33c02ca` cleanly. The [Goal 7 research archive](../../docs/research/2026-11-29-codex-account-policy.md) adds the C52 banner to the source from `a4662f678ce2b049a5e26a6baaa1abc92a91318a`. It meets the 200-line limit and contains zero `.project/` references. `holder/` has zero diff against `main`.

## Entrypoints

| Primitive | CLI and API | Authorization, data and audit |
| --- | --- | --- |
| Account info | `loom accounts [--json]` and `loom accounts --refresh --cli codex [--json]`. The canonical spelling is `loom admin accounts`, with `refresh` as a subcommand. The cached API is `readAccounts(project)` and direct usage uses `fetchCodexDirectUsage` and `refreshCodexDirectUsage`. | The cached read exposes a masked identity, plan, `5h` and weekly quota windows, weekly reset time, card count, IDs and UTC expiries. Direct reads use the active dedicated `CODEX_HOME` and an existing access token to GET `/wham/usage` and `/wham/rate-limit-reset-credits`. Inactive archives use cached evidence and make zero `/oauth/token` calls. |
| Account switch | `loom accounts switch codex <account\|next> [--codex-home DIR] [--offline] [--json]`. The loomd RPC is `accounts.codexHotswap`, with `accounts-codex-hotswap` as an alias. | The CLI uses the local operator or Loom Super gate. The online RPC requires an authenticated Super capability, including `LOOM_EXTERNAL_SUPER=1` for an operator. Both paths record the timestamp, caller role, masked source and target, outcome, and restart state in `.project/loomd/codex-switch-audit.jsonl`. The online coordinator drains matching sessions, stops the app-server, writes back the active login before the atomic `0700`/`0600` journaled swap, clears `models_cache.json`, and restarts the app-server for attached TUI clients. The vault preserves `sessions/`, `history.jsonl`, `state_*.sqlite` and `installation_id`. Offline switching requires a stopped app-server. |
| Reset card | `loom accounts codex reset-card consume [account] [--card ID] [--codex-home DIR] [--confirm] [--json]`. The library entrypoints are `previewCodexResetConsume` and `consumeCodexResetCard`. `loom accounts codex reset-card history [--json]` reads the five latest outcomes. | An operator or Loom Super can preview available IDs and UTC expiries from the live dedicated login. `--card ID` selects the exact credit. The historical earliest-expiry default is available when the selector is omitted. Managed Leaders, Auditors and Workers are rejected before credential reads or network calls. `--confirm` and a fresh check of the selected credit are required for the CLI POST. `${LOOM_STATE_DIR:-$HOME/.loom}/codex-resets-used.json` records the masked account, caller role, timestamp, card ID, expiry, request ID and outcome. A pending record precedes the POST, and ambiguous response failures are recorded as `unknown`. |

Both account scheduling and Codex auto-switch still default to off. The static boundary test passes and confirms zero consume imports or calls in automatic paths. The verification used fixture providers and synthetic credentials and reset cards.

## Regression evidence

| Gap | Prior behavior | Passing assertion |
| --- | --- | --- |
| Account info | Direct results lost card detail as observations entered the snapshot store. Explicit refresh did not enable the dedicated-home GET path. | A disk round trip retains card IDs and expiries in JSON and text, alongside the two quota windows and weekly reset. An explicit probe opts into direct usage. |
| Manual switch | Online and offline switches wrote no durable outcome audit. An unsuccessful restart could still produce a success response. | Masked audit records include both successful and failed switch outcomes and actual restart status. Bare supervisor calls fail authorization. |
| Live credential writer | An offline switch could proceed past a live app-server, and online switching ignored residual live PIDs after stopping. A successful subprocess exit could be reported as a completed restart without a live daemon. | The CLI and RPC refuse to swap while a credential writer remains. Daemon restart fails when no live replacement is observed. |
| Card preview and selection | The normal CLI used an empty inventory, ignored the optional account during preview, and did not show available cards. | Preview rejects a mismatched account before egress, lists real fixture IDs and expiry times, honors selection, and sends only GETs. Confirmed execution posts the exact selected card. |
| Card authorization and accounting | The library consume function accepted managed non-Super callers. Audit omitted caller and card fields and discarded declined or uncertain outcomes. | A managed non-Super caller cannot reach the network. Successful, declined and uncertain outcomes preserve masked identity, caller role, ID and expiry. Local receipt data contains no credential strings. |

The initial RED ran before production changes. The two follow-up checks reproduced the live-writer and restart-reporting gaps before their respective safeguards were added. The following commands were also rerun for GREEN.

```sh
node --test --test-name-pattern='Codex card IDs|manual Codex account refresh|reset CLI previews|uses online accounts|manual Codex switch audits|reset API rejects|reset audit records|defaults to disabled|automatic production boundaries' cli/accounts.test.mjs cli/accounts-codex-vault.test.mjs daemon/codex-hotswap.test.mjs daemon/codex-autoswitch.test.mjs lib/accounts/codex-reset-consume.test.mjs
node --test --test-name-pattern='offline Codex switch refuses|credential writer remains' cli/accounts-codex-vault.test.mjs daemon/codex-hotswap.test.mjs
node --test --test-name-pattern='no live replacement daemon' lib/accounts/codex-daemon.test.mjs
```

| Run | RED pass / fail | GREEN pass / fail |
| --- | --- | --- |
| Initial regression and default-off guards | 2 / 7 | 9 / 0 |
| Live credential writer guards | 0 / 2 | 2 / 0 |
| Live replacement daemon check | 0 / 1 | 1 / 0 |
| Total | 2 / 10 | 12 / 0 |

## Verification and deviations

```sh
npm_config_offline=true npm_config_update_notifier=false npm run lint
bin/loom-node test-support/run.mjs cli/accounts*.test.mjs lib/accounts/codex-*.test.mjs lib/accounts/view.test.mjs daemon/codex-*.test.mjs daemon/socket-auth.test.mjs cli/consolidate.test.mjs cli/loom.test.mjs
bin/loom-node test-support/run.mjs daemon/accounts.test.mjs daemon/account-refresh.test.mjs daemon/supervisor.test.mjs cli/schedule-policy.test.mjs
bin/loom-node test-support/run.mjs --test-name-pattern='TODO-SLA-2|gate verdict receipts|BLOCKED card keeps|supervisor wires account auto-refresh' daemon/supervisor.test.mjs
```

Before the merge, lint passed for 417 files. The card's targeted suites passed 336 tests. The additional account, refresh, supervisor and schedule-policy suites passed 191 tests. Both runs had zero failures or skips. The additional run emitted nonfatal macOS Git cache diagnostics, including `git: error: couldn't create cache file '/var/folders/ln/kr9m4x0d2bg353zcd3mzx_jr0000gn/T/xcrun_db-6frBYf4x' (errno=Operation not permitted)`.

On the merged candidate, lint again passed for 417 files and the full card suite passed 336 tests. The filtered supervisor run covered account refresh and the incoming todo changes and passed 19 tests. Both runs had zero failures or skips.

Implementation commit `090cf76e1af792bcec762bdd3d59c77de3cc9601` and the merge are on `goal5/codex-switch`. The final worktree was checked with `git status --short`. The test runs used the existing `node_modules` directory.

`"$LOOM_BIN" card check` returned `{"ok":false,"error":{"code":"unavailable","message":"connect EPERM /Users/sun/Code/loom-pilot-cell/.project/loomd.sock"}}`. The card permits skipping that receipt. Git verified the branch and base, and `/Users/sun/Code/loom-pilot-cell/.project/rulings.md` contains C52. The abbreviated ruling commit `6d522997` was unavailable locally. The RED/GREEN commands and their output are in the task transcript. Loom's service-side receipt could not be verified. Live-account TUI reattachment awaits separately authorized real-account verification.
