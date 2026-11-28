# Third-Party Source Attributions

This repository incorporates or adapts pure parsing and read-only client logic from the following MIT-licensed open-source projects, in accordance with their license terms and Loom rulings C34 #2 and C36.

## `yetone/magpie`

- **Repository**: `https://github.com/yetone/magpie`
- **Commit SHA**: `3b7a657e73025373ab5d6e85a2ea4a6fbc178458`
- **License**: MIT
- **Copyright**: `Copyright (c) 2026 yetone` (`LICENSE:1-3`)
- **Ported / Adapted Files**:
  - `internal/provider/codex_request.go:68-191` (`codexClientHeaders`, `codexAccountHeaders`, `codexUserAgent`, `codexOS`) → `lib/accounts/codex-direct-usage.mjs` (`codexOS`, `codexUserAgent`, `codexClientHeaders`, `codexAccountHeaders`, `buildCodexDirectHeaders`)
  - `internal/provider/subscription_usage.go:1160-1431,1565-1570` (`elapsed`, `codexUntil`, `chatgptUntil`, `codexWindowsLeft`, `codexGoesOnCredits`, `codexUsage`, `codexWorkspacePlans`, `codexReservePlans`, `codexHeld`, `codexAtLimit`, `quotaDurationName`, `codexWindow.window`, `compactNumber`) → `lib/accounts/codex-direct-usage.mjs` (`codexElapsed`, `codexUntil`, `chatgptUntil`, `fetchCodexDirectUsage`, `codexGoesOnCredits`, `parseCodexCreditsBalance`, `parseCodexWindow`, `quotaDurationName`, `compactNumber`, `codexAtLimit`, `isCodexHeld`)
  - `internal/provider/codex_limits.go:169-178` (`CodexGoesOnCredits`) → `lib/accounts/codex-direct-usage.mjs` (`codexGoesOnCredits`)
  - `internal/provider/codex_resets.go:27-224` (`sortResetCards`, `ResetCredits.Words`, `codexResetCreditsWireCredit.expires`, `first`, `firstWhere`, `expiresOf`, `held`, `soonest`, `each`, `codexResets`) → `lib/accounts/codex-direct-usage.mjs` (`sortResetCards`, `formatResetCreditsWords`, `parseResetCardExpiry`, `firstResetCard`, `firstResetCardWhere`, `resetCardExpiresOf`, `isResetCardHeld`, `soonestResetCardExpiry`, `eachResetCard`, `fetchCodexResetCredits`, `deriveResetCards`)
  - `internal/provider/codex_access_only.go:32-47` (`accessOnlyLapse`, `accessOnlyExpired`, `accessTokenRunOut`) → `lib/accounts/codex-direct-usage.mjs` (`accessOnlyLapse`, `accessOnlyExpired`, `accessTokenRunOut`, `isAccessTokenExpired`)
  - `internal/provider/codex_expired.go:27-33` (`expiredWords`, `SignInExpired`) → `lib/accounts/codex-direct-usage.mjs` (`signInExpired`, `isSignInExpiredResponse`)
  - `internal/provider/signin_revoked.go:41-47` (`revokedWords`, `SignInRevoked`) → `lib/accounts/codex-direct-usage.mjs` (`isSignInRevoked`)
  - `internal/provider/codex_signin_gone.go:67-107` (`codexRefreshCode`, `codexRefreshGone`) → `lib/accounts/codex-direct-usage.mjs` (`codexRefreshCode`, `codexRefreshGone`)
  - `internal/provider/codex_usage_words.go:39-125` (`codexUsageWords`, `codexStatusWords`, `cloudflareChallenge`, `codexSaid`) → `lib/accounts/codex-direct-usage.mjs` (`codexUsageWords`, `codexStatusWords`, `isCloudflareChallenge`, `extractCodexErrorDetail`)
  - `internal/provider/account.go:1173-1193` (`codexTokenAsKept` read-only extraction without token refresh) → `lib/accounts/codex-direct-usage.mjs` (`extractCodexAuthReadOnly`)
  - `internal/provider/codex_store.go:188-243` (Codex `config.toml` `cli_auth_credentials_store = "file"` validation and file-backed auth store guard, ported in `CODEX-SWITCH-2-VAULT`) → `lib/accounts/codex-vault/codex-home.mjs` (`parseCodexConfigToml`, `ensureCodexHomeConfig`)
  - `internal/provider/codex_daemon.go:34-139,353-404,475-600` (`CodexDaemonRestart`, `isManagedDaemon`, `daemonPIDs`, `parsePIDFile`, `findCodexDaemon`, `RestartCodexDaemon`, `codexDaemonCommand`, `KeepCodexDaemonCurrent`, `pidFileBehind`, `daemonStarted`, `codexClients`, `isCodexClient`, `splitExe`, ported in `CODEX-SWITCH-3-DAEMON-RESTART` under C38) → `lib/accounts/codex-vault/codex-daemon.mjs` (`CODEX_DAEMON_RESTART_CMD`, `isManagedDaemon`, `parsePidFile`, `readDaemonPidRecords`, `findCodexDaemon`, `stopCodexDaemon`, `restartCodexDaemon`, `keepCodexDaemonCurrent`, `countCodexClients`, `isCodexClient`, `splitExe`)
  - `internal/agent/codex_daemon.go:48-123` (`KeepCodexDaemonCurrent` caller / behind-check pattern, referenced for C38 daemon restart lifecycle) → `lib/accounts/codex-vault/codex-daemon.mjs` (`keepCodexDaemonCurrent`)
  - `internal/provider/codex_resets.go:235-447`, `internal/provider/codex_resets_used.go` → `lib/accounts/codex-reset-consume.mjs`, `lib/accounts/codex-resets-used.mjs` (manual consume and redacted audit)
  - `internal/provider/codex_expiring.go`, `internal/provider/codex_autoreset.go`, `internal/gateway/codex_autoreset.go` (read-only advisory predicates only) → `lib/accounts/codex-reset-advisory.mjs`
  - `internal/provider/codex_resets.go:235-258,266-360,364-447` (`ResetOutcome.Text`, `UseCodexReset`, `UseCodexResetCard`, `SpendCodexReset`, `useCodexReset`, `spendCodexReset`, `codexUserToken`, `codexUserSign`, `codexUserWindows`, `consumeCodexReset`, `newRedeemID`) → `lib/accounts/codex-reset-consume.mjs` (`formatResetOutcomeText`, `newRedeemId`, `selectResetCard`, `previewCodexResetConsume`, `postConsumeCodexReset`, `resolveCodexResetAccountAuth`, `consumeCodexResetCard`)
  - `internal/provider/codex_resets_used.go:38-131` (`ResetUse`, `resetsUsedPath`, `readResetsUsed`, `noteResetUsed`, `ResetsUsed`) → `lib/accounts/codex-resets-used.mjs` (`resetsUsedPath`, `maskResetUser`, `readResetsUsed`, `noteResetUsed`, `listResetsUsed`)
  - `internal/provider/codex_expiring.go:38-48,171-192,223-276,342-356` and `internal/provider/codex_autoreset.go:232-240,288-295` (read-only `resetLead`, `resetExpiryNear`, `nextResetLook`, `retryResetLook`, `expiringResetSpent`, `resetInDays`, `resetRunsOut`, `windowsUsed`, `spendExpiringNow`, `weekUsedUp`, `ResetCredits.anyInDays`) → `lib/accounts/codex-reset-advisory.mjs` (`resetLeadMinutes`, `resetExpiryNear`, `computeResetAdvisoryTime`, `expiringResetSpent`, `resetInDays`, `resetRunsOut`, `hasWindowsUsed`, `spendExpiringNow`, `findWeekUsedUpResetAt`, `hasResetCardInDays`, `evaluateExpiringResetAdvisory`, `shouldAdviseResetBeforeCredits`), with automatic consume paths excluded
  - `internal/cli/quota_cli.go:208-219,224-330,543-566` (`resetsCell`, `quotaResetCmd`, `ordinal`, `printResetsUsed`, `resetUsedWhy`) → `cli/accounts.mjs` (`formatResetCardsCell`, `runCodexResetCardConsume`, `formatResetsUsedLines`, `accountsCommand` reset-card branch), using dry-run by default and explicit `confirm: true` for manual POST
  - **PORT-3 ownership** `internal/provider/account.go`, `internal/provider/codex_store.go`, `internal/provider/logins.go`, `internal/provider/codex_switch.go`, `internal/agent/codex.go` @ `3b7a657e73025373ab5d6e85a2ea4a6fbc178458` → `lib/accounts/codex-vault/magpie-port.mjs`, `lib/accounts/codex-vault/auth-parser.mjs`, `lib/accounts/codex-vault/codex-home.mjs`, `lib/accounts/codex-vault/storage.mjs`, `lib/accounts/codex-vault/index.mjs`, `daemon/codex-autoswitch.mjs`
  - **PORT-4 ownership** `internal/provider/codex_daemon.go:34-227,246-266,281-285,353-600,633-655` → `lib/accounts/codex-vault/codex-daemon.mjs`
  - **PORT-4 ownership** `internal/agent/codex_daemon.go:48-150` → `lib/accounts/codex-vault/codex-daemon.mjs`
