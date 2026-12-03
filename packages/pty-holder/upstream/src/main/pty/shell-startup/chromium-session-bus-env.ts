// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/pty/shell-startup/chromium-session-bus-env.ts

const CHROMIUM_DISABLED_SESSION_BUS = 'disabled:'

/** Remove Chromium's no-bus marker so children try $XDG_RUNTIME_DIR/bus; preserve real addresses. */
export function removeChromiumDisabledSessionBus(env: Record<string, string | undefined>): void {
  if (env.DBUS_SESSION_BUS_ADDRESS === CHROMIUM_DISABLED_SESSION_BUS) {
    delete env.DBUS_SESSION_BUS_ADDRESS
  }
}
