const local = new Set(['initialize', 'initialized', 'account/rateLimits/read']);
const pinned = new Set(['thread/read', 'thread/queue/list', 'turn/interrupt', 'thread/unsubscribe']);
const budgeted = new Set(['turn/start', 'thread/queue/add']);
const unsafe = ['sandboxPolicy', 'approvalPolicy', 'permissions', 'cwd', 'runtimeWorkspaceRoots', 'environments', 'config'];

export function pilotRpcRefusal({ id, method, params = {} }, { thread, opened, cwd, model, book }) {
  if (local.has(method)) return;
  if (method === 'thread/start') {
    if (id === undefined || opened || params.cwd !== cwd || params.model !== model) return 'Pilot thread cwd or Sol model mismatch';
    return;
  }
  if (!pinned.has(method) && !budgeted.has(method)) return 'RPC is outside the pilot allowlist';
  if (!thread || params.threadId !== thread) return 'Pilot thread mismatch';
  if (unsafe.some(key => params[key] != null)) return 'Pilot permission overrides are forbidden';
  if (budgeted.has(method) && (params.model && params.model !== model || params.effort && params.effort !== 'medium' || !book())) {
    return 'Pilot model, reasoning effort or budget mismatch';
  }
}
