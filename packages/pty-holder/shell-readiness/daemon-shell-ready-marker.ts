// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/shell-readiness/daemon-shell-ready-marker.ts

// Keep backslashes literal through wrapper interpolation; printf turns them into ESC/BEL.
export const SHELL_READY_MARKER = '\\033]777;orca-shell-ready\\007'
