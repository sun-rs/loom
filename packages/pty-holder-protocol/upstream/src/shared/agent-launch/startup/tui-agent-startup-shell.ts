// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/agent-launch/startup/tui-agent-startup-shell.ts

import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'

/** posix output must parse identically across Unix shells including fish; remote/WSL shell detection is not reliable enough to choose a separate dialect. */
export type AgentStartupShell = 'posix' | 'powershell' | 'cmd'

type WindowsStartupShell = Extract<AgentStartupShell, 'powershell' | 'cmd'>

/** The emitted Unix forms use env prefixes, sh -c and semicolon chaining accepted by fish too. */
function quotePortableUnixArg(value: string): string {
  if (!value) {
    return "''"
  }
  const parts: string[] = []
  let literal = ''
  const flushLiteral = (): void => {
    if (literal) {
      parts.push(`'${literal}'`)
      literal = ''
    }
  }
  for (const char of value) {
    if (char === "'") {
      flushLiteral()
      parts.push(`"'"`)
    } else if (char === '\\') {
      flushLiteral()
      parts.push(`"\\\\"`)
    } else {
      literal += char
    }
  }
  flushLiteral()
  return parts.join('')
}

function quoteCmdStartupArg(value: string): string {
  if (!value) {
    return '""'
  }
  // Inside "...", cmd.exe treats ^&|<>() literally; double quotes/trailing backslashes for
  // CommandLineToArgvW, and keep % outside quotes so cmd never expands %VAR%.
  return value
    .split('%')
    .map((part) => {
      if (!part) {
        return ''
      }
      const escaped = part.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, '$1$1')
      return `"${escaped}"`
    })
    .join('^%')
}

export function quoteStartupArg(value: string, shell: AgentStartupShell): string {
  if (shell === 'powershell') {
    return quotePowerShellLiteral(value)
  }
  if (shell === 'cmd') {
    return quoteCmdStartupArg(value)
  }
  return quotePortableUnixArg(value)
}
