import { object } from './protocol.ts';

export function admitsNoMcp(response: unknown, args: readonly string[]) {
  const { data, nextCursor } = object(response);
  if (!Array.isArray(data) || nextCursor) return false;
  const disabled = new Set(args.flatMap((arg, index) => args[index - 1] === '-c'
    ? /^mcp_servers\.([\w-]+)\.enabled=false$/.exec(arg)?.[1] ?? [] : []));
  return data.every(row => {
    const { name, tools, resources, resourceTemplates, serverCapabilities } = object(row);
    return typeof name === 'string' && disabled.has(name) && tools === object(tools) && !Object.keys(object(tools)).length &&
      serverCapabilities == null && [resources, resourceTemplates].every(items => items == null || Array.isArray(items) && !items.length);
  });
}
