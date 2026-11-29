# CODEX-GOAL5-R1-FIX

Fix commit `593e4541e213f2f216cfa94039287f76cd05e73a` on `goal5/codex-switch`, based on `f4f89c55d4a4311d6a51223fae9c0a6ba1d11e3d`. This report follows in a separate commit so it can name the exact fix SHA.

## RED and GREEN

The following command ran before any production edits and returned exit 1 with 7 failures. The identical command returned exit 0 with 7 passes after the fix.

```sh
node --test --test-name-pattern='account CLI gates|deny reading default|reset consume leaves|isolated HOME still' lib/accounts/codex-reset-consume.test.mjs daemon/worker-environment.test.mjs cli/accounts-codex-vault.test.mjs lib/accounts/codex-vault.test.mjs
```

| Finding | RED | GREEN |
| --- | --- | --- |
| Reset fixtures in the worktree | The mocked consume flow found both tracked `.loom-reset-*` directories in the repository root. | The flow still writes its audit record and the root has zero matching directories. Fixtures use a canonical `os.tmpdir()` outside the worktree and clean up in `finally` or `t.after`. |
| Worker credential access | The Codex tool profile and both macOS Seatbelt builders omitted the vault deny rules. | All three profiles deny the default vault and active auth paths for the environment and system homes, plus custom paths from environment, project policy, and session configuration. The native Codex provider home remains available to the client itself. |
| Manual account operations and shared home | Both CLI operations ran for managed callers, and an isolated `HOME` let the system user's `.codex` pass validation. | CLI tests reject Leader, Auditor, Worker, and managed callers without a Super identity before invoking side effects. Unmanaged and explicit Super callers pass the CLI gate. Reset consumption still requires `--confirm`. The shared-home check compares both homes and resolves existing symlink ancestors. |

The initial unfiltered run of the four suites above returned 72 passes, 8 failures, and 2 skips. Four failures were caused by the test environment mock and one by the worker process-listing backend. The fixture was corrected before the decisive seven-failure RED run. Its raw output was also saved in `$TMPDIR/CODEX-GOAL5-R1-FIX/RED-regressions.log`.

The existing switch RPC had no socket authorization entry. `node --test --test-name-pattern='Codex switch socket routes' daemon/socket-auth.test.mjs` went from 1 failure before the socket edit to 1 pass afterward. Live loomd switching uses authenticated Super authorization. An unmanaged operator can use the offline command.

## Affected suites and lint

```sh
LOOM_TEST_PS="$TMPDIR/CODEX-GOAL5-R1-FIX/ps-task-tree" node --test lib/accounts/codex-reset-consume.test.mjs daemon/worker-environment.test.mjs cli/accounts-codex-vault.test.mjs lib/accounts/codex-vault.test.mjs daemon/codex-hotswap.test.mjs daemon/codex-autoswitch.test.mjs daemon/host-grants.test.mjs cli/accounts.test.mjs cli/schedule-policy.test.mjs lib/accounts/codex-daemon.test.mjs daemon/adopt-launch.test.mjs daemon/socket-auth.test.mjs
npm_config_offline=true npm_config_update_notifier=false npm run lint
```

- Tests exited 0 with 178 passes, 0 failures, and 6 existing nested-Seatbelt skips. A preliminary nine-suite run gave 148 passes, 1 failure, and 4 skips. The process-listing test already failed on the baseline because the native process query returned `Failure calling sysctl: Operation not permitted`. The final run used the existing `LOOM_TEST_PS` override with a task-private backend that queried only its process subtree.
- Lint exited 0 for 396 files. The initial `npm run lint` attempt was refused at the npm registry network boundary. Offline npm settings ran the same script.
- `"$LOOM_BIN" worker-check` returned `connect EPERM /Users/sun/Code/loom-pilot-cell/.project/loomd.sock`. The card's Git pre-check confirmed its branch, SHA, clean status, and rulings checksum. RED and GREEN commands ran directly in the managed turn for Loom capture. The socket restriction prevented an independent Loom receipt check.
- The test changes preserve the existing assertions, including dry-run and explicit confirmation. The temporary dependency symlink was removed before staging. The `holder/` diff against `4488a5d995c7c5f0ee68e0fd33ea98ffad16d7b5` and `git ls-files '.loom-reset-*'` both returned empty output. The fix commit completed with Git hooks enabled.

## Changed files

- Deleted `.loom-reset-Hcj9s7/codex-resets-used.json` and `.loom-reset-aMCtLT/codex-resets-used.json`.
- Updated `cli/accounts.mjs` and `cli/accounts-codex-vault.test.mjs`.
- Updated `daemon/codex-holder.mjs`, `daemon/host-worker.mjs`, `daemon/oar.mjs`, `daemon/release.mjs`, `daemon/socket-auth.mjs`, `daemon/socket-auth.test.mjs`, `daemon/supervisor.mjs`, `daemon/tui.mjs`, `daemon/worker-environment.mjs`, and `daemon/worker-environment.test.mjs`.
- Updated `lib/accounts/codex-reset-consume.test.mjs`, `lib/accounts/codex-vault.test.mjs`, and `lib/accounts/codex-vault/codex-home.mjs`.
- Added `tasks/CODEX-GOAL5-R1-FIX/RESULT.md`.
