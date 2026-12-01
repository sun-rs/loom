import { createHash } from 'node:crypto';
import { deliveryId, replyConclusion } from '../lib/agent-memory/lib/delivery.mjs';

export { deliveryFailed, deliveryId, replyConclusion } from '../lib/agent-memory/lib/delivery.mjs';

export const messageIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isBlockedReply = body => replyConclusion(body).tag === 'BLOCKED';
export function wireText(id, message) {
  return `[loom:${id}]\n${message}`;
}
export const payloadDigest = text => createHash('sha256').update(text).digest('hex');
export const gateVerdict = body => typeof body === 'string' ?
  /^(PASS|APPROVE|REJECT|BLOCKED)$/.exec(body.split(/\r?\n/, 1)[0])?.[1] : undefined;
export function receiptFields(body) {
  const rulingsVersion = /^rulingsVersion:[ \t]*([a-f0-9]{64})[ \t]*$/im.exec(body)?.[1];
  const evidence = /^evidence:?[ \t]+([^\r\n]+)$/im.exec(body)?.[1]?.trim();
  return { bodyDigest: payloadDigest(body), ...(rulingsVersion && { rulingsVersion }), ...(evidence && { evidence }) };
}
export function conclusoryReply(text, gate = false) {
  const { tag, reason } = replyConclusion(text);
  if (tag) return true;
  if (!gate || reason !== 'missing-tag') return false;
  const first = text.trimStart().split(/\r?\n/, 1)[0];
  return /批准|退回|拒绝|复核通过|审核通过|可合入|暂缓合入|禁止合入|阻断|^(?:accepted|changes requested|looks good|no blockers)\b/i.test(first);
}

export function combinedDeliveryText(message, waves, separator = message.waveSeparator ?? '\n\n') {
  if (message.wireBody !== undefined) return message.wireBody;
  const body = waves.length ? [...(message.superPriority ? ['Loom Super message', message.text, '--- Loom wave results ---'] :
    ['Loom worker results', message.text]), ...waves.map(wave => wave.text)].join(separator) : message.text;
  return message.orgAppendix ? body + '\n\n' + message.orgAppendix : body;
}

export const claudeDigestVersion = 2;

export function claudeNativeDigest(prompt, id, expected) {
  if (typeof prompt !== 'string' || deliveryId(prompt) !== id) return;
  let input = prompt.trimStart();
  let terminalNewline;
  const pasted = /^<pasted_content(?: id="([a-zA-Z0-9_-]+)")?>\r?\n/.exec(input);
  if (pasted) {
    const closing = `</pasted_content${pasted[1] ? ` id="${pasted[1]}"` : ''}>`;
    input = input.slice(pasted[0].length);
    const end = input.lastIndexOf(`\n${closing}`);
    // Keep stray bytes after the close tag, including a replacement
    // character produced by a short write. They are part of the input.
    if (end >= 0) {
      const after = input.slice(end + 1 + closing.length).replace(/^\r?\n/, '');
      const start = input[end - 1] === '\r' ? end - 1 : end;
      if (!after) terminalNewline = input.slice(start, end + 1);
      input = input.slice(0, start) + after;
    }
  }
  const prefix = `[loom:${id}]`;
  if (!input.startsWith(prefix)) return;
  const body = input.slice(prefix.length).replace(/^\r?\n/, '');
  // Claude can reuse the payload's own newline as the wrapper separator.
  // Accept it only if that exact variant matches the reserved body.
  if (terminalNewline && expected && payloadDigest(body + terminalNewline) === expected) return expected;
  return payloadDigest(body);
}

export function agyDeliveryParts(text, expected) {
  const id = deliveryId(text);
  if (!id) return [];
  const prefix = `[loom:${id}]`;
  const body = text.slice(text.indexOf(prefix) + prefix.length).replace(/^\r?\n/, '');
  const whole = payloadDigest(body);
  const first = { id, digest: whole };
  if (!expected(id) || expected(id) === whole) return [first];
  // A nested marker only counts when independently reserved and its entire
  // remaining payload matches. A Loom marker quoted in a valid input is text.
  const suffixes = [...body.matchAll(/\[loom:([0-9a-f-]{36})\]\r?\n/g)].flatMap(match => {
    const next = match[1];
    if (next === id || !expected(next)) return [];
    const digest = payloadDigest(body.slice(match.index + match[0].length));
    return digest === expected(next) ? [{ id: next, digest, index: match.index }] : [];
  });
  if (suffixes.length !== 1) return [first];
  const [next] = suffixes;
  return [{ id, digest: payloadDigest(body.slice(0, next.index)) }, { id: next.id, digest: next.digest }];
}
