// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/i18n/ui-language-settings.ts

import type { UiLanguage } from './ui-language'

export type UiLanguageSettings = {
  uiLanguage: UiLanguage
  uiLanguageBeforePlugin?: UiLanguage | null
  languagePackSuggestionShown?: boolean
  uiLanguagePortugueseMigrationApplied?: boolean
}
