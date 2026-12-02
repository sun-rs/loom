import { createDecipheriv, createHmac } from 'node:crypto';
import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { constants, createGunzip, createZstdDecompress } from 'node:zlib';

const magic = Buffer.from('BAGAID01');
const zstdMagic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const gzipMagic = Buffer.from([0x1f, 0x8b]);
const blockSize = 64 * 1024;
const tarBlock = 512;
const maxJson = 8 * 1024 * 1024;
const invalid = () => { throw new Error('Invalid CCBaga archive'); };
const isZero = bytes => bytes.every(byte => byte === 0);
const cString = bytes => bytes.toString('utf8').split('\0', 1)[0];

function openFrame(key, nonce, aad, sealed) {
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(-16));
  const clear = decipher.update(sealed.subarray(0, -16));
  try {
    decipher.final();
    return clear;
  } catch (error) {
    clear.fill(0);
    throw error;
  }
}

async function* openFrames(file, size, master, state) {
  let offset = 0;
  async function read(length) {
    if (length > size - offset) invalid();
    const bytes = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await file.read(bytes, filled, length - filled, offset);
      if (!bytesRead) invalid();
      offset += bytesRead;
      filled += bytesRead;
    }
    return bytes;
  }
  const header = await read(68);
  if (!header.subarray(0, 8).equals(magic)) invalid();
  const key = openFrame(master, header.subarray(8, 20), magic, header.subarray(20));
  try {
    const nonce = Buffer.alloc(12);
    for (let counter = 0n; ; counter++) {
      const length = await read(4);
      const count = length.readUInt32BE();
      if (count < 16 || count > blockSize + 16) invalid();
      nonce.writeBigUInt64BE(counter, 4);
      const bytes = openFrame(key, nonce, length, await read(count));
      if (bytes.length) {
        yield bytes;
        continue;
      }
      if (offset !== size) invalid();
      state.ended = true;
      return;
    }
  } finally {
    key.fill(0);
  }
}

class TarInput {
  constructor(stream) {
    this.chunks = stream[Symbol.asyncIterator]();
    this.chunk = Buffer.alloc(0);
  }

  async read(length, keep = true) {
    const bytes = keep ? Buffer.alloc(length) : null;
    for (let offset = 0; offset < length;) {
      if (!this.chunk.length) {
        const next = await this.chunks.next();
        if (next.done) invalid();
        this.chunk = next.value;
      }
      const count = Math.min(length - offset, this.chunk.length);
      if (keep) this.chunk.copy(bytes, offset, 0, count);
      this.chunk = this.chunk.subarray(count);
      offset += count;
    }
    return bytes;
  }

  async end() {
    if (!isZero(this.chunk)) invalid();
    for (let next = await this.chunks.next(); !next.done; next = await this.chunks.next()) {
      if (!isZero(next.value)) invalid();
    }
  }
}

function tarNumber(bytes) {
  if (bytes[0] === 0x80) {
    // GNU uses positive base-256 for large file sizes.
    const size = Number(BigInt('0x' + bytes.subarray(1).toString('hex')));
    if (!Number.isSafeInteger(size)) invalid();
    return size;
  }
  const text = cString(bytes).trim();
  if (!/^[0-7]+$/.test(text)) invalid();
  return Number.parseInt(text, 8);
}

async function readTar(stream, wanted, state) {
  const input = new TarInput(stream);
  const roots = new Map();
  let longName;
  for (;;) {
    const header = await input.read(tarBlock);
    if (isZero(header)) {
      if (longName !== undefined || !isZero(await input.read(tarBlock))) invalid();
      await input.end();
      if (!state.found) invalid();
      return { found: state.found, roots };
    }
    const checksum = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
    if (tarNumber(header.subarray(148, 156)) !== checksum) invalid();
    const size = tarNumber(header.subarray(124, 136));
    const type = header[156];
    const padding = (tarBlock - size % tarBlock) % tarBlock;
    if (type === 76) {
      if (longName !== undefined || size < 2 || size > 16 * 1024) invalid();
      const bytes = await input.read(size);
      longName = cString(bytes);
      await input.read(padding, false);
      continue;
    }
    const directory = type === 53;
    if (directory ? size !== 0 : type !== 0 && type !== 48) invalid();
    const name = longName ?? cString(header.subarray(0, 100));
    longName = undefined;
    const path = directory ? name.replace(/\/$/, '') : name;
    if (path === 'manifest.json') {
      if (directory) invalid();
    } else {
      const [data, index, ...suffix] = path.split('/');
      if (data !== 'data' || !/^(?:0|[1-9]\d*)$/.test(index) || !Number.isSafeInteger(Number(index)) ||
        suffix.some(part => !part || part === '.' || part === '..')) invalid();
      if (suffix.length) {
        if (roots.get(Number(index)) !== true) invalid();
      } else {
        if (roots.has(Number(index))) invalid();
        roots.set(Number(index), directory);
      }
    }
    if (path === wanted) {
      if (state.found || directory || size > maxJson) invalid();
      state.found = await input.read(size);
    } else {
      await input.read(size, false);
    }
    await input.read(padding, false);
  }
}

