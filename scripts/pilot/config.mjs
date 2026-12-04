import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const project = 'solars-research';
export const workspace = '/Users/sun/Code/solars-research';
export const target = '/Users/sun/Code/solars';
export const taskDir = '/Users/sun/Code/exp-relay/solars-pilot';
export const pilot = fileURLToPath(new URL('.', import.meta.url));
export const settings = '/Users/sun/.gemini/antigravity-cli/magpie-settings.json';
export const agyModel = 'magpie/deepseek/deepseek-flash';
export const codexModel = 'gpt-6.2-sol';
export const codex = '/opt/homebrew/bin/codex';
export const defaultCodexHome = homedir() + '/.codex';
export const goal = '只读研究 Solars 为什么停滞：现状、主要模块、最近卡与失败点、阻塞原因；产出研究报告与 3–8 张候选任务（不施工）';
export const limits = { wallMs: 3 * 60 * 60 * 1000, codex: 120, agy: 60, memoryCalls: 5, memoryTokens: 12000 };
export const expectedGitDirectory = target + '/.git';
export const gateTaskId = 'SOLARS-RESEARCH-PHASE';
// Standardized API-price equivalents per million tokens. See PROVENANCE.md.
const flash = { vendor: 'DeepSeek', rates: { input: 0.30, cacheRead: 0.006, output: 1.20 } };
export const usageProviders = {
  leader: flash, auditor: flash, worker: { vendor: 'OpenAI', rates: { input: 2, cacheRead: 0.10, output: 10 } },
};
