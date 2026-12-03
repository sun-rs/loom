/** The transport ended. Protocol failures are Orca refusing what Codex wrote, so not an exit. */
export class CodexAppServerExitError extends Error {
  readonly protocolFailure: boolean

  constructor(
    message: string,
    protocolFailure = false,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'CodexAppServerExitError'
    this.protocolFailure = protocolFailure
  }
}
