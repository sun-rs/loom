import type { DispatchContextStoreMethods } from './dispatch-context/dispatch-context-store'
import type { DispatchCompletionMethods } from './dispatch-context/dispatch-completion'
import type { DispatchProgressMethods } from './dispatch-context/dispatch-progress'
import type { WorkerReportSettlementMethods } from './dispatch-context/worker-report-settlement'
import type { WorkerDispatchStartMethods } from './worker-dispatch/worker-dispatch-start'
import type { WorkerDispatchOutcomeMethods } from './worker-dispatch/worker-dispatch-outcome'
import type { MutationReceiptStoreMethods } from './mutation-receipts/mutation-receipt-store'
import type { listDispatchFailureFacts } from '../workers/reports/worker-failure-escalation'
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
  LifecycleTransitionMethods &
  DispatchContextStoreMethods &
  DispatchCompletionMethods &
  DispatchProgressMethods &
  WorkerReportSettlementMethods &
  WorkerDispatchStartMethods &
  WorkerDispatchOutcomeMethods &
  MutationReceiptStoreMethods & { listDispatchFailureFacts: typeof listDispatchFailureFacts }
