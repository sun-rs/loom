// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/main/daemon/protocol/daemon-hello-protocol.ts

export type HelloMessage = {
  type: 'hello'
  version: number
  token: string
  clientId: string
  role: 'control' | 'stream'
  /** Stream framing the client can read. Daemons that predate it ignore it and stay on NDJSON. */
  streamFraming?: string
}

export type DaemonEndpointIdentity = {
  pid: number
  startedAtMs: number
  launchNonce: string
  /** Optional launch metadata. Absent from daemons that predate it; readers must fall back. */
  entryPath?: string
  appVersion?: string
  spawnerExecPath?: string
}

export type HelloResponse = {
  type: 'hello'
  ok: boolean
  error?: string
  daemonIdentity?: DaemonEndpointIdentity
  /** Echoed only when the daemon switches this stream socket to that framing after this line. */
  streamFraming?: string
  /** How this daemon's live emulators resize (daemon-history-replay-pty.ts); absent means xterm's. */
  resizeModel?: string
  /** Opt-in screen projection support, advertised on the authenticated control connection. */
  visibleProjectionSnapshots?: true
  /** Holder capability for authenticated terminal.send and terminal.sendReceipt. */
  terminalSendReceipts?: true
}
