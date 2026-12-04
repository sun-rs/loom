import type { listDispatchFailureFacts } from '../workers/reports/worker-failure-escalation'
import type { DecisionGateStoreMethods } from './decision-gates/decision-gate-store'
import type { DispatchCompletionMethods } from './dispatch-context/dispatch-completion'
import type { DispatchContextStoreMethods } from './dispatch-context/dispatch-context-store'
import type { DispatchProgressMethods } from './dispatch-context/dispatch-progress'
import type { WorkerReportSettlementMethods } from './dispatch-context/worker-report-settlement'
import type { MessageInboxMethods } from './messages/message-inbox'
import type { MessageInsertMethods } from './messages/message-insert'
import type { RoleMailboxDeliveryMethods } from './messages/role-mailbox-delivery'
import type { MutationReceiptStoreMethods } from './mutation-receipts/mutation-receipt-store'
import type { LifecycleTransitionMethods } from './lifecycle-transition'
import type { QuestionThreadsMethods } from './questions/question-threads'
import type { RunBindingMethods } from './runs/run-binding'
import type { RunCreateMethods } from './runs/run-create'
import type { RunDeliveryMethods } from './runs/run-delivery'
import type { RunLookupMethods } from './runs/run-lookup'
import type { TaskStoreMethods } from './tasks/task-store'
import type { TaskStatusTransitionMethods } from './tasks/task-status-transition'
import type { WorkerDispatchOutcomeMethods } from './worker-dispatch/worker-dispatch-outcome'
import type { WorkerDispatchStartMethods } from './worker-dispatch/worker-dispatch-start'
import type { StructuredMailSendStoreMethods } from './messages/structured-mail-send-store'

export type OrchestrationDbMethods = MutationReceiptStoreMethods &
  LifecycleTransitionMethods &
  RunCreateMethods &
  RunBindingMethods &
  RunLookupMethods &
  RunDeliveryMethods &
  MessageInsertMethods &
  RoleMailboxDeliveryMethods &
  MessageInboxMethods &
  QuestionThreadsMethods &
  TaskStoreMethods &
  TaskStatusTransitionMethods &
  WorkerDispatchStartMethods &
  WorkerDispatchOutcomeMethods &
  StructuredMailSendStoreMethods &
  DispatchContextStoreMethods &
  DispatchCompletionMethods &
  DispatchProgressMethods &
  WorkerReportSettlementMethods &
  DecisionGateStoreMethods & { listDispatchFailureFacts: typeof listDispatchFailureFacts }
