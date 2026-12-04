import { CODEX_MODEL, type JsonObject } from './protocol.ts';

export const openThreadMethods = new Set(['thread/start', 'thread/resume']);
export const modelThreadMethods = new Set([
  'thread/settings/update', 'turn/start', 'turn/steer', 'thread/queue/start', 'thread/queue/add',
  'thread/queue/update', 'thread/queue/delete', 'thread/queue/reorder',
]);

export const fields = new Map<string, readonly string[]>(Object.entries({
  initialize: ['clientInfo', 'capabilities'],
  initialized: [],
  'account/read': ['refreshToken'],
  'account/bedrock/checkGovCloudRequirements': [],
  'account/rateLimits/read': [],
  'model/list': ['cursor', 'limit', 'includeHidden', 'modelProvider'],
  'modelProvider/list': [], // 0.174.0 TUI reads effective provider summaries with {}.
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
    'outputSchema', 'responsesapiClientMetadata', 'responsesapiClientMetadataPatch', 'cyberAccessProgram'],
  'turn/steer': ['threadId', 'input', 'clientUserMessageId', 'expectedTurnId'],
  'turn/interrupt': ['threadId', 'turnId'],
  'thread/queue/list': ['threadId'],
  'thread/queue/add': ['threadId', 'input', 'clientUserMessageId', 'responsesapiClientMetadata'],
  'thread/queue/update': ['threadId', 'queuedSubmissionId', 'input', 'responsesapiClientMetadata'],
  'thread/queue/delete': ['threadId', 'queuedSubmissionId'],
  'thread/queue/reorder': ['threadId', 'queuedSubmissionIds'],
  'thread/queue/start': ['threadId', 'queuedSubmissionId'],
}));

export const nullOnly = new Map<string, readonly string[]>([
  ['thread/resume', ['baseInstructions', 'developerInstructions', 'permissions', 'runtimeWorkspaceRoots']],
  ['turn/start', ['parentTurnId', 'rootTurnId', 'toolOutput', 'additionalContext', 'environments',
    'runtimeWorkspaceRoots', 'permissions']],
]);

export const pinnedRoute = { model: CODEX_MODEL, modelProvider: 'openai' };

export const pins = new Map<string, JsonObject>([
  ['thread/start', pinnedRoute],
  ['thread/resume', pinnedRoute],
  ['thread/settings/update', pinnedRoute],
  ['turn/start', { model: CODEX_MODEL }],
]);

export const optionalValues: JsonObject = {
  ...pinnedRoute,
  multiAgentMode: 'explicitRequestOnly',
  approvalPolicy: 'never',
  approvalsReviewer: 'user',
  turnTrigger: 'user',
  cyberAccessProgram: 'standard',
  path: '',
};

export const collaborationModes = ['default', 'plan'];
export const collaborationFields = ['mode', 'settings'];
export const collaborationSettings = ['model', 'reasoning_effort', 'developer_instructions'];
export const configurableFeatures = ['hooks', 'plugins'];

// The configured provider is OpenAI. No Bedrock setup or credential probe is needed.
export const localReplies = new Map<string, JsonObject>([
  ['account/bedrock/checkGovCloudRequirements', { isGovCloud: false, shouldWarn: false }],
]);

export const disabledFeatures = ['multi_agent', 'multi_agent_v2', 'step_model_switching', 'memory_tool'];
export const nativeModelFlags = [
  '-c', 'model="' + CODEX_MODEL + '"', '-c', 'model_provider="openai"',
  '-c', 'review_model="' + CODEX_MODEL + '"', '-c', 'experimental_realtime_ws_model="' + CODEX_MODEL + '"',
  '-c', 'approval_policy="never"',
];
export const REROUTE_MESSAGE = 'Codex reported a reroute outside the allowed model';
