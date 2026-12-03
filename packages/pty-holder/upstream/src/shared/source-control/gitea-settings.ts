// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/source-control/gitea-settings.ts

export type GiteaGlobalSettings = {
  /** Trusted Gitea/Forgejo server URL (e.g. https://git.company.com) used when ORCA_GITEA_API_BASE_URL is unset. */
  giteaApiBaseUrl?: string | null
}
