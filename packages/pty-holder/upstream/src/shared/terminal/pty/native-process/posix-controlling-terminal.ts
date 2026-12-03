// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/pty/native-process/posix-controlling-terminal.ts

export function hasControllingTty(tty: string | undefined): tty is string {
  return (
    typeof tty === 'string' &&
    tty !== '' &&
    tty !== '?' &&
    tty !== '??' &&
    tty !== '-' &&
    tty !== '0' &&
    !/^0,\d+$/.test(tty)
  )
}
