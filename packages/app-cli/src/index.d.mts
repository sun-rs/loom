type View = { role?: string; all?: boolean; includeInternal?: boolean };
export type Terminal = { width?: number; columns?: number; isTTY?: boolean; env?: NodeJS.ProcessEnv };
export type Entry = { path: string[]; summary: string; dispatch?: string; examples?: { args: string[]; advanced?: boolean }[] };
export type Manifest = { program: string; roles: readonly string[]; commands: readonly Entry[] };
type ErrorInfo = { message: string; code?: string; rule?: string };
type Base = { entry: Entry; view: View; mode: 'human' | 'json'; args: string[]; aliases: string[][] };
type Invocation = Base & ({ kind: 'help'; exitCode?: never } |
  { kind: 'error'; error: ErrorInfo & { code: string; rule: string }; exitCode: number; suggestion?: Entry; optionSuggestion?: string } |
  { kind: 'command'; values: Record<string, string | boolean | string[] | undefined>;
    params: Record<string, string | string[] | undefined>; positionals: string[]; exitCode?: never });
type List = { title?: string; columns: readonly string[]; rows: readonly (readonly unknown[])[]; empty?: string };
type Result = { human?: string | List; jsonDocument?: string | Buffer; warnings?: readonly string[]; exitCode?: number; error?: ErrorInfo };
export function loadManifest(source: string | Manifest): Manifest;
export function validateManifest(value: unknown): true;
export function parseInvocation(manifest: Manifest, argv: string[], view?: View): Invocation;
export function renderOutput(manifest: Manifest, invocation: Invocation, result?: Result, terminals?: { stdout?: Terminal; stderr?: Terminal }):
  { stdout: string | Buffer; stderr: string; exitCode: number };
export function renderHelp(manifest: Manifest, path?: string[], view?: View, terminal?: Terminal): string;
export { renderSkillIndex } from './help.mjs';
export function renderList(list: List, terminal?: Terminal): string;
export function displayWidth(text: string): number;
export function wrapText(text: string, width: number): string[];
