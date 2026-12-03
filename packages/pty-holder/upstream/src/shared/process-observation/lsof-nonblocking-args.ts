// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/process-observation/lsof-nonblocking-args.ts

// Without -b, dead network mounts leave unkillable stat helpers per scan; -w hides the resulting warnings.
// Use only without file arguments: -b rejects queries such as -U <path> and +D <dir>.
export const LSOF_NONBLOCKING_ARGS = ['-b', '-w'] as const
