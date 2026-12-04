// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/crash-reporting/crash-reporting.ts

export type CrashReportDetailValue = string | number | boolean | null
export type CrashReportBreadcrumbData = Record<string, CrashReportDetailValue>

export type CrashReportBreadcrumb = {
  createdAt: string
  name: string
  data?: CrashReportBreadcrumbData
  origin?: string
}

export type CrashReportBreadcrumbInput = Omit<CrashReportBreadcrumb, 'data'> & {
  data?: Record<string, unknown>
}
