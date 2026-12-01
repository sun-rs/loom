export class RefreshFailure extends Error {
  constructor(status, reason, detail) {
    super(detail ?? reason);
    this.status = status;
    this.reason = reason;
  }
}

export function rejectShape(detail) {
  throw new RefreshFailure('unsupported', 'unsupported-version-shape', detail);
}

export async function runCommand(args, ctx) {
  const reply = await ctx.invoke(ctx.runner, { operation: 'command', args });
  if (!Number.isInteger(reply?.code) || typeof reply.stdout !== 'string' ||
      (reply.stderr != null && typeof reply.stderr !== 'string')) rejectShape();
  const stderr = reply.stderr ?? '';
  if (Buffer.byteLength(reply.stdout) + Buffer.byteLength(stderr) > 1024 * 1024) {
    // Inspect billing before rejecting an oversized result. The runner should cap its own capture.
    return { code: reply.code, stdout: reply.stdout, stderr, oversized: true };
  }
  return { code: reply.code, stdout: reply.stdout, stderr };
}

export async function readCodex(ctx, verifyAgent) {
  const requests = [
    { id: 0, method: 'initialize', params: {
      clientInfo: { name: 'agent-accounts', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    } },
    { method: 'initialized', params: {} },
    { id: 1, method: 'account/read', params: { refreshToken: false } },
    { id: 2, method: 'account/rateLimits/read' },
  ];
  const reply = await ctx.invoke(ctx.runner, { operation: 'app-server', args: ['app-server', '--listen', 'stdio://'], requests });
  if (!reply?.initialize || !reply.account || !reply.limits ||
      [reply.initialize, reply.account, reply.limits].some((frame, id) => frame.id != null && frame.id !== id)) rejectShape();
  if (reply.initialize.error) throw new RefreshFailure('error', 'cli-rpc-failed');
  verifyAgent(reply.initialize.result?.userAgent, reply.initialize.result?.codexHome);
  return reply;
}
