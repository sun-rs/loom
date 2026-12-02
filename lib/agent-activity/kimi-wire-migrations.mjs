// Adapted from MoonshotAI/kimi-code 2.8.1. See THIRD-PARTY-NOTICES.md.

function migrateToolCall(toolCall) {
  const { function: fn, ...rest } = toolCall;
  return { ...rest, name: fn.name, arguments: fn.arguments };
}

export const migrateV1_0ToV1_1 = {
  sourceVersion: '1.0',
  targetVersion: '1.1',
  migrateRecord(record) {
    if (record.type !== 'context.append_message' || !Array.isArray(record.message?.toolCalls)) return record;
    return {
      ...record,
      message: {
        ...record.message,
        toolCalls: record.message.toolCalls.map(call => call?.function && typeof call.function === 'object' ? migrateToolCall(call) : call),
      },
    };
  },
};

const legacyPatterns = {
  'run command': 'Bash',
  'stop background task': 'TaskStop',
  'edit file': 'Write',
  'edit file outside of working directory': 'Write',
  'write file': 'Write',
};

const unrestorableActions = new Set(['run command in plan mode', 'run background command']);

export const migrateV1_1ToV1_2 = {
  sourceVersion: '1.1',
  targetVersion: '1.2',
  migrateRecord(record) {
    if (record.type !== 'permission.record_approval_result' || record.result?.decision !== 'approved' ||
        record.result.scope !== 'session' || record.sessionApprovalRule !== undefined ||
        unrestorableActions.has(record.action)) return record;
    const pattern = typeof record.action === 'string' && Object.hasOwn(legacyPatterns, record.action) ?
      legacyPatterns[record.action] : record.toolName;
    return pattern === undefined ? record : { ...record, sessionApprovalRule: pattern };
  },
};

export const migrateV1_2ToV1_3 = {
  sourceVersion: '1.2',
  targetVersion: '1.3',
  migrateRecord(record) {
    return record;
  },
};

export const migrateV1_3ToV1_4 = {
  sourceVersion: '1.3',
  targetVersion: '1.4',
  migrateRecord(record) {
    switch (record.type) {
      case 'goal.create':
        return migrateGoalCreate(record);
      case 'goal.update':
        return migrateGoalUpdate(record);
      case 'goal.account_usage':
        return { type: 'goal.update', tokensUsed: record.tokensUsed, wallClockMs: record.wallClockMs, time: record.time };
      case 'goal.continuation':
        return { type: 'goal.update', turnsUsed: record.turnsUsed, time: record.time };
      case 'goal.clear':
        return { type: 'goal.clear', time: record.time };
      default:
        return record;
    }
  },
};

function migrateGoalCreate(record) {
  return {
    type: 'goal.create',
    goalId: record.goalId,
    objective: record.objective,
    completionCriterion: record.completionCriterion,
    time: record.time,
  };
}

function migrateGoalUpdate(record) {
  return {
    type: 'goal.update',
    status: record.status,
    reason: record.reason,
    turnsUsed: record.turnsUsed,
    tokensUsed: record.tokensUsed,
    wallClockMs: record.wallClockMs,
    actor: record.actor,
    time: record.time,
  };
}

export const migrateV1_4ToV1_5 = {
  sourceVersion: '1.4',
  targetVersion: '1.5',
  migrateRecord(record) {
    if (!advancesActiveInterval(record) || record.wallClockResumedAt !== undefined || typeof record.time !== 'number') {
      return record;
    }
    return { ...record, wallClockResumedAt: record.time };
  },
};

function advancesActiveInterval(record) {
  return record.type === 'goal.create' || (record.type === 'goal.update' &&
    (record.status === 'active' || (record.status === undefined && typeof record.wallClockMs === 'number')));
}
