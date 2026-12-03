// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/workspace-layout/terminal-surfaces/terminal-tab-id.ts

import { isWebTerminalSurfaceTabId, toHostSessionTabId } from '../terminal-surface-id'

export function isValidTerminalTabId(value: string): boolean {
  return value.length > 0 && !value.includes(':')
}

export function isValidHostTerminalTabId(value: string): boolean {
  return isValidTerminalTabId(value) && !isWebTerminalSurfaceTabId(value)
}
export function isValidMirroredHostTerminalTabId(value: string): boolean {
  return isWebTerminalSurfaceTabId(value) && isValidHostTerminalTabId(toHostSessionTabId(value))
}
