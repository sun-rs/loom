// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity.ts

// New stop-explanation rows need providerExited or these prefixes; otherwise native-chat-cut-turn-notice derives a duplicate notice.

/** The exit row the child-exit settle writes for an unexpected exit, keyed by the child that exited. */
export const PROVIDER_EXIT_ROW_PREFIX = 'provider-exit:'
/** The exit row a reopen or acquire writes for a generation found dead. */
export const STALE_SESSION_ROW_PREFIX = 'stale-session:'
/** The note the restart continuation leaves about its outcome. */
export const RESTART_CONTINUATION_ROW_PREFIX = 'restart-continuation:'
