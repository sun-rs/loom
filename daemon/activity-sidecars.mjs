import { basename } from 'node:path';
import { openActivityFile } from '../lib/agent-activity/index.mjs';

const maxTail = 8 * 1024 * 1024;
const text = value => typeof value === 'string' ? value : Array.isArray(value) && value.every(part =>
  part?.type === 'text' && typeof part.text === 'string') ? value.map(part => part.text).join('\n') : undefined;

// The provider's native payload and the completion must agree on the call ID.
// Providers that emit child OAR frames are collected directly by HIST-2.
export function nativeToolSidecars(provider, frame) {
  if (frame.agentPath?.length || !Array.isArray(frame.body?.events)) return [];
  const native = frame.body.native;
  const ends = frame.body.events.filter(event => event.kind === 'tool_call_ended' && typeof event.callId === 'string');
  return ends.flatMap(({ callId, content: preview }) => {
    let content;
    if (provider === 'claude') {
      if (native?.type !== 'user' || !Array.isArray(native.message?.content)) return [];
      const results = native.message.content.filter(part => part?.type === 'tool_result' && part.tool_use_id === callId);
      if (results.length !== 1) return [];
      const metadata = native.message.content.filter(part => part?.type === 'tool_result').length === 1 ?
        native.toolUseResult ?? native.tool_use_result : null;
      content = text(metadata?.stdout) ?? text(results[0].content);
    } else if (provider === 'opencode' || provider === 'kimi') {
      const update = native?.params?.update;
      if (update?.toolCallId !== callId || !['completed', 'failed'].includes(update.status)) return [];
      const output = update.rawOutput;
      content = text(output?.output ?? output?.content ?? output?.stdout ?? output);
    }
    return typeof content === 'string' && content.length > (text(preview)?.length ?? 0) ? [{ callId, content }] : [];
  });
}

function fromJournal(session) {
  if (!session.path) return [];
  const file = openActivityFile(session.path);
  try {
    const { size } = file.stat();
    const start = Math.max(0, size - maxTail);
    const bytes = file.read(start, size - start);
    const items = [];
    let pos = start === 0 ? 0 : bytes.indexOf(10) + 1;
    if (start && !pos) return items;
    for (let end; (end = bytes.indexOf(10, pos)) !== -1; pos = end + 1) {
      let row;
      try { row = JSON.parse(bytes.subarray(pos, end).toString('utf8')); }
      catch { continue; }
      if (!Array.isArray(row?.sidecars) || typeof row.streamId !== 'string') continue;
      for (const [index, item] of row.sidecars.entries()) {
        if (typeof item?.callId !== 'string' || typeof item.content !== 'string') continue;
        items.push({ kind: 'output', streamId: row.streamId, callId: item.callId, content: item.content,
          source: { file: basename(session.path), byteOffset: start + pos, pointer: `/sidecars/${index}/content` } });
      }
    }
    return items;
  } finally { file.close(); }
}

export const activitySidecars = { claude: fromJournal, opencode: fromJournal, kimi: fromJournal };
