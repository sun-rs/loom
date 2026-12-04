// Share refusal envelopes across runtime/CLI; retain call-site messages because older consumers may match published strings.

export type DispatchRefusalReceipt = {
  code: 'task_not_found' | 'task_not_startable'
  message: string
  data: Record<string, unknown>
}

export function taskNotFoundRefusal(
  message: string,
  detail: { taskId: string; runId?: string }
): DispatchRefusalReceipt {
  return {
    code: 'task_not_found',
    message,
    data: detail
  }
}

export type TaskNotStartableDetail = {
  taskId: string
  status: string
  unmetDependencies: string[]
  retryOf?: string
  /** Set when the Task's circuit breaker tripped; an older client ignores it. */
  failureCount?: number
}

export function taskNotStartableRefusal(
  message: string,
  detail: TaskNotStartableDetail
): DispatchRefusalReceipt {
  return {
    code: 'task_not_startable',
    message,
    data: detail
  }
}
