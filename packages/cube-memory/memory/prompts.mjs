import { replyConclusion } from '../lib/delivery.mjs';

export const memoryWriteReminder = '如属持久规则，考虑写入记忆。';
export const durableWriteReminder = '本条若含应写内容，请现在写入。';
const background = '背景笔记，仅供参考，使用前核验';
export const observationRules = [
  'Save facts that help future sessions:',
  'user — when you learn the user’s preferences or roles.',
  'feedback — when the user corrects or confirms a practice.',
  'project — when you learn lasting decisions, deadlines or constraints that cannot be inferred from code.',
  'reference — when you learn where to look up external information.',
  'Skip code structure, Git history, facts already documented in the repository, one-off progress and current conversation details.',
  'Use Why: for the reason and How to apply: for when and what to do. Search for duplicates before writing. Update existing entries when facts change and supersede or withdraw outdated entries.',
  '用户纠正/确认工作流程（feedback）存为 `lesson`，项目级红线/期限/决策（project）存为 `ruling`。',
].join('\n');

const storageGuidance = 'For direct writes, map user to preference, project to ruling, and feedback or reference to lesson. ' +
  'A candidate is a pending review record. Follow your role’s write permissions.';
const writeCommands = 'Search with loom mem search and inspect matches with loom mem show. ' +
  'Use loom mem write for new facts, loom mem update for revisions and loom mem invalidate for withdrawn guidance.';

export function memoryStartupPrompt(role, indexText) {
  const guidance = ['leader', 'auditor', 'super'].includes(role) ? [
    'Memory writing',
    observationRules,
    storageGuidance,
    writeCommands,
  ].join('\n') : '';
  return [guidance, indexText].filter(Boolean).join('\n\n');
}
const rules = [
  observationRules,
  storageGuidance,
  '保存能让未来的 agent 做得更好的事实。',
  '一事实一文件。已有事实变化时按原 ID 修订，错误条目用 forget 遗忘。',
  '禁止保存代码结构、Git 历史、已修复的单个 bug、单轮对话细节，以及当前 SHA、分支尖端、在途任务等实时状态。',
  '现行用户指示及项目指令优先。',
  '需要核对正文时按需使用 show <id>。使用记忆时在根轮引用 [memory:<id>]。',
];
const roleRules = {
  super: '维护用户偏好及跨项目裁决与经验。',
  auditor: '维护本项目裁决与偏好，并审查相应候选。',
  leader: '维护本项目经验，并审查经验候选。',
  worker: '用 propose 提交待审候选。',
};
const reminderEvents = new Set(['card_close', 'handover', 'pre_compact']);

export function renderMemoryPrompt({ binding, template = '', entries = [] }) {
  const lines = entries.map(({ line, id, title }) => line ?? `- ${id} — ${title}`);
  return [template, [...rules, roleRules[binding?.role]].filter(Boolean).join('\n'),
    [background, ...lines].join('\n')].filter(Boolean).join('\n\n');
}

export async function handleMemoryEvent({ binding, type, explicitWrite }, { remind, write }) {
  if (reminderEvents.has(type)) {
    await remind?.(['worker', 'reviewer'].includes(binding?.role) ? roleRules[binding.role] :
      [memoryWriteReminder, observationRules].join('\n'));
  }
  if (explicitWrite !== undefined) return write(binding, explicitWrite);
}

const durableMessageSignals = [
  /^(?:纠正|更正|勘误|裁决|决议|决定|偏好|长期规则|correction|ruling|decision|preference|standing rule)[*\s]*[:：]\s*\S/iu,
  /^(?:我|我们)(?:已经|正式)?(?:决定|规定|纠正|更正|确认(?:按|采用|沿用|保留|固定)?(?:此|该|这个|这一|这套)?(?:规则|做法|流程|规范|口径|原则|标准|方式))/u,
  /(?:^|[，,；;。])(?:(?:别|不要)再(?:这么|这样|直接)|(?:是不对的|做法不对|理解错了|弄错了)|(?:记住|注意)[，,：:]\s*(?:以后|不要|别再|必须))/u,
  /(?:^|[，,；;。])(?:(?:我|我们)?(?:已|已经|正式)?确认(?:按|采用|沿用|保留|固定)?(?:此|该|这个|这一|这套)?(?:规则|做法|流程|规范|口径|原则|标准|方式)|就按(?:这个|这套|此|该)(?:做法|方案|流程|规范|原则|标准|方式))/u,
  /^(?:i|we)\s+(?:(?:have|hereby)\s+)?(?:decided|ruled|confirm(?:ed)?\s+(?:this|that|the)\s+(?:rule|practice|approach|workflow|policy|standard|convention))\b/iu,
  /^(?:confirmed|agreed)\b[,\s]+(?:let'?s|we(?:'ll| will| should))?\s*(?:stick with|keep|use|follow|adopt)\b.*\b(?:rule|practice|approach|workflow|policy|standard|convention)\b/iu,
  /\b(?:please\s+)?(?:don'?t|do not|never)\s+(?:do that again|merge directly|run .+ in the root)\b|\b(?:always|never)\s+(?:use|put|keep|follow)\b.*\b(?:going forward|from now on|for all future)\b/iu,
  /^(?:别|不要)\s*(?:用|使用)\s+.+/u,
  /^我不希望(?:你)?(?:再)?\s*.+/u,
  /^stop\s+using\b.+/iu,
  /^(?:(?:以后|今后|从现在起)[，,\s]*)?我(?:更?喜欢|更?偏好|倾向于|习惯于)|^我希望[^。！？]*(?:以后|今后|一律|每次)/u,
  /^(?:(?:from now on|going forward)[,\s]+)?i\s+(?:prefer|would prefer|would rather|always want)\b/iu,
  /^(?:以后|今后|从现在起|自即日起)[，,\s]*\S/u,
  /^(?:from now on|going forward)[,\s]+\S/iu,
];

export function durableUserMessage(text) {
  const conclusion = replyConclusion(text);
  if (conclusion.reason === 'noreply' || /^(?:PASS(?:ED)?|APPROVE(?:D)?)$/u.test(conclusion.tag ?? '')) return false;
  let fence;
  for (const raw of text.split(/\r?\n/u)) {
    const delimiter = /^\s*(`{3,}|~{3,})/u.exec(raw)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter[0] === fence[0] && delimiter.length >= fence.length) fence = undefined;
      continue;
    }
    if (fence || /^\s*>/u.test(raw)) continue;
    const line = raw.replace(/^[#*_\s+-]+/u, '').replace(/^(?:super|user|用户)\s*[:：]\s*/iu, '').trimEnd();
    if (!/[?？]$/u.test(line) && durableMessageSignals.some(pattern => pattern.test(line))) return true;
  }
  return false;
}


export function deliveryMemoryReminder({ role, text = '', fromUser = false, gateRejection = false }) {
  if (!['leader', 'auditor', 'super'].includes(role)) return '';
  return fromUser && durableUserMessage(text) ? durableWriteReminder : gateRejection ? memoryWriteReminder : '';
}
