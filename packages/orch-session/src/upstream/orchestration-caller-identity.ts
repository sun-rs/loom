// Orca 665ee162: src/main/runtime/orchestration/addressing/orchestration-caller-identity.ts
import type { SessionAddress } from '../index.ts'
import {
  currentRunCoordinatorAddress,
  type RunCoordinatorBinding
} from './run-coordinator-orca-session.ts'

/** The part of a caller a Run binding stores and matches. */
export type OrchestrationCoordinatorKey = SessionAddress

export function addressOf({ runtime, nativeId }: SessionAddress): string {
  return JSON.stringify([runtime, nativeId])
}

/** Check the current Run's binding against an already authenticated caller's address. */
export function runBoundToCoordinator(
  run: RunCoordinatorBinding,
  caller: OrchestrationCoordinatorKey
): boolean {
  const coordinator = currentRunCoordinatorAddress(run)
  return coordinator !== null && addressOf(coordinator) === addressOf(caller)
}
