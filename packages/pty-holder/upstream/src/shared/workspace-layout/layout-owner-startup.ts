// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 60f0d45851bd1ec1c630dc151082478f205988b6: src/shared/workspace-layout/layout-owner-startup.ts

/** The desktop's override, either way; without it the desktop reads LAYOUT_OWNER_FLAG_FILE_NAME in userData. */
export const LAYOUT_OWNER_ENV = 'ORCA_LAYOUT_OWNER'
/** orcad and Electron serve read only this, so a desktop's choice never flips a server. */
export const SERVER_LAYOUT_OWNER_ENV = 'ORCA_SERVER_LAYOUT_OWNER'
/** The host's resolved value; every host recomputes it, so an inherited copy is a parent's. */
export const LAYOUT_OWNER_RESOLVED_ENV = 'ORCA_LAYOUT_OWNER_RESOLVED'
/** Every layout-owner variable: none may reach a user's terminal or agent, where it would switch their Orca or Vitest. */
export const LAYOUT_OWNER_ENV_KEYS = [
  LAYOUT_OWNER_ENV,
  SERVER_LAYOUT_OWNER_ENV,
  LAYOUT_OWNER_RESOLVED_ENV
] as const