- **Explicitly Excluded**: Local HTTP proxy gateway (`internal/gateway/`), `POST /wham/rate-limit-reset-credits/consume` write paths (`codex_resets.go:266-447`), auto-reset consumption (`codex_autoreset.go`), and all Claude credential code.

## `farion1231/cc-switch`

- **Repository**: `https://github.com/farion1231/cc-switch`
- **Commit SHA**: `3a400d533c06d0de9f53e1104e810ab4c26d58a3`
- **License**: MIT
- **Copyright**: `Copyright (c) 2025 Jason Young` (`LICENSE:1-3`)
- **Ported / Adapted Files**:
  - `src-tauri/src/services/subscription.rs:896-946` (`codex_plan_label`, `title_case_words`, `parse_codex_credits_balance`) → `lib/accounts/codex-direct-usage.mjs` (`normalizeCodexPlan`, `parseCodexCreditsBalance`)
  - `src-tauri/src/services/subscription.rs:973-1043` (`parse_codex_reset_credits` client-side `status == "available"` and `expires_at > now` filtering/sorting, `OpenAI-Beta: codex-1` read-only header, non-fatal fallback) → `lib/accounts/codex-direct-usage.mjs` (`deriveResetCards`, `buildCodexDirectHeaders`, `fetchCodexDirectUsage`)
  - `src-tauri/src/codex_config.rs:1157-1191` (Codex `config.toml` parsing and file-backed credential store verification, ported in `CODEX-SWITCH-2-VAULT`) → `lib/accounts/codex-vault/codex-home.mjs` (`parseCodexConfigToml`, `ensureCodexHomeConfig`)
- **Explicitly Excluded**: Proxy forwarding, automatic OAuth `refresh_token` refresh (`codex_oauth_auth.rs`), and Claude/Antigravity credential reading paths.
