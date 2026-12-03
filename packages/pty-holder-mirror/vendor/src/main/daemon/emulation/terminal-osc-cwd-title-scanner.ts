// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/emulation/terminal-osc-cwd-title-scanner.ts

import { extractLastOscTitle } from '../../../shared/agent-status/title/osc-title-extraction.ts'
import { parseFileUriPath } from './osc7-file-uri.ts'
import { extractOscScanTail, scanOsc7Uris } from './osc7-uri-extraction.ts'

const OSC_SCAN_TAIL_LIMIT = 4096

export type TerminalOscCwdTitleScannerOptions = {
  pathFlavor?: 'posix' | 'win32'
  remotePosixAuthority?: boolean
  wslDistro?: string
}

export class TerminalOscCwdTitleScanner {
  private scanTail = ''
  private readonly parseOptions: TerminalOscCwdTitleScannerOptions
  cwd: string | null = null
  lastTitle: string | null = null

  constructor(options: TerminalOscCwdTitleScannerOptions = {}) {
    this.parseOptions = options
  }

  /** Reuse a pre-scanned OSC title when no incomplete OSC tail is open from an earlier chunk. */
  applyPreScannedTitle(title: string | null): boolean {
    if (this.scanTail.length > 0) {
      return false
    }
    if (title !== null) {
      this.lastTitle = title
    }
    return true
  }

  scanOrApplyPreScanned(
    data: string,
    preScanned?: { title: string | null; cleanTail: boolean }
  ): void {
    if (preScanned?.cleanTail && this.applyPreScannedTitle(preScanned.title)) {
      return
    }
    this.scan(data)
  }

  scan(data: string): void {
    // Skip scans on plain output while retaining a trailing ESC for a split OSC introducer.
    if (this.scanTail.length === 0 && !data.includes('\x1b]')) {
      this.scanTail = data.endsWith('\x1b') ? extractOscScanTail(data, OSC_SCAN_TAIL_LIMIT) : ''
      return
    }
    const input = this.scanTail.length === 0 ? data : this.scanTail + data
    this.scanTail = extractOscScanTail(input, OSC_SCAN_TAIL_LIMIT)
    scanOsc7Uris(input, (uri) => {
      const parsed = parseFileUriPath(uri, {
        pathFlavor: this.parseOptions.pathFlavor,
        remotePosixAuthority: this.parseOptions.remotePosixAuthority,
        wslDistro: this.parseOptions.wslDistro
      })
      if (parsed) {
        this.cwd = parsed
      }
    })
    const lastTitle = extractLastOscTitle(input)
    if (lastTitle !== null) {
      this.lastTitle = lastTitle
    }
  }
}
