import type { MessageInboxMethods } from './messages/message-inbox'
import type { MessageInsertMethods } from './messages/message-insert'
import type { RoleMailboxDeliveryMethods } from './messages/role-mailbox-delivery'
import type { StructuredMailSendStoreMethods } from './messages/structured-mail-send-store'
import type { QuestionThreadsMethods } from './questions/question-threads'
import type { DecisionGateStoreMethods } from './decision-gates/decision-gate-store'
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
  MessageInboxMethods &
  MessageInsertMethods &
  RoleMailboxDeliveryMethods &
  StructuredMailSendStoreMethods &
  QuestionThreadsMethods &
  DecisionGateStoreMethods
