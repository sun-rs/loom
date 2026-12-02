import { spawn } from 'node:child_process';
import { userInfo } from 'node:os';

const slotService = /^Claude Code-credentials-[0-9a-f]{8}$/;
const operationKey = /^[0-9a-f]{64}$/;

// The password travels through stdin. The generic attribute identifies the item this import owns.
const keychainScript = `
function run([operation, service, account, owner]) {
  if (!['put', 'remove'].includes(operation) || !/^Claude Code-credentials-[0-9a-f]{8}$/.test(service)) {
    throw Error('Expected an independent Claude Keychain slot');
  }
  ObjC.import('Foundation');
  ObjC.import('Security');
  const ref = ObjC.castRefToObject;
  const item = $.NSMutableDictionary.alloc.init;
  item.setObjectForKey(ref($.kSecClassGenericPassword), ref($.kSecClass));
  item.setObjectForKey($(service), ref($.kSecAttrService));
  item.setObjectForKey($(account), ref($.kSecAttrAccount));
  item.setObjectForKey($(owner).dataUsingEncoding($.NSUTF8StringEncoding), ref($.kSecAttrGeneric));
  if (operation === 'put') {
    const password = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    if (!password.length) throw Error('Keychain input is empty');
    item.setObjectForKey(password, ref($.kSecValueData));
  }
  const status = operation === 'put' ? $.SecItemAdd(item, null) : $.SecItemDelete(item);
  if (status !== 0 && !(operation === 'remove' && status === $.errSecItemNotFound)) {
    throw Error('Slot Keychain operation failed');
  }
}`;

async function change(operation, service, owner, bytes) {
  if (process.platform !== 'darwin' || !slotService.test(service) || !operationKey.test(owner)) {
    throw new Error('Expected an independent macOS Claude Keychain slot');
  }
  if (process.env.NODE_TEST_CONTEXT !== undefined) throw new Error('Use an offline slot Keychain mock in tests');
  const args = ['-l', 'JavaScript', '-e', keychainScript, '--', operation, service, userInfo().username, owner];
  const child = spawn('/usr/bin/osascript', args, {
    stdio: ['pipe', 'ignore', 'ignore'], env: {}, signal: AbortSignal.timeout(15_000), killSignal: 'SIGKILL',
  });
  let failed = false;
  child.on('error', () => { failed = true; });
  child.stdin.on('error', () => { failed = true; });
  child.stdin.end(bytes);
  const code = await new Promise(resolve => child.once('close', resolve));
  if (failed || code !== 0) throw new Error('Slot Keychain operation failed');
}

export const claudeSlotKeychain = {
  put: (service, bytes, owner) => change('put', service, owner, bytes),
  remove: (service, owner) => change('remove', service, owner),
};
