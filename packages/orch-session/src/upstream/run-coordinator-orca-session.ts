// Orca 665ee162: src/main/runtime/orchestration/db/runs/run-coordinator-orca-session.ts
import type { SessionAddress } from '../index.ts'

export type RunCoordinatorBinding = {
  coordinator_address: SessionAddress | null
  coordinator_address_generation: number | null
  consumer_generation: number
}

/** Count a coordinator address only at its stamped consumer generation. */
export function currentRunCoordinatorAddress(run: RunCoordinatorBinding): SessionAddress | null {
  return run.coordinator_address_generation === run.consumer_generation
    ? run.coordinator_address
    : null
}
