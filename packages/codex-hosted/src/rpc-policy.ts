import { CODEX_MODEL, object, type JsonObject } from './protocol.ts';

const fields = new Map<string, readonly string[]>(Object.entries({
  initialize: ['clientInfo', 'capabilities'],
  initialized: [],
  'account/read': ['refreshToken'],
  'account/bedrock/checkGovCloudRequirements': [],
  'account/rateLimits/read': [],
  'model/list': ['cursor', 'limit', 'includeHidden', 'modelProvider'],
  'config/read': ['cwd', 'includeLayers'],
  'config/requirements/read': [],
  'configRequirements/read': [],
  'hooks/list': ['cwds', 'threadId'],
  'experimentalFeature/list': ['cursor', 'limit'],
  'collaborationMode/list': [],
  'mcpServerStatus/list': ['cursor', 'limit', 'detail', 'threadId'],
  'skills/list': ['cwds', 'forceReload', 'perCwdExtraUserRoots'],
  'thread/list': ['cursor', 'limit', 'sortKey', 'sortDirection', 'modelProviders', 'sourceKinds',
    'archived', 'cwd', 'searchTerm', 'currentAccountOnly', 'includedThreadIds', 'excludedThreadIds',
    'originators', 'sectionId', 'useStateDbOnly', 'parentThreadId', 'ancestorThreadId', 'attachedToThreadId'],
  'thread/loaded/list': ['cursor', 'limit'],
  'thread/read': ['threadId', 'includeTurns'],
  'thread/goal/get': ['threadId'],
  'thread/turns/list': ['threadId', 'cursor', 'limit', 'sortDirection', 'itemsView'],
  'thread/items/list': ['threadId', 'turnId', 'cursor', 'limit', 'sortDirection'],
  'thread/start': ['cwd', 'model', 'modelProvider', 'approvalPolicy', 'ephemeral', 'experimentalRawEvents'],
  'thread/resume': ['threadId', 'cwd', 'model', 'modelProvider', 'approvalPolicy', 'excludeTurns',
    'config', 'path', 'history', 'serviceTier', 'personality', 'sandbox', 'approvalsReviewer',
    'initialTurnsPage'],
  'thread/name/set': ['threadId', 'name'],
  'thread/unsubscribe': ['threadId'],
  'thread/backgroundTerminals/list': ['threadId', 'cursor', 'limit'],
  'thread/settings/update': ['threadId', 'model', 'modelProvider', 'effort', 'serviceTier', 'personality',
    'collaborationMode', 'multiAgentMode', 'summary'],
  'turn/start': ['threadId', 'input', 'clientUserMessageId', 'model', 'effort', 'summary', 'personality',
    'cwd', 'approvalPolicy', 'sandboxPolicy', 'serviceTier', 'serviceTierForTurn', 'disabledPluginIds',
    'approvalsReviewer', 'collaborationMode', 'multiAgentMode', 'turnTrigger',
    'outputSchema', 'responsesapiClientMetadata', 'responsesapiClientMetadataPatch'],
  'turn/steer': ['threadId', 'input', 'clientUserMessageId', 'expectedTurnId'],
  'turn/interrupt': ['threadId', 'turnId'],
  'thread/queue/list': ['threadId'],
  'thread/queue/add': ['threadId', 'input', 'clientUserMessageId', 'responsesapiClientMetadata'],
  'thread/queue/update': ['threadId', 'queuedSubmissionId', 'input', 'responsesapiClientMetadata'],
  'thread/queue/delete': ['threadId', 'queuedSubmissionId'],
  'thread/queue/reorder': ['threadId', 'queuedSubmissionIds'],
  'thread/queue/start': ['threadId', 'queuedSubmissionId'],
}));

const nullOnly = new Map<string, readonly string[]>([
  ['thread/resume', ['baseInstructions', 'developerInstructions', 'permissions', 'runtimeWorkspaceRoots']],
  ['turn/start', ['parentTurnId', 'rootTurnId', 'toolOutput', 'additionalContext', 'environments',
    'runtimeWorkspaceRoots', 'permissions', 'cyberAccessProgram']],
]);

function usesSafeConfig(value: unknown): boolean {
  if (value == null) return true;
  const config = object(value);
  if (value !== config || Object.keys(config).some(key => key !== 'features')) return false;
  const features = object(config.features);
  return config.features === undefined || config.features === features &&
    Object.entries(features).every(([feature, enabled]) => (feature === 'hooks' || feature === 'plugins') && enabled === false);
}

// Our configured provider is OpenAI. No Bedrock setup or credential probe is needed.
export const localReplies = new Map<string, JsonObject>([
  ['account/bedrock/checkGovCloudRequirements', { isGovCloud: false, shouldWarn: false }],
]);

export function approvedRoute(configured: JsonObject): boolean {
  return configured.model === CODEX_MODEL && configured.modelProvider === 'openai';
}

function usesAllowedCollaboration(value: unknown): boolean {
  if (value == null) return true;
  const { mode, settings: rawSettings } = object(value);
  const settings = object(rawSettings);
  return (mode === 'default' || mode === 'plan') &&
    Object.keys(object(value)).every(key => key === 'mode' || key === 'settings') &&
    Object.keys(settings).every(key => ['model', 'reasoning_effort', 'developer_instructions'].includes(key)) &&
    settings.model === CODEX_MODEL && settings.reasoning_effort !== 'ultra' && settings.developer_instructions == null;
}

export function permitted(method: string, params: JsonObject, role: string): boolean {
  const allowed = fields.get(method);
  if (!allowed || Object.entries(params).some(([key, value]) =>
    !allowed.includes(key) && !(value === null && nullOnly.get(method)?.includes(key)))) return false;
  if (params.model != null && params.model !== CODEX_MODEL) return false;
  if (params.modelProvider != null && params.modelProvider !== 'openai') return false;
  if (!usesAllowedCollaboration(params.collaborationMode) || params.effort === 'ultra' ||
      params.multiAgentMode != null && params.multiAgentMode !== 'explicitRequestOnly') return false;
  if (params.approvalPolicy != null && params.approvalPolicy !== 'never') return false;
  if (params.approvalsReviewer != null && params.approvalsReviewer !== 'user') return false;
  if (!usesSafeConfig(params.config) || params.turnTrigger != null && params.turnTrigger !== 'user') return false;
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
