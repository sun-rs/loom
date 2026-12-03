// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/file-listing/directory-listing-budget.ts

export const DIRECTORY_LISTING_MAX_ENTRIES = 100_000
export const DIRECTORY_LISTING_MAX_RETAINED_BYTES = 8 * 1024 * 1024

export class DirectoryListingCapacityError extends Error {
  readonly code = 'directory_listing_capacity'
  constructor() {
    super('Directory listing is too large to retain safely. Narrow the folder before retrying.')
    this.name = 'DirectoryListingCapacityError'
  }
}

export class DirectoryListingBudget {
  private entries = 0
  private retainedBytes = 0

  record(name: string): void {
    const bytes = name.length * 2 + 128
    if (
      this.entries >= DIRECTORY_LISTING_MAX_ENTRIES ||
      this.retainedBytes + bytes > DIRECTORY_LISTING_MAX_RETAINED_BYTES
    ) {
      throw new DirectoryListingCapacityError()
    }
    this.entries += 1
    this.retainedBytes += bytes
  }
}
