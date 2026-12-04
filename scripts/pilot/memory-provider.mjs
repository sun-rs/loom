import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const model = 'deepseek-flash';
const service = 'loom-memory-extractor-deepseek';

export function deepSeekMemory(log) {
  let sent = 0;
  const usage = { input: 0, output: 0, cachedInput: 0, measured: 0 };
  async function extract({ input, messages, maxTokens }) {
    let key;
    try {
      const { stdout } = await exec('/usr/bin/security', ['find-generic-password', '-s', service, '-a', 'loom', '-w'],
        { timeout: 5000, maxBuffer: 8192 });
      key = stdout.trim();
    } catch {
      log('memory.provider', { outcome: 'keychain-unavailable' });
      return { failure: 'keychain-unavailable', skipped: true, transient: true };
    }
    if (!key || /[\r\n]/u.test(key)) return { failure: 'invalid-keychain-entry', skipped: true, transient: true };
    const redact = text => text.replaceAll(key, '[redacted]');
    const body = JSON.stringify({ model, max_tokens: maxTokens, response_format: { type: 'json_object' },
      messages: messages.map(message => ({ ...message, content: redact(message.content.replace(JSON.stringify(input),
        JSON.stringify(input, (_, value) => typeof value === 'string' ? redact(value) : value))) })) });
    sent++;
    try {
      const response = await fetch('https://api.deepseek.com/chat/completions', { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(25_000), headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body });
      if (!response.ok) {
        await response.body?.cancel();
        log('memory.provider', { outcome: 'http', status: response.status });
        return { failure: 'provider-http', status: response.status };
      }
      const payload = await response.json();
      const { prompt_tokens: inputTokens, completion_tokens: output, prompt_cache_hit_tokens: hit } = payload.usage ?? {};
      const measured = [inputTokens, output].every(n => Number.isSafeInteger(n) && n >= 0);
      if (measured) {
        usage.input += inputTokens;
        usage.output += output;
        usage.cachedInput += hit ?? 0;
        usage.measured++;
      }
      const accounting = measured ? { inputTokens, tokens: inputTokens + output } : {};
      let proposals;
      try { proposals = JSON.parse(redact(payload.choices?.[0]?.message?.content ?? '')).proposals; } catch {}
      log('memory.provider', { outcome: Array.isArray(proposals) ? 'ok' : 'invalid-output', inputTokens, output, model });
      return Array.isArray(proposals) ? { ...accounting, proposals } : { ...accounting, failure: 'invalid-output' };
    } catch {
      log('memory.provider', { outcome: 'transport' });
      return { failure: 'provider-transport' };
    }
  }
  return { model, extract, accounting: () => ({ sent, usage }) };
}
