# ACCT-4O-R2-FIX acceptance report

The candidate is the commit that introduces this report on `merge/goal4-accounts-v2`. Its parent is `e7d360853714884d2d974524863fb655e50b5067`. The test audit uses `491288257c00bdd21cfb6a3ed62f87a83a15461d`.

Loom's `"$LOOM_BIN" worker-check --project /Users/sun/Code/loom-pilot-cell` exited 1 with `connect EPERM /Users/sun/Code/loom-pilot-cell/.project/loomd.sock`. The resumed dispatch authorized checking the branch, SHA, clean status, and rulings directly. All matched the dispatch, including the rulings SHA-256 `10e942c65ff91c3b6cae98cc3ff4b7e4282165b6e9f14117c68cc7557c707b55`. The test commands ran in the Loom session and logged to the card's private `$TMPDIR`. A temporary link to the lockfile-matching local dependencies resolved the worktree's missing `node-pty`.

## RED and GREEN evidence

| Run | Command | Result |
| --- | --- | --- |
| Setup attempt | `node --test daemon/account-refresh.test.mjs` | Exit 1, `ERR_MODULE_NOT_FOUND` for `node-pty`. Raw log `ACCT-4O-R2-FIX-red-setup.log`. |
| RED before production changes | `node --test daemon/account-refresh.test.mjs` | Exit 1, 31 passed and 10 failed. Both agy cost aliases, both API duration aliases, and cache-write-only returned no failure reason. Cache-read-only returned `unsupported-version-shape`. Both providers returned `cli-process-failed` on either output stream with exit 2. All 10 expected `billed-usage-detected`. Raw log `ACCT-4O-R2-FIX-red.log`. |
| RED for a later profile | `node --test --test-name-pattern 'billed usage from a later profile' daemon/account-auto-refresh.test.mjs` | Exit 1, one failure. A successful first profile hid the later profile's billing reason. Raw log `ACCT-4O-R2-FIX-red-profile.log`. |
| GREEN for billing | `node --test daemon/account-refresh.test.mjs daemon/account-auto-refresh.test.mjs` | Exit 0, 50 passed and 0 failed or skipped. The later-profile regression verifies one notification, durable halt on reconstruction, and no forced re-probe. Raw log `ACCT-4O-R2-FIX-green.log`. |
| Restored tests | `node --test --test-name-pattern '^T(100\|103) ' daemon/supervisor.test.mjs` | Exit 0, all three restored tests passed. Raw log `ACCT-4O-R2-FIX-restored.log`. |
| Supervisor | `node --test daemon/supervisor.test.mjs` | Exit 0, 105 passed and 0 failed or skipped. Git emitted sandbox cache-write warnings while running fixtures. Raw log `ACCT-4O-R2-FIX-supervisor.log`. |
| Affected suites | See the command below. | Exit 0, 173 passed and 0 failed or skipped. Raw log `ACCT-4O-R2-FIX-targeted.log`. |
| Lint | `npm run lint` | Exit 0, Loom lint passed 375 files. Raw log `ACCT-4O-R2-FIX-lint.log`. |

```sh
node --test --test-concurrency=4 adapters/accounts/*.test.mjs cli/account-status.test.mjs cli/accounts.test.mjs daemon/account*.test.mjs daemon/account-refresh/*.test.mjs daemon/claude-ccp.test.mjs daemon/schedule-wiring.test.mjs lib/accounts/*.test.mjs watch/liveness.test.mjs watch/watch.test.mjs
```

The probes check supported billing markers in stdout and stderr JSON before classifying the exit code or parsing quota windows. Both streams share the existing output limit. A billed profile halts the provider and prevents other profiles waiting for its lock in the same batch from probing. Loomd persists the halt, sends one Super notification, and honors the halt after restart and on forced refresh.

## Test audit against `49128825`

Reviewed every path in `git diff --stat 491288257c00bdd21cfb6a3ed62f87a83a15461d..HEAD -- '*.test.mjs'`, the corresponding hunks, and the source of each baseline top-level test declaration. The two T100 tests cover wake-budget reset after Auditor rotation and after project phase completion. T103 covers fresh alerts in the cycles after rotation, phase completion, and gate completion. All three match the baseline byte for byte. The completed candidate deletes zero baseline tests.

