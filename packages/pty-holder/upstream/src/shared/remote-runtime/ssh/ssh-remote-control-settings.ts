// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/remote-runtime/ssh/ssh-remote-control-settings.ts

/** Global settings for SSH hosts controlling this desktop. */
export type SshRemoteControlSettings = {
  /** One-shot guard: hosts saved before the remote CLI control default flip were pinned off. */
  sshRemoteCliControlExistingHostsMigrated?: boolean
  /** SSH hosts already told, once, that they are controlling a desktop browser tab. */
  desktopBrowserBridgeNoticedTargetIds?: string[]
}
