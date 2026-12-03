// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/main/runtime/rpc/core.ts

import type { ZodType } from 'zod'
import type { HolderSendResult } from '@loom/pty-holder-protocol/terminal-send-contract'
import type { TerminalSendParameters } from './methods/terminal/terminal-send-method'

type RpcMethodPermission = 'workspace'
type RpcContext = {
  runtime: {
    sendTerminalAgentPrompt(params: TerminalSendParameters): Promise<HolderSendResult>
    getTerminalSendReceipt(terminal: string, actionId: string): Promise<HolderSendResult>
  }
}

// No schema means no params; the handler must not read its first argument.
type RpcParsedParams<TSchema extends ZodType | null> = TSchema extends ZodType
  ? TSchema['_output']
  : void

// Preserve literal name, schema and result types until the registry boundary.
export type RpcTypedMethod<TName extends string, TSchema extends ZodType | null, TResult> = {
  readonly name: TName
  // Every new method must explicitly choose caller permissions.
  readonly permission: RpcMethodPermission
  readonly params: TSchema
  readonly handler: (params: RpcParsedParams<TSchema>, ctx: RpcContext) => TResult
}

export function defineMethod<TName extends string, TSchema extends ZodType | null, TResult>(
  spec: RpcTypedMethod<TName, TSchema, TResult>
): RpcTypedMethod<TName, TSchema, TResult> {
  return spec
}

export class InvalidArgumentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidArgumentError'
  }
}