| File and existing test | Assertion or fixture change and reason |
| --- | --- |
| `cli/accounts.test.mjs` · running cli/loom.mjs directly emits accounts refresh JSON | Replaces the offline-unavailable flag and empty account array with isolated executable-resolution outcomes and four explicit empty rows. ACCT-4K added standalone refresh and the shared view renders every CLI. |
| `cli/accounts.test.mjs` · runAccounts without --refresh reads cached snapshots only and never invokes RPC | Replaces exact raw snapshot equality with the projected provider list and active/inactive masked identities. The no-RPC check stays in place and the view adds placeholders for missing providers. |
| `cli/accounts.test.mjs` · runAccounts with --refresh calls accounts-refresh RPC once and degrades gracefully when daemon is offline | Replaces exact snapshot equality with the shared provider list. The daemon-absent case now asserts one standalone call and its result. A separate branch asserts the unavailable flag with fallback disabled. |
| `cli/accounts.test.mjs` · accounts JSON groups snapshots by identity and preserves account and model-window fields | Assigns the inactive Codex fixture a different masked email, so projection can distinguish the two account identities. The existing assertions stay in place. |
| `cli/accounts.test.mjs` · formatAccountsText puts each account and its time-marked meters on one line | Selects both Codex rows by CLI prefix instead of a shared email substring because the fixture now has two distinct masked identities. It still checks both rows and their meters. |
| `cli/accounts.test.mjs` · formatAccountsText dates cross-day resets and keeps same-day resets short | Updates both reset regexes to require the added countdown while still checking the date on the cross-day reset, time-only for the same-day reset, and the source. |
| `daemon/account-wiring.test.mjs` · loomd ingests a Claude headless event, persists it, and loom accounts reads it offline | Replaces the single-row and first-row assertions with all four provider rows, finds Claude by CLI, and checks the other three rows for an empty window list and an explicit missing-snapshot reason. Claude's window assertions remain. |
| `daemon/account-wiring.test.mjs` · loomd persists valid unverified Claude usage and notifies Super | Uses the fixture timestamp for CLI projection, compares the board to the CLI, and checks the unverified window on the named Claude row in the four-provider list. The notification assertions remain. |
| `daemon/account-wiring.test.mjs` · C3 account refresh shows Claude windows and persists OpenCode usage unavailability | Replaces the single-Claude list with the four-provider projection at the fixture time. It checks Claude by CLI, asserts missing Codex and agy data and explicit OpenCode unavailability, and updates the OpenCode text regex to include the labeled source. The diagnostic, recovery, and Claude quota checks remain. |

The shared Claude CCP fixture also registers symlink cleanup. The CCP-route assertions were already present in `49128825` and match that baseline. The other modified paths add coverage to `adapters/accounts/passive.test.mjs`, `cli/account-status.test.mjs`, `daemon/account-refresh.test.mjs`, `daemon/accounts.test.mjs`, `daemon/supervisor.test.mjs`, `watch/liveness.test.mjs`, and `watch/watch.test.mjs`. The comparison base predates the suites `daemon/account-auto-refresh.test.mjs`, `daemon/account-refresh/lock.test.mjs`, and `lib/accounts/view.test.mjs`.

## Operator recovery and deferred work

After verifying that the configured provider's `/usage` is non-billed, stop the project's daemon with `loom daemon stop --project <project>`. Back up `<project>/.project/loomd/account-auto-refresh-state.json`, then remove only the affected `claude` or `agy` key with reason `billed-usage-detected`. Keep the remaining provider entries and valid JSON. Restart with `loom project up <project>` and request a refresh for the recovered provider with `loom accounts --refresh --cli <provider> --project <project>`. Stop the daemon before changing the file because the controller loads its halt state at startup.

When loomd is absent, the direct fallback still lacks a persisted halt guard. Sharing the halt safely across daemon startup and standalone refreshes requires coordinating the state write with the existing cross-process refresh lock. C44 ③ cross-project single-refresher enforcement is deferred to the global Super/`loom up` refresher. Per-project automatic refresh remains opt-in and defaults to off.

The full fixed-candidate `npm test` gate remains pending in an integration session. This session lacks the card-scoped `LOOM_TEST_PS` bridge described in `docs/HEADLESS.md`. The targeted process check `/bin/ps -p "$$" -o pid=` returned `operation not permitted: /bin/ps`.
