# CODEX-PRIMITIVES-1

## Auditor addendum gap table

Observed at `e510002964bc96ab27b05c3ee661e33926c10efc`, before changes for `ed96b16c`. The paths and lines in this table refer to that revision.

| Capability × requirement | Existing entrypoint | Baseline | Acceptance test or evidence |
| --- | --- | --- | --- |
| Account info × masked identity, plan, 5h and weekly use and reset, card count, per-card expiry and ID, source and observed time | `daemon/accounts.mjs:351`, `lib/accounts/view.mjs:277`, `cli/accounts.mjs:130` | Quota and card details present when observed. Card-only evidence can lose its account-level source and time. | `Codex card IDs and expiry survive a fresh read of the quota cache`, `Codex account info explains missing evidence` |
| Account info × unknowns and archived observations | `lib/accounts/view.mjs:373`, `cli/accounts.mjs:146`, `daemon/account-refresh.mjs:186` | Inactive probes already skipped and cached windows retain timestamps. Missing windows, reset dates and card counts lack field-specific reasons. `deriveResetCards` uses zero utilization to infer no work to reset when windows are absent. | `Codex account info explains missing evidence`, `D2=A: B-class refreshAccounts skips inactive archived codex accounts with 0 CLI calls` |
| Account info × strictly read-only active probe | `daemon/account-refresh.mjs:156`, `lib/accounts/codex-direct-usage.mjs:832` | Dedicated auth uses existing access token and two GETs. Explicit Codex refresh can fall through to a native provider when the dedicated login cannot be read. | `manual Codex info never starts a native fallback`, `fetchCodexDirectUsage parses wham/usage and rate-limit-reset-credits with exact headers and sorting` |
| Switch, add, remove, reset × socket capability and authorization | `daemon/socket-auth.mjs:98`, `daemon/main.mjs:160`, `cli/accounts.mjs:399–482` | Online switch already has a Super gate but still admits legacy caller identity. CLI add, remove, reset and offline fallback can mutate using only environment checks. | `Codex mutation CLI requires loomd and rejects offline`, `Codex mutation socket routes require a capability and an authenticated Super` |
| Switch and reset × initiator, time, masked account, target, failed and denied attempts | `lib/accounts/codex-manual.mjs:20`, `lib/accounts/codex-reset-consume.mjs:116`, `daemon/main.mjs:163` | Outcome audit exists after authorized entry. Socket rejections are unaudited. Reset failures before submit are unaudited. Attempt rows record role but lack an authenticated initiator. | `Codex denied attempts leave masked audit receipts`, `reset rejects changed credit and audits the cancellation` |
| Switch and reset × zero automatic paths with explicit enable flags | `daemon/supervisor.mjs:166,246,425,968`, `cli/policy.mjs:310,315` | `accounts.codexAutoSwitch.enabled=true` connects quota observations, refresh and quota-wait to the switch coordinator. `accountScheduling.enabled=true` selects launch profiles. `accounts.autoRefresh.enabled` and `LOOM_ACCOUNT_AUTO_REFRESH=1` enable quota sampling. All default off. Reset has no auto-consume path. | `C52 production paths never wire automatic Codex mutations`, `enabled legacy policy cannot trigger manual Codex mutations` |
| Switch × exact target and draining | `cli/accounts.mjs:412`, `daemon/supervisor.mjs:2478`, `daemon/codex-hotswap.mjs:138`, `lib/accounts/codex-vault/index.mjs:431` | `next` walks vault insertion order after the current account, preferring a home-compatible entry. It does not rank quota. Missing RPC targets default to `next`. Busy managed turns drain or time out before stop. | `manual Codex switch requires an explicit target`, `drain timeout aborts without stopping processes or swapping auth` |
| Switch × write order, post-restart identity and journal | `daemon/supervisor.mjs:350`, `lib/accounts/codex-vault/index.mjs:407–549`, `daemon/codex-hotswap.mjs:449` | Stop, write-back, atomic swap and cache invalidation already exist. Vault deletes its journal before daemon identity verification. Default daemon path checks PID but lacks account identity verification. | `manual Codex switch requires verified app-server identity`, `verified switch journal survives until daemon confirmation` |
| Switch × TUI and headless continuity, failure recovery | `daemon/supervisor.mjs:403–421`, `daemon/codex-hotswap.mjs:449–576`, `lib/accounts/codex-vault/index.mjs:215` | TUI is kept alive. Standalone headless resumes the original thread. Fixture C38 tests cover controlled reconnect. Vault recovers from disk without restoring stale credentials, but does not retain a daemon-verification checkpoint. | `C38 daemon-restart: live TUI + busy Headless keeps TUI alive`, `verified switch journal survives until daemon confirmation`, real-machine checklist below |
| Reset × explicit ID, confirm, active only and cancel changed credit | `cli/accounts.mjs:463–484`, `lib/accounts/codex-reset-consume.mjs:60–116` | Preview and active-home check exist. Confirm without ID picks earliest credit. The recheck accepts an unchanged ID with a changed expiry. | `Codex reset requires an explicit card at the RPC`, `reset rejects changed credit and audits the cancellation` |
| Reset × write ahead, one POST, uncertain result | `lib/accounts/codex-reset-consume.mjs:110–125` | `pending` is written before a single POST, and errors become `unknown`. The endpoint can forward unknown provider outcome text. Confirming the same ID in a new invocation can send again after unknown outcome. | `uncertain Codex reset cannot be submitted again`, `reset audit records an uncertain POST and a provider decline` |
| Credential boundary × same-user process isolation | `daemon/worker-environment.mjs:101,134,245` | Managed sandboxed Codex Workers have explicit deny-read permissions for covered credential paths; supported Seatbelt-confined Workers receive credential deny rules. Unconfined host jobs, unmanaged terminals and same-user processes outside that sandbox can read files their OS identity can access. Super, Leader and Auditor gain no credential-deny guarantee merely from their Loom role or a socket capability. | Inspect `credentialPaths`, `credentialDenyRules` and Codex worker permissions. This residual risk is documented for C52 C. |
| Archive × exact banner and length | `docs/research/2026-11-29-codex-account-policy.md:3` | Archive is under 200 lines and banner wording differs from Auditor's exact text. | Compare with `a4662f678ce2b049a5e26a6baaa1abc92a91318a` and check exact banner and line limit. |

