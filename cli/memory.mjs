import { daemonAbsent, request } from '../daemon/rpc.mjs';
import { CommandError } from './sessions.mjs';
import { validateMemoryCommand, validateProposalCommand } from '../lib/agent-memory/lib/commands.mjs';

const invalid = () => new CommandError('invalid-arguments', 'Invalid loom mem arguments. See loom mem --help.');

export async function memoryCommand(directory, positionals, values) {
  const [action, target, id] = positionals;
  const revision = values['expected-revision'];
  let command = 'mem';
  let args;
  if (action === 'proposals') {
    if (positionals.length > 3 || [values.entry, values['request-id'], revision].some(value => value !== undefined)) throw invalid();
    command = 'memory-proposals';
    args = { decision: target, id, reason: values.reason };
  } else {
    if (positionals.length > 2 || values.reason !== undefined) throw invalid();
    let entry;
    if (values.entry !== undefined) {
      try { entry = JSON.parse(values.entry); }
      catch { throw invalid(); }
    }
    args = { action, target, entry, requestId: values['request-id'], expectedRevision:
      revision === undefined ? undefined : revision === 'null' ? null : /^[0-9]+$/.test(revision) ? Number(revision) : NaN };
  }
  try { (command === 'mem' ? validateMemoryCommand : validateProposalCommand)(args); }
  catch { throw invalid(); }
  try { return await request(directory, command, args); }
  catch (error) {
    if (daemonAbsent(error)) throw new CommandError('not-ready', 'loomd must be running to access memory');
    if (error instanceof CommandError) throw error;
    throw new CommandError('unavailable', 'Project memory is unavailable');
  }
}
