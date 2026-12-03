// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/main/antigravity/antigravity-brain-paths.ts

import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

const AGY_DEFAULT_APP_DATA_DIR = 'antigravity-cli'
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/
function readGoFlag(args: readonly string[], names: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    for (const name of names) {
      if (arg === name) {
        const next = args[index + 1]
        if (next !== undefined && !next.startsWith('-')) {
          return next
        }
      } else if (arg.startsWith(`${name}=`)) {
        return arg.slice(name.length + 1)
      }
    }
  }
  return undefined
}

/** Resolve the `brain/` folder that a launched `agy acp` process writes conversations to. */
export function resolveAntigravityBrainDir(
  launch: { args: readonly string[]; env: Readonly<Record<string, string>> },
  fallbackHome: string = homedir()
): string {
  const geminiDir =
    readGoFlag(launch.args, ['--gemini-dir', '--gemini_dir', '-gemini-dir', '-gemini_dir']) ??
    launch.env.GEMINI_HOME ??
    join(launch.env.HOME ?? launch.env.USERPROFILE ?? fallbackHome, '.gemini')
  const appDataDir =
    readGoFlag(launch.args, [
      '--app-data-dir',
      '--app_data_dir',
      '-app-data-dir',
      '-app_data_dir'
    ]) ?? AGY_DEFAULT_APP_DATA_DIR
  return isAbsolute(appDataDir) ? join(appDataDir, 'brain') : join(geminiDir, appDataDir, 'brain')
}

export function antigravityTranscriptPath(brainDir: string, conversationId: string): string {
  return join(brainDir, conversationId, '.system_generated', 'logs', 'transcript.jsonl')
}

export function isSafeAntigravityConversationId(id: string): boolean {
  return CONVERSATION_ID.test(id)
}
