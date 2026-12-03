// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/source-control/ai/generation/generation-argument.ts

export type GenerationArgument = string | { value: string; literal: true }

export function generationArgumentText(argument: GenerationArgument): string {
  return typeof argument === 'string' ? argument : argument.value
}

/** Task text cannot become an option name or terminator while recipe options are composed. */
export function generationOptionTokens(args: readonly GenerationArgument[]): string[] {
  return args.map((argument) => (typeof argument === 'string' ? argument : 'literal-task-text'))
}
