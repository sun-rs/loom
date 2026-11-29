# CELL-SYNC-MAIN-304A5C00

| Revision | SHA |
| --- | --- |
| Dispatch baseline | `304a5c000b9573f280a25b02f4398cbe057d6fc0` |
| Caller-identity fix | `a0d4655f6989ef2bb54f0eaf8859bffcb64d91c9` |
| Pinned `main` | `250aff8cbb286f553501264f989b4d579a54b930` |
| Merge candidate | `c48ee46f24f8d1d85ea80a7342dbec2b2607467b` |

The two implementation commits are on `goal5/codex-switch` under the resume authorization. The first parent of the merge is the caller-identity fix. Its second parent is the pinned `main`. This report is recorded in a separate evidence commit so it can cite the merge SHA while preserving the merge tree.

## Caller-identity regression

| Phase | Command | Result |
| --- | --- | --- |
| RED | `node --test cli/accounts-codex-vault.test.mjs` | 7 tests, 5 passed, 2 failed |
| GREEN | `node --test cli/accounts-codex-vault.test.mjs cli/accounts.test.mjs` | 26 tests, 26 passed |

Before the production edit, both new tests failed with `AssertionError [ERR_ASSERTION]: Missing expected rejection.` Each action now uses the same caller check as switch and reset-card consume before constructing the vault. The shared test matrix requires `forbidden` and zero side-effect calls for Leader, Auditor, Worker, and an address without Super identity. It also covers the OAR session and capability indicators and a Worker role with the external Super flag. Unmanaged operators and explicit Super identities must reach the fake operation exactly once. The prior switch and reset-card assertions are preserved. Add and remove enter through the same CLI dispatcher and have no dedicated socket handlers.

## Merge resolutions

| File | Resolution |
| --- | --- |
| `cli/loom.mjs` | Kept upstream pause help and argument parsing alongside the account subcommands and flags. |
| `cli/policy.mjs` | Kept upstream idle-alarm timing validation and the expanded account and scheduling validation, including the 0–100 warning threshold. |
| `cli/status-tui.mjs` | Populated offline health, cached accounts, and the offline scheduling queue together on daemon reconnect. |
| `cli/status-view.mjs` | Combined auditor metrics and health panels with account aliases, time-zone formatting, and scheduling queue rows. |
| `cli/status.mjs` | Combined live or offline health with the scheduling queue and account output. Preserved the injectable RPC and clock. |
| `daemon/notifications.mjs` | Kept upstream retry and desktop routing and preserved queued-worker resumption and account notices for delivery. |
| `daemon/release.mjs` | Kept managed caller roles together with the pinned Node, skill root, and executable search path from upstream. |
| `daemon/sessions.mjs` | Exposed upstream process sampling alongside the Codex home, suspension, and hotswap resume methods. |
| `daemon/socket-auth.mjs` | Kept pause and both Codex hotswap aliases in the Super-only set. |
| `daemon/supervisor.mjs` | Used the existing notification service for both sets of features. Kept upstream idle alarm and process sampling and exposed health with the scheduling queue. |
| `daemon/supervisor.test.mjs` | Used upstream's deterministic two-commit Git fixture and Auditor REJECT response. Kept Goal 4/5's historical-evidence regression and checkout helper for the other gate case. The merged diff assertion requires both the fixture filename and the changed-file summary. |

`git show --remerge-diff --format= --name-only c48ee46f` reports only the conflict paths above. Upgrade validation, DLV-CCP-1, DLV-AGY-1, and memory v1 are included from the pinned main history.

## Verification

- `git diff --shortstat 250aff8cbb286f553501264f989b4d579a54b930..c48ee46f24f8d1d85ea80a7342dbec2b2607467b -- holder/` returned empty. The full scoped diff also returned empty.
- At final verification, the shared `main` ref had advanced independently to `813cc2c51b0357f9c581d8ad265910e71f6587b1`. The second parent stayed at the requested pin, and `holder/` also matched the newer `main`.
- The test audit enumerated both trees, compared identical test files by blob, and parsed changed JavaScript files to compare test declarations and skip, todo, and only markers against both parents. Zero baseline test files or declarations were dropped and no new markers were introduced. The non-JavaScript test file was unchanged.
- `git diff --check` and the merge diff against its first parent passed. Comparing against `main` also surfaces pre-existing trailing whitespace inherited from the dispatch baseline in `docs/research/2026-11-27-agy-account-research.md` and `tasks/CELL-ACCT-4/RETRY-TIME-DIAG.md`.
- `npm_config_offline=true npm_config_update_notifier=false npm run lint` exited 0. Loom lint passed across 411 files.

