# Third-Party Source Attributions

This repository incorporates or adapts pure parsing and read-only client logic from the following MIT-licensed open-source projects, in accordance with their license terms and Loom rulings C34 #2 and C36.

## `yetone/magpie`

- **Repository**: `https://github.com/yetone/magpie`
- **Commit SHA**: `3b7a657e73025373ab5d6e85a2ea4a6fbc178458`
- **License**: MIT
- **Copyright**: `Copyright (c) 2026 yetone` (`LICENSE:1-3`)
- **Ported / Adapted Files**:
  - `internal/provider/codex_request.go:68-153` (`codexClientHeaders`, `codexAccountHeaders`, `codexUserAgent`) → `lib/accounts/codex-direct-usage.mjs` (`codexUserAgent`, `buildCodexDirectHeaders`)
  - `internal/provider/subscription_usage.go:1250-1410` (`codexUsage`, `codexWindow`, `codexHeld`, `codexAtLimit`, workspace/reserve plan sets, credits balance parsing) → `lib/accounts/codex-direct-usage.mjs` (`parseCodexCreditsBalance`, `parseCodexWindow`, `isCodexHeld`)
  - `internal/provider/codex_resets.go:59-224` (`sortResetCards`, `codexResetCreditsWire`, best-effort reset details fallback) → `lib/accounts/codex-direct-usage.mjs` (`deriveResetCards`)
  - `internal/provider/codex_access_only.go:43-47` (`accessTokenRunOut` local JWT `exp` check without token refresh) → `lib/accounts/codex-direct-usage.mjs` (`isAccessTokenExpired`)
  - `internal/provider/codex_expired.go:27-33` (`SignInExpired` 401 expiration detection) → `lib/accounts/codex-direct-usage.mjs` (`isSignInExpiredResponse`)
  - `internal/provider/codex_store.go:188-243` (Codex `config.toml` `cli_auth_credentials_store = "file"` validation and file-backed auth store guard, ported in `CODEX-SWITCH-2-VAULT`) → `lib/accounts/codex-vault/codex-home.mjs` (`parseCodexConfigToml`, `ensureCodexHomeConfig`)
  - `internal/provider/codex_daemon.go:34-139,353-404,475-600` (`CodexDaemonRestart`, `isManagedDaemon`, `daemonPIDs`, `parsePIDFile`, `findCodexDaemon`, `RestartCodexDaemon`, `codexDaemonCommand`, `KeepCodexDaemonCurrent`, `pidFileBehind`, `daemonStarted`, `codexClients`, `isCodexClient`, `splitExe`, ported in `CODEX-SWITCH-3-DAEMON-RESTART` under C38) → `lib/accounts/codex-vault/codex-daemon.mjs` (`CODEX_DAEMON_RESTART_CMD`, `isManagedDaemon`, `parsePidFile`, `readDaemonPidRecords`, `findCodexDaemon`, `stopCodexDaemon`, `restartCodexDaemon`, `keepCodexDaemonCurrent`, `countCodexClients`, `isCodexClient`, `splitExe`)
  - `internal/agent/codex_daemon.go:48-123` (`KeepCodexDaemonCurrent` caller / behind-check pattern, referenced for C38 daemon restart lifecycle) → `lib/accounts/codex-vault/codex-daemon.mjs` (`keepCodexDaemonCurrent`)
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
