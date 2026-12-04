// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/pty/lifecycle/terminal-spawn-error-copy.ts

export const PTY_ALLOCATION_HINT =
  'Your system cannot allocate any more pty devices. Close some terminals you are not using, then try again.'

export const TERMINAL_PROCESS_LIMIT_HINT =
  'Your system cannot start another terminal process. Close unused terminals or quit unused processes, then try again.'

export const LEGACY_TERMINAL_PROCESS_LIMIT_HINT = [
  'Your system cannot start another terminal process.',
  '',
  'This is usually due to having too many terminal sessions or other processes running.',
  '',
  'Close unused terminals or quit unused processes and try again.'
].join('\n')
