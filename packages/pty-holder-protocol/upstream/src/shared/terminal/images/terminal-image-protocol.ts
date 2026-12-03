// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/images/terminal-image-protocol.ts

// External image-capable agents read this encoder hint; the addon also renders DA1-advertised Sixel and iTerm2 IIP.
export const ORCA_IMAGE_PROTOCOL_ENV = 'ORCA_IMAGE_PROTOCOL'

// Prefer Kitty for truecolor without a palette limit.
export const ORCA_IMAGE_PROTOCOL_VALUE = 'kitty'

// Carried from the remote launch caller to the PTY launch boundary.
export const ORCA_TERMINAL_IMAGE_VIEWER_ENV = 'ORCA_TERMINAL_IMAGE_VIEWER'

// Codex checks for this variable before its terminal allowlist. Zero is a synthetic window ID.
export const CODEX_KITTY_WINDOW_ID = '0'
