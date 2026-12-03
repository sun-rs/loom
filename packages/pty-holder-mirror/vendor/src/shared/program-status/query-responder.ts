// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/program-status/query-responder.ts

import { isProgramStatusQueryBody, PROGRAM_STATUS_QUERY_REPLY } from './protocol.ts'

type OscHandlerParser = {
  registerOscHandler: (
    ident: number,
    callback: (data: string) => boolean
  ) => { dispose: () => void }
}

/** Share OSC 7501 query replies across visible xterm and hidden-pane emulators; the owning parser must answer before the DA1 sentinel. */
export function installProgramStatusQueryResponder(deps: {
  parser: OscHandlerParser
  /** Must already be gated to the reply owner for the chunk being parsed. */
  emitReply: (reply: string) => void
  /** False while replaying restored bytes, whose queries answer no one. */
  shouldReply?: () => boolean
}): { dispose: () => void } {
  return deps.parser.registerOscHandler(7501, (data) => {
    if (isProgramStatusQueryBody(data) && deps.shouldReply?.() !== false) {
      deps.emitReply(PROGRAM_STATUS_QUERY_REPLY)
    }
    // Reports are read from the PTY stream upstream; nothing here draws.
    return true
  })
}
