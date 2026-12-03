// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/emulator/emulator-opening-preferences.ts

export type EmulatorOpeningMode = 'last-used' | 'ask' | 'specific'
export type EmulatorDevicePreference = {
  backend: 'ios' | 'android'
  kind: 'avd' | 'device'
  id: string
  name: string
  lastUsedAt: string
}
export type EmulatorSelectionRequired = 'first-use' | 'ask' | 'missing' | 'unavailable'

export function getEmulatorOpeningMode(settings: {
  mobileEmulatorOpeningMode?: EmulatorOpeningMode
  mobileEmulatorDefaultDeviceUdid?: string | null
}): EmulatorOpeningMode {
  return (
    settings.mobileEmulatorOpeningMode ??
    (settings.mobileEmulatorDefaultDeviceUdid ? 'specific' : 'last-used')
  )
}

export type EmulatorOpeningSettings = {
  mobileEmulatorOpeningMode?: EmulatorOpeningMode
  mobileEmulatorRecentDevices?: EmulatorDevicePreference[]
}