Implemented the three manual Codex primitives authorized by C52 on `goal5/codex-switch`. The branch started at `main` commit `366e7af7169f16126c00cc5afb5833020de48663`. When `main` advanced during testing, the branch merged `acbc9b0c2e08452a3b8d2b0ef26210c1b33c02ca` cleanly. The [Goal 7 research archive](../../docs/research/2026-11-29-codex-account-policy.md) adds the C52 banner to the source from `a4662f678ce2b049a5e26a6baaa1abc92a91318a`. It meets the 200-line limit and contains zero `.project/` references. `holder/` has zero diff against `main`.

## Entrypoints after the addendum

| Primitive | CLI and RPC | Accepted behavior |
| --- | --- | --- |
| Account info | `loom admin accounts [--json]`, `loom admin accounts refresh --cli codex [--json]`. The cached API is `readAccounts(project)`; the read helpers are `fetchCodexDirectUsage` and `refreshCodexDirectUsage`. | Masked account, plan, 5h and weekly usage and reset time, card count, IDs and expiries, source and observation time. Missing values have explicit reasons. The manual probe reads the designated active dedicated home and uses GET only. Archived results retain observation times. |
| Switch | `loom admin accounts switch codex <account> [--codex-home DIR] [--json]`, RPC `accounts.codexHotswap` or `accounts-codex-hotswap`. | Super capability, explicit target, busy-turn drain, stop, write back, atomic swap, cache clear, restart, read-only identity check. The journal remains until verification. A failed verification can be reconciled by repeating the same target. Refusals and outcomes go to `.project/loomd/codex-switch-audit.jsonl`. |
| Reset | `loom admin accounts codex reset-card consume [account] [--card ID] [--codex-home DIR] [--json]` previews. Submit with `--card ID --confirm`. RPC `accounts.codexReset`. | Super capability, active account only, exact card and unchanged expiry. The audit persists before the POST. Pending or unknown outcomes block resubmission. `loom admin accounts codex reset-card history` reads masked outcomes from `${LOOM_STATE_DIR:-$HOME/.loom}/codex-resets-used.json`. |
| Existing vault operations | `loom admin accounts add codex --from-home DIR [--alias NAME] [--codex-home DIR]`, RPC `accounts.codexAdd`. `loom admin accounts remove codex <account>`, RPC `accounts.codexRemove`. | Super capability and no offline fallback. Import consumes a prepared source login as input to the vault operation. The source and target homes are distinct. Masked outcomes are in `.project/loomd/codex-vault-audit.jsonl`. |

