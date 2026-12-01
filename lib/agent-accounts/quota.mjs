import { createHash } from 'node:crypto';

export const defaultLowWaterPercent = 3;
export const quotaBindingKey = (cli, accountRef) => cli + ':' + accountRef;
const bindingAlias = key => createHash('sha256').update(key).digest('hex');
const runtimeExhausted = '$quota-wait';

export function quotaViewOptions(bindings) {
  return { aliases: Object.fromEntries(bindings.map(({ cli, accountRef }) => {
    const key = quotaBindingKey(cli, accountRef);
    return [key, bindingAlias(key)];
  })) };
}

export function quotaState(snapshot, settings, { cli, accountRef }, previous = []) {
  const percent = settings.lowWaterByCli?.[cli] ?? settings.lowWaterPercent ?? defaultLowWaterPercent;
  const bound = snapshot.accounts.find(row => row.cli === cli && row.alias === bindingAlias(quotaBindingKey(cli, accountRef)));
  const fresh = bound?.windows.filter(window => !window.stale && Number.isFinite(window.usedPercent)) ?? [];
  const low = fresh.filter(window => window.usedPercent === 100 || window.usedPercent >= 100 - percent);
  const exhausted = bound?.status === 'quota-wait';
  const unknown = previous.filter(id => id === runtimeExhausted ? !fresh.length :
    !fresh.some(window => window.id === id));
  return {
    windows: [...new Set([...unknown, ...low.map(window => window.id), ...(exhausted ? [runtimeExhausted] : [])])],
    remaining: exhausted ? 0 : low.length ? Math.min(...low.map(window => 100 - window.usedPercent)) : undefined,
    percent,
  };
}