Targeted command on the pinned merge candidate, using the repository fixture guard and the card's private temporary directory. There is no `daemon/sessions.test.mjs`. The supervisor, lifecycle-resume, worker-environment, and Codex suites cover session behavior.

```sh
bin/loom-node test-support/run.mjs --test-concurrency=4 \
  cli/accounts-codex-vault.test.mjs cli/accounts.test.mjs cli/account-status.test.mjs \
  cli/loom.test.mjs cli/schedule-policy.test.mjs cli/schedule-status.test.mjs cli/status-tui.test.mjs \
  daemon/account-refresh.test.mjs daemon/account-auto-refresh.test.mjs daemon/account-notifications.test.mjs \
  daemon/notifications.test.mjs daemon/supervisor.test.mjs daemon/socket-auth.test.mjs \
  daemon/node-runtime.test.mjs daemon/upgrade.test.mjs daemon/idle-alarm.test.mjs \
  daemon/lifecycle-resume.test.mjs daemon/claude-ccp.test.mjs daemon/memory-wiring.test.mjs \
  daemon/worker-environment.test.mjs daemon/gate-packet.test.mjs \
  lib/accounts/codex-*.test.mjs daemon/codex-*.test.mjs
```

The targeted run exited 1 with 540 tests, 535 passed, 3 failed, and 2 skipped. Both skips were existing nested-Seatbelt guards in `daemon/worker-environment.test.mjs`. The reconciled gate-pack regression passed.

| Initial failure | Merge rerun | Pinned `main` and dispatch baseline reruns |
| --- | --- | --- |
| T103 Auditor wake budget | Passed. The original run counted 5 wakes where the test expected 4. | Passed on both. |
| Upgrade rollback and capability preservation | Failed at the first fixture spawn with `liveness-unknown` and `Codex holder liveness is unknown; preserving the existing holder binding`. | Same error on both. |
| Integration-scoped process listing | The private fixture's `integration-bin/ps -p <fixture-child> -o pid=,command=` exited 1 with empty output. | Same failure on both. |

The three isolated tests were rerun on the exact merge commit and in archives of each exact baseline. Each rerun reported 3 tests, 1 passed, and 2 failed. The command used each revision's repository test runner with `--test-name-pattern='T103 Auditor|failed verification restores|integration permits limited' daemon/supervisor.test.mjs daemon/upgrade.test.mjs daemon/worker-environment.test.mjs`. Complete diagnostics are in `targeted.log`, `isolated-merge.log`, `isolated-main.log`, and `isolated-dispatch.log` in the card's private temporary directory. A green targeted run remains unverified and requires an authorized environment with fixture process enumeration.

## Known limitations and risks

- The caller-identity check trusts environment variables, including `LOOM_ROLE`, `LOOM_ADDR`, and `LOOM_EXTERNAL_SUPER`. A same-UID process can bypass the CLI check by clearing the environment. This is deferred to cell/SOCK-AUTH.
- Leader, Auditor, TUI-mode workers, and `--unconfined` sessions can still read the credential vault. Super must evaluate vault access separately before any live Codex switch test.

## Launch and sandbox evidence

Both invocations of `"$LOOM_BIN" worker-check` returned exit 1. The card's direct preflight fallback confirmed the branch, baseline and main SHAs, a clean worktree, and the expected rulings digest.

```text
{"ok":false,"error":{"code":"unavailable","message":"connect EPERM /Users/sun/Code/loom-pilot-cell/.project/loomd.sock"}}
```

The initial branch operation was denied. The resume authorization specified the current branch.

```text
$ git checkout -b merge/sync-main-304a5c00 304a5c000b9573f280a25b02f4398cbe057d6fc0
fatal: cannot lock ref 'refs/heads/merge/sync-main-304a5c00': Unable to create '/Users/sun/Code/repos/loom_new/.git/refs/heads/merge/sync-main-304a5c00.lock': Operation not permitted
```

The command logs are in `$TMPDIR/CELL-SYNC-MAIN-304A5C00/`. The targeted log includes the native Git fixture's `xcrun_db` cache-write permission warnings. Temporary dependency symlinks were removed for the final clean worktree check.
