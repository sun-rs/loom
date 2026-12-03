// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/feature-education/explore/review-steps.ts

export type ReviewStepId = 'notes' | 'pr-view' | 'ship'

export type ReviewStep = {
  readonly id: ReviewStepId
  readonly name: string
  readonly subtitle: string
  readonly description: string
}

export const REVIEW_STEPS: readonly ReviewStep[] = [
  {
    id: 'notes',
    name: 'Notes',
    subtitle: 'Notes & diffs',
    description: 'Send focused review notes to an agent.'
  },
  {
    id: 'pr-view',
    name: 'PR checks',
    subtitle: 'PR checks & comments',
    description: 'See PR status in the Checks tab.'
  },
  {
    id: 'ship',
    name: 'Ship with AI',
    subtitle: 'Ship with AI',
    description: 'Let AI prepare commit and PR drafts for you.'
  }
] as const

export function getReviewSteps(): readonly ReviewStep[] {
  return REVIEW_STEPS
}
