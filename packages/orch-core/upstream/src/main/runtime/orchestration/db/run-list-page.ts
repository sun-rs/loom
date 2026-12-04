import type { RunRow } from './orchestration-records'

export type RunListPage = {
  runs: RunRow[]
  nextCursor: string | null
}

export type RunListCursor = {
  createdAt: string
  id: string
}
