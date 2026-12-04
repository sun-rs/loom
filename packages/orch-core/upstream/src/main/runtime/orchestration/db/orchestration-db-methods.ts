import type { LifecycleTransitionMethods } from './lifecycle-transition'
import type { RunBindingMethods } from './runs/run-binding'
import type { RunCreateMethods } from './runs/run-create'
import type { RunDeliveryMethods } from './runs/run-delivery'
import type { RunLookupMethods } from './runs/run-lookup'
import type { TaskStoreMethods } from './tasks/task-store'
import type { TaskStatusTransitionMethods } from './tasks/task-status-transition'

export type OrchestrationDbMethods = RunCreateMethods &
  RunBindingMethods &
  RunLookupMethods &
  RunDeliveryMethods &
  TaskStoreMethods &
  TaskStatusTransitionMethods &
  LifecycleTransitionMethods
