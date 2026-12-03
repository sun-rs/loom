// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal-themes/popular-dark.ts

import { mergeTerminalThemeCatalogs } from './terminal-theme-catalog-merge'
import { POPULAR_DARK_CORE_TERMINAL_THEMES } from './popular-dark-core'
import { POPULAR_DARK_EXTENDED_TERMINAL_THEMES } from './popular-dark-extended'

export const POPULAR_DARK_TERMINAL_THEMES = mergeTerminalThemeCatalogs(
  POPULAR_DARK_CORE_TERMINAL_THEMES,
  POPULAR_DARK_EXTENDED_TERMINAL_THEMES
)
