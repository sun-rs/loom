import type { HistReader } from '@loom/cube-hist';
import type { StructuredMailTransport } from '@loom/orch-core';
import type { LiveSession } from './contract.ts';

export type { Address, Binding, Receipt, Source } from './contract.ts';
export function cubeMailTransport(history: HistReader, binding: LiveSession, timeout?: number): StructuredMailTransport;
