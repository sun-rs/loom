# User launchers and account profiles

Run `loom agy`, `loom claude`, `loom codex`, `loom opencode` or `loom kimi` from the working directory you want the CLI to use. Loom forwards the original argument list, including `--project`, `--help` and `--`. For launcher help, use `loom help <cli>`.

Inside hc, the launcher inherits the current terminal and returns the native exit status. Outside hc, it opens a terminal in the local `用户` space. Loom clears role identity variables and `HC_TERMINAL_ID` before running the CLI.

The global profile table is `~/.loom/accounts.json` in the OS user's home. Loom uses `LOOM_ACCOUNTS_FILE` when set, or `LOOM_HOME/accounts.json` when only `LOOM_HOME` is set. Changing `HOME` inside an agy or Claude session leaves the table location stable. Use a user-owned directory with mode `0700` and a regular user-owned file with mode `0600`.

```json
{
  "accounts": {
    "profiles": [
      {
        "cli": "agy",
        "accountRef": "h",
        "configDir": "/absolute/agy-slot/.gemini/antigravity-cli",
        "models": ["gemini-4-neon"],
        "authAccount": "example-account"
      }
    ],
    "activeProfiles": { "agy": "h" }
  }
}
```

A profile holds metadata. agy requires `authAccount`, and each provider uses distinct absolute `configDir` values and unique account references. Launchers read the global table. Project roles merge the table with `.project/policy.json`. Project profiles win by provider and reference. An explicit project activation wins for that provider. With no explicit activation, a sole profile is selected. Invalid references or directories produce an error.

Run `loom accounts switch <cli> <accountRef>` to change the global activation for future sessions. The command reports any override in the current project. When resuming a role, Loom compares the effective account directory with the recorded directory.

Run `loom accounts migrate /absolute/project-one /absolute/project-two` to preview the agy import. Append `--apply` to install the table and remove exact duplicates from the project policies. The command preserves a timestamped policy backup with its original mode. Directory or account-name conflicts abort the import. Conflicting project activations remain project overrides.

`loom admin accounts switch agy` and `loom admin accounts switch codex` are the project handover and Codex vault operations. In a managed project, `loom accounts switch codex <account>` uses the vault when no global profile matches. Vault switches require an authenticated Super. For global activation and migration help, run `loom help accounts`.
