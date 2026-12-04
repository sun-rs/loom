// Orca 665ee162: src/main/runtime/orchestration/terminal-authority/orchestration-compatibility-authority.ts
import type { SessionKey, SessionTarget } from '../index.ts'

export type CallerIdentity = Readonly<{
  key: SessionKey
}>

export type SessionAuthority = {
  target: SessionTarget
  caller?: CallerIdentity
}
