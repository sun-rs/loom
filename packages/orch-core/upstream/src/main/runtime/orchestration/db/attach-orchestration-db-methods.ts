import { attachMessageInbox } from './messages/message-inbox'
import { attachMessageInsert } from './messages/message-insert'
import { attachRoleMailboxDelivery } from './messages/role-mailbox-delivery'
import { attachStructuredMailSendStore } from './messages/structured-mail-send-store'
import { attachQuestionThreads } from './questions/question-threads'
import { attachDecisionGateStore } from './decision-gates/decision-gate-store'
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
  attachMessageInbox(ctor)
  attachMessageInsert(ctor)
  attachRoleMailboxDelivery(ctor)
  attachStructuredMailSendStore(ctor)
  attachQuestionThreads(ctor)
  attachDecisionGateStore(ctor)
}
