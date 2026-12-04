type Count = { count: number; ids: readonly string[] };
export function humanDocument<T extends string | Buffer>(output: T): T | string;
export function outputBudget(output: { stdout: string | Buffer; stderr: string; exitCode: number }, mode: 'json' | 'human'):
  { stdout: string | Buffer; stderr: string; exitCode: number };
export function jsonDocument(value: unknown): string;
export function compactGroups<K extends string>(keys: readonly K[], snapshot: Partial<Record<K, Count>>):
  Partial<Record<K, Count & { omitted?: number }>>;
export function jsonPage<T extends { id: string }>(items: readonly T[], nextOffset?: string, offset?: number):
  { items: readonly (T | { id?: string; truncated: true })[]; nextOffset?: string; truncated?: true };