A local operator uses `LOOM_EXTERNAL_SUPER=1` with the project's stored capability. Loomd rejects managed Worker, Leader and Auditor capabilities and requests without a valid capability. Denied requests that reach loomd receive an audit record. A request that cannot connect to loomd cannot produce a daemon receipt. Untrusted target strings are represented by a masked email or digest. Logs record the authenticated initiator, time, masked identity, target and outcome without provider payloads or credentials.

Codex auto-switch and account scheduling still default to off. The legacy auto-switch module and policy reader remain available in source. Loomd no longer wires that module to passive observations, quota refresh, or quota-wait incidents. The existing scheduling option selects launch profiles without reaching the vault switch or reset RPC. Socket capabilities on disk are also deny-read in the sandboxed Worker profiles that cover credential paths. Same-user unconfined processes retain their OS-level access.

## Initial implementation regression evidence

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

## Initial implementation verification

```sh
npm_config_offline=true npm_config_update_notifier=false npm run lint
bin/loom-node test-support/run.mjs cli/accounts*.test.mjs lib/accounts/codex-*.test.mjs lib/accounts/view.test.mjs daemon/codex-*.test.mjs daemon/socket-auth.test.mjs cli/consolidate.test.mjs cli/loom.test.mjs
bin/loom-node test-support/run.mjs daemon/accounts.test.mjs daemon/account-refresh.test.mjs daemon/supervisor.test.mjs cli/schedule-policy.test.mjs
bin/loom-node test-support/run.mjs --test-name-pattern='TODO-SLA-2|gate verdict receipts|BLOCKED card keeps|supervisor wires account auto-refresh' daemon/supervisor.test.mjs
```

