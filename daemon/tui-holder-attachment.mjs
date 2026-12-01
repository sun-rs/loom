import { holderClient, holderError } from '../holder/protocol.mjs';
import { nativeState } from '../tui/native.mjs';
import { providers } from '../tui/providers.mjs';
import { verifyHolderBuild } from './native-holder.mjs';

export async function verifyTuiHolderAttachment(binding, row, pane, { controller, save = () => {} } = {}) {
  const evidence = binding.evidence;
  if (evidence?.cwd !== row.cwd || row.sessionId && evidence.sessionId && row.sessionId !== evidence.sessionId) {
    throw holderError('HOLDER_IDENTITY');
  }
  const client = holderClient(binding, controller);
  const verify = snapshot => {
    if (snapshot.pipes || snapshot.ended || snapshot.pid !== pane.pid || snapshot.childPid <= 1 ||
        binding.childPid != null && snapshot.childPid !== binding.childPid) throw holderError('HOLDER_IDENTITY');
    verifyHolderBuild(binding, snapshot, save);
  };
  let snapshot = await client.hello();
  verify(snapshot);
  const native = await nativeState(providers[row.cli], { ...evidence,
    sessionId: row.sessionId ?? evidence.sessionId }).readIdentity();
  if (native.identityChanged || row.sessionId && native.sessionId !== row.sessionId) throw holderError('HOLDER_IDENTITY');
  if (controller) {
    snapshot = await client.claim();
    verify(snapshot);
    if (snapshot.epoch !== BigInt(controller.generation)) throw holderError('HOLDER_IDENTITY');
    if (binding.childPid == null) {
      binding.childPid = snapshot.childPid;
      save();
    }
  }
  // The pane owns the live terminal. A journal gap disables holder input
  // guards, while hc/agent-delivery can still use the bound native session.
  return { protocol: 3, childPid: snapshot.childPid, sessionId: native.sessionId ?? null,
    paneCreatedAt: pane.created_ms, holderGeneration: String(snapshot.generation),
    ...(snapshot.gap && { holderGuard: 'journal-gap' }) };
}
