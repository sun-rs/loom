import { listDispatchFailureFacts } from '../workers/reports/worker-failure-escalation'
import { attachDecisionGateStore } from './decision-gates/decision-gate-store'
import { attachDispatchCompletion } from './dispatch-context/dispatch-completion'
import { attachDispatchContextStore } from './dispatch-context/dispatch-context-store'
import { attachDispatchProgress } from './dispatch-context/dispatch-progress'
import { attachWorkerReportSettlement } from './dispatch-context/worker-report-settlement'
import { attachMessageInbox } from './messages/message-inbox'
import { attachMessageInsert } from './messages/message-insert'
import { attachRoleMailboxDelivery } from './messages/role-mailbox-delivery'
import { attachStructuredMailSendStore } from './messages/structured-mail-send-store'
import { attachMutationReceiptStore } from './mutation-receipts/mutation-receipt-store'
import { attachLifecycleTransition } from './lifecycle-transition'
import { attachQuestionThreads } from './questions/question-threads'
import { attachRunBinding } from './runs/run-binding'
import { attachRunCreate } from './runs/run-create'
import { attachRunDelivery } from './runs/run-delivery'
import { attachRunLookup } from './runs/run-lookup'
import { attachTaskStore } from './tasks/task-store'
import { attachTaskStatusTransition } from './tasks/task-status-transition'
import { attachWorkerDispatchOutcome } from './worker-dispatch/worker-dispatch-outcome'
import { attachWorkerDispatchStart } from './worker-dispatch/worker-dispatch-start'

export function attachOrchestrationDbMethods(ctor: { prototype: object }): void {
  attachMutationReceiptStore(ctor)
  attachLifecycleTransition(ctor)
  attachRunCreate(ctor)
  attachRunBinding(ctor)
  attachRunLookup(ctor)
  attachRunDelivery(ctor)
  attachMessageInsert(ctor)
  attachRoleMailboxDelivery(ctor)
  attachStructuredMailSendStore(ctor)
  attachMessageInbox(ctor)
  attachQuestionThreads(ctor)
  attachTaskStore(ctor)
  attachTaskStatusTransition(ctor)
  attachWorkerDispatchStart(ctor)
  attachWorkerDispatchOutcome(ctor)
  attachDispatchContextStore(ctor)
  attachDispatchCompletion(ctor)
  attachDispatchProgress(ctor)
  attachWorkerReportSettlement(ctor)
  attachDecisionGateStore(ctor)
  Object.assign(ctor.prototype, { listDispatchFailureFacts })
}
