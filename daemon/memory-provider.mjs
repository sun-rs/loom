import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { classifySensitive } from '../lib/agent-memory/lib/classifier.mjs';
import { redactExtractor } from '../lib/agent-memory/organizer/memory-extractor-input.mjs';
import { candidateFields, candidateLimit } from '../lib/agent-memory/organizer/memory-proposals.mjs';
import { runOpenCodeStage } from './memory-provider-stage.mjs';

const exec = promisify(execFile);
const service = 'loom-memory-extractor-deepseek';

async function readKeychain(service, account) {
  const { stdout } = await exec('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account, '-w'],
    { timeout: 5_000, maxBuffer: 8192 });
  return stdout.trim();
}

export function memoryProviderEndpoint(config) {
  if (!config || !['openai', 'anthropic'].includes(config.format) ||
      config.keyRef !== service || typeof config.model !== 'string' || !config.model.trim()) return;
  try {
    const url = new URL(config.baseURL);
    if (url.username || url.password || url.search || url.hash ||
        !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return;
    url.pathname = url.pathname.replace(/\/+$/u, '') + (config.format === 'anthropic' ? '/messages' : '/chat/completions');
    return url.href;
  } catch { return undefined; }
}

async function requestProvider(fetch, url, format, key, { model, messages, maxTokens }) {
  const anthropic = format === 'anthropic';
  const headers = anthropic ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { authorization: 'Bearer ' + key };
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens }) });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { failure: 'provider-http', status: response.status };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 512 * 1024) return { failure: 'provider-output' };
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const usage = data.usage;
  const counts = anthropic ? [usage?.input_tokens, usage?.output_tokens] : [usage?.prompt_tokens, usage?.completion_tokens];
  const accounting = [...counts, counts[0] + counts[1]].every(value => Number.isSafeInteger(value) && value >= 0) ?
    { inputTokens: counts[0], tokens: counts[0] + counts[1] } : {};
  const content = anthropic ? data.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') :
    data.choices?.[0]?.message?.content;
  try {
    const proposals = JSON.parse(content)?.proposals;
    if (Array.isArray(proposals)) return { ...accounting, proposals };
  } catch { /* Invalid model output leaves the stage eligible for retry. */ }
  return { ...accounting, failure: 'provider-output' };
}

export function memoryProvider({ policy, options = {} }) {
  let credential;
  async function credentialForTick() {
    try {
      const key = await (options.readKeychain ?? readKeychain)(service, 'loom');
      if (typeof key === 'string' && key && !/[\r\n]/u.test(key)) return key;
    } catch { /* The organizer leaves a stage window eligible for the next boundary. */ }
  }

  async function run(request, stage = false) {
    const config = policy().memory?.extractor;
    const url = memoryProviderEndpoint(config);
    if (!url || config.model !== request.model) return { failure: 'provider-request' };
    if (stage && options.runStage) return options.runStage(request.input);
    const key = await (credential ??= credentialForTick());
    if (!key) return { failure: 'credential-unavailable', skipped: true, transient: true };

    const redact = value => redactExtractor(value, text => {
      const safe = classifySensitive(text);
      let end = 0;
      for (let start; (start = text.indexOf(key, end)) !== -1;) {
        end = start + key.length;
        safe.spans.push({ start, end });
      }
      return safe;
    });
    const input = redact(request.input);
    // Redact before encoding, including exact credentials that contain JSON escapes.
    const suffix = JSON.stringify(request.input);
    const messages = request.messages.map(message => ({
      ...message, content: redact(message.content.slice(0, -suffix.length)) + JSON.stringify(input),
    }));
    async function requestSafe() {
      const result = await requestProvider(options.fetch ?? globalThis.fetch, url, config.format,
        key, { ...request, messages });
      if (!Array.isArray(result.proposals)) return result;
      return { ...result, truncated: Math.max(0, result.proposals.length - candidateLimit),
        proposals: redact(result.proposals.slice(0, candidateLimit).map(candidateFields)) };
    }
    return stage ? runOpenCodeStage(input, requestSafe) : requestSafe();
  }

  return { turn: request => run(request), stage: request => run(request, true),
    clearCredential() { credential = undefined; } };
}
