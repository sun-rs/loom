import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { getDaemonSocketPath, getDaemonTokenPath } from '@loom/pty-holder-protocol/endpoint/daemon-endpoint-paths'

export async function startExternalHolder(runtimeDir: string, protocolVersion?: number) {
  const entry = process.env.PTY_HOLDER_ENTRY ?? fileURLToPath(new URL('../../pty-holder/dist/service.js', import.meta.url))
  const args = protocolVersion === undefined
    ? [entry, '--socket', getDaemonSocketPath(runtimeDir), '--token', getDaemonTokenPath(runtimeDir)]
    : ['--input-type=module', '-e', `
        import { serve } from ${JSON.stringify(entry)};
        const holder = await serve(process.argv[1], { protocolVersion: Number(process.argv[2]) });
        process.once('SIGTERM', () => void holder.shutdown().then(() => process.exit(0)));
      `, runtimeDir, String(protocolVersion)]
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exited = once(child, 'exit')
  const stop = async () => {
    child.kill('SIGTERM')
    await exited.catch(() => {})
  }
  try {
    const message = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(5000) }).then(([reply]) => reply),
      exited.then(([code]) => { throw new Error(`External holder exited before ready (${code})`) })
    ])
    assert.equal(message.type, 'ready')
    return { stop }
  } catch (error) {
    await stop()
    throw error
  }
}
