// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/emulation/xterm-env-polyfill.ts

// Import before @xterm/headless: ELECTRON_RUN_AS_NODE lacks the window global its environment check expects.
if (globalThis.window === undefined) {
  ;(globalThis as Record<string, unknown>).window = globalThis
}
