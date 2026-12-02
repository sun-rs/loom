import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { receipt, stalledDelivery, stallText } from '../inbox/engine.mjs';
import { deliveryFailed, messageIdPattern } from '../inbox/message.mjs';
import { lookup } from '../inbox/store.mjs';
import { addressPattern } from '../inbox/tui.mjs';
import { daemonAbsent, request } from '../daemon/rpc.mjs';
import { requireClientProjectScope } from '../daemon/socket-auth.mjs';
import { managedProject, projectDirectory, projectReceipt } from './project.mjs';

const sendUsage = 'loom send <target> [--mode queue|interrupt] [--from ADDR] [--project DIR] [--expect-reply|--wait] "<message>"';
async function waitForReply(project, response) {
  const deadline = Date.now() + 300_000;
  let current;
  do {
    current = lookup(project, response.id);
    if (current?.completion?.body || current?.completion?.noReply || deliveryFailed(current) || current && stalledDelivery(current)) break;
    await sleep(250);
  } while (Date.now() < deadline);
  const result = { ...response, ...(current && { ...receipt(current), phase: current.phase }) };
  if (current?.completion?.body) return { ...result, reply: current.completion.body };
  const code = current?.phase === 'corrupted' ? 'corrupted' :
    deliveryFailed(current) ? 'not-ready' : current?.completion ? 'unavailable' : 'uncertain';
  const stalled = current && stalledDelivery(current) &&
    stallText({ id: current.id, target: current.target.addr, reason: result.reason, ageMs: result.ageMs });
  return { ...result, ok: false, error: { code, message: stalled || current?.issue ||
    (current?.completion?.unconfirmed ? 'Native final reply is unconfirmed' :
      current?.completion ? 'No native final reply' : 'Still waiting for a reply') } };
}

export async function send(args, invocation) {
  let parsed = invocation;
  if (invocation.kind !== 'command') {
    // Generate the original Node parser error when the manifest rejects the arguments.
    const options = Object.fromEntries(invocation.entry.options.map(({ name, type }) => [name, { type }]));
    try {
      parsed = parseArgs({ args, allowPositionals: true, options: { ...options, json: { type: 'boolean' } } });
    } catch (error) {
      throw Object.assign(error, { code: 'invalid-arguments' });
    }
  }
  const { values, positionals: [target, text] } = parsed;
  const { mode = 'queue', id, batch, reason, urgent, 'batch-size': size, 'expect-reply': expectReply, wait } = values;
  const from = values.from;
  const invalid = message => { throw Object.assign(new Error(message), { code: 'invalid-arguments' }); };
  if (wait && process.env.LOOM_ADDR) {
    invalid('--wait is unavailable in a managed session. Use --expect-reply to request an inbox reply.');
  }
  if (parsed.positionals.length !== 2 || !addressPattern.test(target) ||
      from !== undefined && !addressPattern.test(from) || !['queue', 'steer', 'interrupt'].includes(mode) ||
      id !== undefined && !messageIdPattern.test(id) ||
      (batch !== undefined || size !== undefined) && (!messageIdPattern.test(batch ?? '') || !/^[1-9]\d*$/.test(size ?? '')) ||
      !text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) invalid(sendUsage);
  const project = projectDirectory(values.project);
  requireClientProjectScope(project);
  if (!managedProject(project)) {
    if (reason !== undefined || values['next-card']) invalid('Worker dispatch options require a daemon-managed session');
    return { ok: false, error: { code: 'unsupported', message: 'TUI delivery requires a daemon-managed loom-pty session' },
      ...projectReceipt(project) };
  }

  let response;
  try {
    response = await request(project, 'send', { target, mode, from, text, id, batch, expectReply, reason, urgent, nextCard: values['next-card'],
      batchSize: size === undefined ? undefined : Number(size) });
  } catch (error) {
    if (daemonAbsent(error)) throw Object.assign(new Error('loomd is not running for this project'), { code: 'not-ready' });
    throw error;
  }
  return { ...(wait && response.status !== 'recorded' ? await waitForReply(project, response) : response), ...projectReceipt(project) };
}
