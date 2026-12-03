// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc. See LICENSE.
// Adapted from stablyai/orca@833d887e90db420292bc6613006c615cd7e9e9a1
// src/main/providers/local-pty/local-pty-executable-spawn.ts

import { chmodSync, lstatSync } from 'node:fs'

if (process.platform === 'darwin') {
  const packageDir = new URL('../node_modules/node-pty/', import.meta.url)
  for (const dir of ['build/Release', 'build/Debug', `prebuilds/darwin-${process.arch}`]) {
    const helper = new URL(`${dir}/spawn-helper`, packageDir)
    const entry = lstatSync(helper, { throwIfNoEntry: false })
    if (entry?.isFile() && (entry.mode & 0o100) === 0) {
      chmodSync(helper, (entry.mode & 0o777) | 0o100)
    }
  }
}
