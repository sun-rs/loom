export const skillRoot: string;
export const skillRoles: ['super', 'auditor', 'leader', 'worker'];
export const roleSkillVersion: number;
export const coreByteLimits: Readonly<Record<(typeof skillRoles)[number], number>>;
export const coreTokenLimits: typeof coreByteLimits;
export const maxCoreLines: number;
export const maxModuleTokens: number;
export const skillModuleNames: string[];
export function stripSkillComments(text: string): string;
export function assembleRoleCore(common: string, core: string): string;
export function roleCore(role: string, root?: string): string;
export function skillModules(names: readonly (string | false | null | undefined)[], root?: string): {
  names: string[];
  deferred: string[];
  text: string;
};
