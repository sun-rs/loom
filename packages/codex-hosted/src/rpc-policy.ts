import { CODEX_MODEL, object, type JsonObject } from './protocol.ts';

const fields = new Map<string, readonly string[]>(Object.entries({
  initialize: ['clientInfo', 'capabilities'],
  initialized: [],
  'account/read': ['refreshToken'],
  'account/rateLimits/read': [],
  'model/list': ['cursor', 'limit', 'includeHidden'],
  'config/read': ['cwd', 'includeLayers'],
  'config/requirements/read': [],
  'experimentalFeature/list': ['cursor', 'limit'],
  'collaborationMode/list': [],
  'mcpServerStatus/list': ['cursor', 'limit', 'detail', 'threadId'],
  'skills/list': ['cwds', 'forceReload', 'perCwdExtraUserRoots'],
  'thread/list': ['cursor', 'limit', 'sortKey', 'sortDirection', 'modelProviders', 'sourceKinds',
    'archived', 'cwd', 'searchTerm', 'currentAccountOnly'],
  'thread/loaded/list': ['cursor', 'limit'],
  'thread/read': ['threadId', 'includeTurns'],
  'thread/turns/list': ['threadId', 'cursor', 'limit', 'sortDirection', 'itemsView'],
  'thread/items/list': ['threadId', 'turnId', 'cursor', 'limit', 'sortDirection'],
  'thread/start': ['cwd', 'model', 'modelProvider', 'approvalPolicy', 'ephemeral', 'experimentalRawEvents'],
  'thread/resume': ['threadId', 'cwd', 'model', 'modelProvider', 'approvalPolicy', 'excludeTurns',
    'config', 'path', 'history', 'serviceTier', 'personality', 'sandbox', 'approvalsReviewer'],
  'thread/name/set': ['threadId', 'name'],
  'thread/unsubscribe': ['threadId'],
  'thread/backgroundTerminals/list': ['threadId', 'cursor', 'limit'],
  'thread/settings/update': ['threadId', 'model', 'modelProvider', 'effort', 'serviceTier', 'personality'],
  'turn/start': ['threadId', 'input', 'clientUserMessageId', 'model', 'effort', 'summary', 'personality',
    'cwd', 'approvalPolicy', 'sandboxPolicy', 'serviceTier', 'serviceTierForTurn', 'disabledPluginIds'],
  'turn/steer': ['threadId', 'input', 'clientUserMessageId', 'expectedTurnId'],
  'turn/interrupt': ['threadId', 'turnId'],
  'thread/queue/list': ['threadId'],
  'thread/queue/add': ['threadId', 'input', 'clientUserMessageId', 'responsesapiClientMetadata'],
  'thread/queue/update': ['threadId', 'queuedSubmissionId', 'input', 'responsesapiClientMetadata'],
  'thread/queue/delete': ['threadId', 'queuedSubmissionId'],
  'thread/queue/reorder': ['threadId', 'queuedSubmissionIds'],
  'thread/queue/start': ['threadId', 'queuedSubmissionId'],
}));

export function approvedRoute(configured: JsonObject): boolean {
  return configured.model === CODEX_MODEL && configured.modelProvider === 'openai';
}

export function permitted(method: string, params: JsonObject, role: string): boolean {
  const allowed = fields.get(method);
  if (!allowed || Object.keys(params).some(key => !allowed.includes(key))) return false;
  if (params.model != null && params.model !== CODEX_MODEL) return false;
  if (params.modelProvider != null && params.modelProvider !== 'openai') return false;
  if (params.approvalPolicy != null && params.approvalPolicy !== 'never') return false;
  if (params.approvalsReviewer != null && params.approvalsReviewer !== 'user') return false;
  if (params.config != null && (params.config !== object(params.config) || Object.keys(params.config).length)) return false;
  if (params.history != null || params.path != null && params.path !== '') return false;
  if (method === 'thread/start') {
    return role === 'host' && params.model === CODEX_MODEL && params.ephemeral !== true;
  }
  if (method === 'thread/name/set') return typeof params.name === 'string' && !!params.name.trim();
  return method !== 'account/read' || params.refreshToken !== true;
}

export function pinModel(method: string, params: JsonObject): void {
  if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/settings/update') {
    params.model = CODEX_MODEL;
    params.modelProvider = 'openai';
  }
  if (method === 'turn/start') params.model = CODEX_MODEL;
}