async function readMember(file, size, master, wanted) {
  const state = { ended: false };
  const frames = openFrames(file, size, master, state);
  let decoder;
  let stream;
  try {
    let head = Buffer.alloc(0);
    while (head.length < 4) {
      const next = await frames.next();
      if (next.done) invalid();
      head = Buffer.concat([head, next.value]);
    }
    if (head.subarray(0, 4).equals(zstdMagic)) {
      decoder = createZstdDecompress({ params: { [constants.ZSTD_d_windowLogMax]: 27 } });
    } else if (head.subarray(0, 2).equals(gzipMagic)) {
      decoder = createGunzip();
    } else {
      invalid();
    }
    stream = Readable.from((async function* () { yield head; yield* frames; })()).compose(decoder);
    const result = await readTar(stream, wanted, state);
    if (!state.ended) invalid();
    return result;
  } catch (error) {
    state.found?.fill(0);
    throw error;
  } finally {
    stream?.destroy();
    await frames.return();
  }
}

function archivedAccount(bytes, master, accountKey) {
  try {
    const account = JSON.parse(bytes).oauthAccount;
    const field = name => {
      if (typeof account?.[name] !== 'string') return undefined;
      const value = account[name].replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
      if (value && Buffer.byteLength(value) <= 254 && !/\p{Cc}/u.test(value)) return value;
    };
    const accountUuid = field('accountUuid');
    const organizationUuid = field('organizationUuid');
    const email = field('emailAddress')?.toLowerCase();
    const organization = organizationUuid ?? field('organizationName') ?? '';
    if (!accountUuid && !email?.includes('@')) invalid();
    const tuple = accountUuid ? ['uuid', accountUuid, organization] : ['email', email, organization];
    if (createHmac('sha256', master).update(JSON.stringify(tuple)).digest('hex') !== accountKey) invalid();
    const oauthAccount = Object.fromEntries([
      'accountUuid', 'organizationUuid', 'organizationName', 'emailAddress', 'displayName', 'organizationRole',
      'workspaceRole', 'billingType', 'subscriptionType', 'accountCreatedAt', 'subscriptionCreatedAt',
    ].flatMap(name => { const value = field(name); return value === undefined ? [] : [[name, value]]; }));
    if (typeof account.hasExtraUsageEnabled === 'boolean') oauthAccount.hasExtraUsageEnabled = account.hasExtraUsageEnabled;
    return { accountUuid, organizationUuid, email, oauthAccount };
  } finally {
    bytes.fill(0);
  }
}

function oauthPayload(bytes) {
  try {
    const value = JSON.parse(bytes)?.claudeAiOauth;
    if (value == null) return;
    if (typeof value !== 'object' || Array.isArray(value) || typeof value.accessToken !== 'string' || !value.accessToken.trim()) invalid();
    return Buffer.from(JSON.stringify({ claudeAiOauth: value }));
  } finally {
    bytes.fill(0);
  }
}

export async function readCcbagaArchive(file, size, master, identityId, accountKey) {
  const { found, roots } = await readMember(file, size, master, 'manifest.json');
  let manifest;
  try {
    const { version, id, platform, home, sources, fingerprints, account_key, credentials } = JSON.parse(found);
    manifest = { version, id, platform, home, sources, fingerprints, accountKey: account_key, credentials };
  } finally {
    found.fill(0);
  }
  if (manifest?.version !== 1 || manifest.id !== identityId || manifest.platform !== 'macos' ||
    typeof manifest.home !== 'string' || !posix.isAbsolute(manifest.home) ||
    !Array.isArray(manifest.sources) || !Array.isArray(manifest.fingerprints) ||
    manifest.sources.length !== manifest.fingerprints.length || roots.size !== manifest.sources.length ||
    (manifest.accountKey != null && manifest.accountKey !== accountKey)) invalid();
  const homeConfig = posix.join(manifest.home, '.claude.json');
  const homeCredentials = posix.join(manifest.home, '.claude', '.credentials.json');
  const files = new Map();
  for (const [i, source] of manifest.sources.entries()) {
    if (!roots.has(i) || typeof source?.path !== 'string') invalid();
    if (source.path !== homeConfig && source.path !== homeCredentials) continue;
    if (files.has(source.path) || roots.get(i) !== false) invalid();
    files.set(source.path, 'data/' + i);
  }
  const config = files.get(homeConfig);
  if (!config) invalid();
  const { found: bytes } = await readMember(file, size, master, config);
  const account = archivedAccount(bytes, master, accountKey);
  if (manifest.credentials != null && !Array.isArray(manifest.credentials)) invalid();
  const keychain = (manifest.credentials ?? []).filter(row => row?.service === 'Claude Code-credentials');
  if (keychain.length > 1) invalid();
  let credentials;
  if (keychain.length) {
    const { data } = keychain[0];
    if (typeof data !== 'string' || data.length % 4 || !/^[a-z\d+/]+={0,2}$/i.test(data)) invalid();
    credentials = oauthPayload(Buffer.from(data, 'base64'));
  }
  const credentialPath = files.get(homeCredentials);
  if (!credentials && credentialPath) {
    const { found } = await readMember(file, size, master, credentialPath);
    credentials = oauthPayload(found);
  }
  return { ...account, credentials };
}
