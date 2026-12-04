import { attachLifecycleTransition } from './lifecycle-transition'
import { attachRunBinding } from './runs/run-binding'
import { attachRunCreate } from './runs/run-create'
import { attachRunDelivery } from './runs/run-delivery'
import { attachRunLookup } from './runs/run-lookup'
import { attachTaskStore } from './tasks/task-store'
import { attachTaskStatusTransition } from './tasks/task-status-transition'

export function attachOrchestrationDbMethods(ctor: { prototype: object }): void {
  attachRunCreate(ctor)
  attachRunBinding(ctor)
  attachRunLookup(ctor)
  attachRunDelivery(ctor)
  attachTaskStore(ctor)
  attachTaskStatusTransition(ctor)
  attachLifecycleTransition(ctor)
}
