import type { Entry, Manifest } from './index.mjs';

type SkillSelection = { role?: string; topic?: string; all?: boolean };
export function skillSections(manifest: Manifest, selection?: SkillSelection):
  { role: string; topics: { topic: string; commands: Entry[] }[] }[];
export function renderSkillIndex(manifest: Manifest, selection?: SkillSelection): string;
