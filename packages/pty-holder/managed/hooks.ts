import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ANTIGRAVITY_EVENTS, getAntigravityNoOpStdout } from './orca/agy-hook-events'
import { CLAUDE_EVENTS } from './orca/claude-managed-hook-events'
import { buildPosixHookPayloadCapture, buildPosixHookSpoolLines, POSIX_HOOK_JSON_STDIN } from './orca/hook-stdin-contract'
import { buildEventDefinition } from './orca/hooks-json-bundle'
import { buildManagedCommandHook, MANAGED_HOOK_TIMEOUT_SECONDS } from './orca/hook-config-schema'
import { wrapPosixHookCommand } from './orca/posix-hook-command'
import { buildPosixScrubSafeEnvRestoreLines } from '../upstream/src/shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { quotePosixShell } from '../upstream/src/shared/shell/launch/shell-argument-quoting'

export function installHooks(directory: string, agent: 'claude' | 'agy') {
  const script = join(directory, 'hook.sh')
  writeFileSync(script, ['#!/bin/sh', ...buildPosixScrubSafeEnvRestoreLines(),
    ...buildPosixHookPayloadCapture('empty-object', agent === 'agy' ? POSIX_HOOK_JSON_STDIN : undefined),
    ...buildPosixHookSpoolLines(agent, 'CUBE_HOOK_EVENT'), 'spool_hook_event', ''].join('\n'), { mode: 0o700 })
  const command = (name: string) => {
    const reply = agent === 'agy' ? getAntigravityNoOpStdout(name) : undefined
    const wrapped = wrapPosixHookCommand(script, { CUBE_HOOK_EVENT: name }, { stdinMayStayOpen: agent === 'agy' })
    return `/bin/sh -c ${quotePosixShell(reply ? `${wrapped}; printf '%s\\n' ${quotePosixShell(reply)}` : wrapped)}`
  }
  if (agent === 'claude') {
    const hooks = Object.fromEntries(CLAUDE_EVENTS.map(({ eventName, definition }) =>
      [eventName, [{ ...definition, hooks: [buildManagedCommandHook(command(eventName))] }]]))
    const settings = join(directory, 'settings.json')
    writeFileSync(settings, JSON.stringify({ hooks }), { mode: 0o600 })
    return ['--settings', settings]
  }
  const hooks = Object.fromEntries([{ eventName: 'SessionStart', schema: 'direct' } as const, ...ANTIGRAVITY_EVENTS]
    .map(event => [event.eventName, [buildEventDefinition(event, command(event.eventName), MANAGED_HOOK_TIMEOUT_SECONDS)]]))
  const gemini = join(directory, 'gemini')
  mkdirSync(join(gemini, 'config'), { recursive: true, mode: 0o700 })
  writeFileSync(join(gemini, 'config', 'hooks.json'), JSON.stringify({ cube: hooks }), { mode: 0o600 })
  return ['--gemini-dir', gemini]
}
