import { isProviderRecord } from './provider-json-record.ts'

export function readRecord(value: unknown): Record<string, unknown> {
  return isProviderRecord(value) ? value : {}
}