Before the merge, lint passed for 417 files. The card's targeted suites passed 336 tests. The additional account, refresh, supervisor and schedule-policy suites passed 191 tests. Both runs had zero failures or skips. The additional run emitted nonfatal macOS Git cache diagnostics, including `git: error: couldn't create cache file '/var/folders/ln/kr9m4x0d2bg353zcd3mzx_jr0000gn/T/xcrun_db-6frBYf4x' (errno=Operation not permitted)`.

On the merged candidate, lint again passed for 417 files and the full card suite passed 336 tests. The filtered supervisor run covered account refresh and the incoming todo changes and passed 19 tests. Both runs had zero failures or skips.

The initial implementation and its verification merge are preserved as `090cf76e1af792bcec762bdd3d59c77de3cc9601` and `e510002964bc96ab27b05c3ee661e33926c10efc`. The addendum work follows those commits.

## Addendum RED → GREEN evidence and gates

```sh
bin/loom-node test-support/run.mjs --test-name-pattern='Codex mutation|Codex account info explains|loomd trusts launch capabilities|manual Codex switch requires|verified switch journal|reset rejects changed|uncertain Codex reset|C52 production paths|enabled legacy policy|manual Codex info' cli/accounts.test.mjs cli/accounts-codex-vault.test.mjs daemon/socket-auth.test.mjs daemon/codex-hotswap.test.mjs daemon/codex-autoswitch.test.mjs lib/accounts/codex-vault.test.mjs lib/accounts/codex-reset-consume.test.mjs
bin/loom-node test-support/run.mjs --test-name-pattern='deny reading default' daemon/worker-environment.test.mjs
bin/loom-node test-support/run.mjs --test-name-pattern='only the designated active home' daemon/codex-autoswitch.test.mjs
```

The first command ran before production edits and recorded 12 failures. The two follow-up runs recorded three capability-boundary failures and one active-home isolation failure before their fixes. Fixture subprocesses used temporary HOME, synthetic auth and stubbed provider responses. Verification made no external network requests and consumed no real card.

```sh
bin/loom-node test-support/run.mjs --test-name-pattern='Codex mutation|Codex account info explains|loomd trusts launch capabilities|manual Codex switch requires|verified switch journal|reset rejects changed|uncertain Codex reset|C52 production paths|enabled legacy policy|manual Codex info|deny reading default' cli/accounts.test.mjs cli/accounts-codex-vault.test.mjs daemon/socket-auth.test.mjs daemon/codex-hotswap.test.mjs daemon/codex-autoswitch.test.mjs daemon/worker-environment.test.mjs lib/accounts/codex-vault.test.mjs lib/accounts/codex-reset-consume.test.mjs
bin/loom-node test-support/run.mjs cli/accounts*.test.mjs lib/accounts/codex-*.test.mjs lib/accounts/view.test.mjs daemon/codex-*.test.mjs daemon/socket-auth.test.mjs daemon/account-refresh.test.mjs daemon/accounts.test.mjs cli/consolidate.test.mjs cli/loom.test.mjs
npm_config_offline=true npm_config_update_notifier=false npm run lint
```

The focused GREEN selection passed 17 tests, including the added positive socket test. The card and related account suites passed 390 tests. Neither run had a failure or skip. Lint passed for 418 files. The archive's first line exactly matches the addendum, it meets the 200-line limit and it has zero `.project/` references. `holder/` has zero diff against `main`.

The supplemental whole worker-environment suite hit an unrelated process-listing fixture before its permissions assertions. Its isolated command `bin/loom-node test-support/run.mjs --test-name-pattern='integration permits limited worktree process listings' daemon/worker-environment.test.mjs` reproduced one failure. The subprocess `/private/tmp/lw-7c6062e5-8ecd-4c98-bfcc-a04f88c51d3e/t/b/w-afddf9ec6ee74ec698d98b41/t/integration-bin/ps -p 59443 -o pid=,command=` returned exit 1 with empty stdout and stderr. Two unrelated nested Seatbelt cases were skipped in the whole worker-environment run. All three changed credential and capability policy assertions passed in the focused run.

`"$LOOM_BIN" card check` returned `{"ok":false,"error":{"code":"unavailable","message":"connect EPERM /Users/sun/Code/loom-pilot-cell/.project/loomd.sock"}}`. The exact commands and results are available in the worker transcript and this task evidence. The Loom daemon receipt could not be verified through the denied socket. The C49 single-lane host full run is still required on the fixed candidate. The worker has no authorized host grant in this sandbox. Integration and any update to `main` follow C50.

## C52 C real-machine checklist

1. After the C50 gates and the authorized release upgrades, record the candidate SHA and obtain explicit real-account authorization for two accounts. Confirm the dedicated `CODEX_HOME`, the isolated staging home if needed, and the operator capability. Keep account rotation and scheduling disabled during this check.
2. Capture the masked account and plan, 5h and weekly quota/reset times, card count, IDs and expiries, and the sample source and time. Check that the inactive account shows its archived timestamp.
3. Keep a TUI and a headless session attached, and record their existing thread IDs and TUI process identity. Run an explicit A-to-B switch while a managed turn is active. Verify that the turn completes without interruption and that the daemon restarts only after drain. Check the new identity through the app-server and use both original threads after the switch. Confirm that the TUI process survived and the headless process resumed the same thread.
4. Switch B-to-A after a normal credential rotation, if observed during authorized use. Check generations and the audit without reading raw credentials. Confirm write-back order, the `0700`/`0600` modes, model cache invalidation, and journal removal after identity verification. Use fixture evidence for injected crash and failed-restart cases.
5. Preview reset cards while the intended account is active. Consumption is irreversible. Wait for the user to name the exact card ID at that point, then submit that one ID with `--confirm` under the authorized operator capability. Verify the audit result and refreshed quota. If the outcome is pending or unknown, preserve the receipt and do not submit that credit again.
