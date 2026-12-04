import { attachDispatchContextStore } from './dispatch-context/dispatch-context-store'
import { attachDispatchCompletion } from './dispatch-context/dispatch-completion'
import { attachDispatchProgress } from './dispatch-context/dispatch-progress'
import { attachWorkerReportSettlement } from './dispatch-context/worker-report-settlement'
import { attachWorkerDispatchStart } from './worker-dispatch/worker-dispatch-start'
import { attachWorkerDispatchOutcome } from './worker-dispatch/worker-dispatch-outcome'
import { attachMutationReceiptStore } from './mutation-receipts/mutation-receipt-store'
import { listDispatchFailureFacts } from '../workers/reports/worker-failure-escalation'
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
  attachDispatchContextStore(ctor)
  attachDispatchCompletion(ctor)
  attachDispatchProgress(ctor)
  attachWorkerReportSettlement(ctor)
  attachWorkerDispatchStart(ctor)
  attachWorkerDispatchOutcome(ctor)
  attachMutationReceiptStore(ctor)
  Object.assign(ctor.prototype, { listDispatchFailureFacts })
}
