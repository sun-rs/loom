// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/browser/browser-use-settings.ts

export type BrowserUseGlobalSettings = {
  /** Settings > Browser > Agent Browser Use; default-on so existing CLI users keep access until explicitly disabled. */
  agentBrowserUseEnabled?: boolean
}
