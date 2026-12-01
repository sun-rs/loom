# OAR TUI runtime

`createTuiRuntime(cli)` supports Claude Code, Codex, and Antigravity. `createTuiRegistry()` adds `claude-tui`, `codex-tui`, and `agy-tui` alongside the existing headless runtimes. OAR consumers get the session record stream, prompt, local queue, withdrawal, guarded abort, and disposal. The provider adapters supply launch arguments, screen rules, and native hooks. The local OAR queue is in memory. loomd owns its durable inbox and uses the same transport directly when managing a pane or reconnecting after restart.

`openNativeTui()` resolves Codex/Antigravity from their absolute path or a standard installation directory and starts `tui/loom-pty` under hc. Per user ruling (2026-11-27), Claude must always launch through its CCP entry (`/Users/sun/.local/bin/claude`, configurable only to a CCP entry via `LOOM_CLAUDE_CCP_BIN`; direct native binaries are refused with `ccp-required`) without hook injection, relying on Claude's session transcript for turn boundaries, delivery confirmation, and context usage. Use `LOOM_CODEX_BIN` or `LOOM_AGY_BIN` for other non-Claude locations. The pane runs independently of loomd. Its launch records associate the control socket, native event sink, request book, and exit record with the process incarnation. A failed wrapper before native launch can leave a plain hc pane for a human. The transport and fallback reason appear in Loom receipts.


Use `boundTranscript: false` to scope evidence reads to the specified state directory. Antigravity records hook activity directly from the payload in this mode.
