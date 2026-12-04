const routeWord = /^[a-z][a-z0-9-]*$/;
const aliasWord = /^(?:--?)?[a-z][a-z0-9-]*$/;
const reserved = new Set(['help', 'help-all', 'help-advanced', 'json']);
const commandFields = 'path aliases summary roles discoverability effect params options conditions examples output errorRules skillTopics dispatch subcommandsOnly';

function fail(at, message) {
  throw new TypeError(`Manifest ${at}. ${message}`);
}

function fields(value, allowed, at) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) fail(at, 'Expected an object');
  const keys = allowed.split(' ');
  const unknown = Object.keys(value).find(key => !keys.includes(key));
  if (unknown !== undefined) fail(at, `Unknown field "${unknown}"`);
  const missing = Object.keys(value).find(key => value[key] === undefined || value[key] === null);
  if (missing !== undefined) fail(at, `Invalid value for "${missing}"`);
}

function string(value, at) {
  if (typeof value !== 'string' || !value.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) {
    fail(at, 'Expected nonempty single-line text');
  }
}

function oneOf(value, choices, at) {
  if (!choices.includes(value)) fail(at, `Expected one of ${choices.join(', ')}`);
}

function array(value, at) {
  if (!Array.isArray(value)) fail(at, 'Expected an array');
  return value;
}

function unique(items, at) {
  if (new Set(items).size !== items.length) fail(at, 'Duplicate value');
}

function strings(value, at) {
  const items = array(value, at);
  items.forEach(item => string(item, at));
  unique(items, at);
}

function path(value, at, pattern = routeWord) {
  if (array(value, at).some(word => typeof word !== 'string' || !pattern.test(word))) fail(at, 'Invalid path token');
}

function booleans(item, names, at) {
  for (const name of names) {
    if (name in item && typeof item[name] !== 'boolean') fail(at, `${name} must be boolean`);
  }
}

function validateValueSpec(item, at) {
  if ('values' in item) {
    strings(item.values, at);
    if (!item.values.length) fail(at, 'Allowed values must be nonempty');
  }
  if ('format' in item) oneOf(item.format, ['absolute-path', 'positive-integer', 'nonblank'], at);
}

function validateCondition(condition, names, rules, at) {
  fields(condition, 'kind options when rule', at);
  oneOf(condition.kind, ['exclusive', 'one-of', 'requires', 'forbids'], at);
  strings(condition.options, at);
  const group = ['exclusive', 'one-of'].includes(condition.kind);
  if (condition.options.length < (group ? 2 : 1)) fail(at, 'Too few condition references');
  if (!group || 'when' in condition) {
    fields(condition.when, 'option equals', at);
    const { option, equals } = condition.when;
    if (!names.has(option)) fail(at, `Unknown condition reference "--${option}"`);
    if (condition.options.includes(option)) fail(at, 'Condition references its own trigger');
    if ('equals' in condition.when && typeof equals !== names.get(option).type) fail(at, 'Invalid condition value type');
  }
  for (const name of condition.options) {
    if (!names.has(name)) fail(at, `Unknown condition reference "--${name}"`);
  }
  if ('rule' in condition && !Object.hasOwn(rules, condition.rule)) fail(at, `Unknown error rule "${condition.rule}"`);
}

function validateCommand(command, roles, at) {
  fields(command, commandFields, at);
  path(command.path, at);
  if (command.path[0] === 'help') fail(at, 'help is a built-in route');
  string(command.summary, at);
  if ('dispatch' in command) string(command.dispatch, at);
  if ('roles' in command) {
    strings(command.roles, at);
    if (!command.roles.length) fail(at, 'Role list must be nonempty');
    command.roles.forEach(role => oneOf(role, roles, at));
  }
  oneOf(command.discoverability ?? 'public', ['public', 'advanced', 'internal'], at);
  oneOf(command.effect ?? 'read', ['read', 'write', 'dangerous'], at);
  booleans(command, ['subcommandsOnly'], at);
  const params = array(command.params ?? [], at);
  const options = array(command.options ?? [], at);
  params.forEach((param, index) => {
    fields(param, 'name summary required rest values format', at);
    if (!routeWord.test(param.name ?? '')) fail(at, 'Invalid parameter name');
    string(param.summary, at);
    booleans(param, ['required', 'rest'], at);
    validateValueSpec(param, at);
    if (param.rest && index !== params.length - 1) fail(at, 'Rest parameter must come last');
    if (param.required && params.slice(0, index).some(prior => !prior.required)) {
      fail(at, 'Required parameters must precede optional parameters');
    }
  });
  unique(params.map(param => param.name), at);
  options.forEach(option => {
    fields(option, 'name type summary valueName short required multiple advanced values format', at);
    if (!routeWord.test(option.name ?? '') || reserved.has(option.name)) fail(at, 'Invalid or reserved option name');
    oneOf(option.type, ['string', 'boolean'], at);
    string(option.summary, at);
    booleans(option, ['required', 'multiple', 'advanced'], at);
    validateValueSpec(option, at);
    if ('short' in option && (!/^[a-zA-Z]$/.test(option.short) || option.short === 'h')) fail(at, 'Invalid short option');
    if ('valueName' in option) string(option.valueName, at);
    if (option.type === 'boolean' && ['values', 'format', 'valueName', 'multiple'].some(key => key in option)) {
      fail(at, 'Value spec requires a string option');
    }
  });
  unique(options.map(option => option.name), at);
  unique(options.filter(option => option.short).map(option => option.short), at);
  if (command.subcommandsOnly && params.length) fail(at, 'Subcommand groups cannot consume parameters');
  const output = command.output ?? { human: 'text' };
  fields(output, 'human json', at);
  string(output.human, at);
  if ('json' in output) string(output.json, at);

  const rules = command.errorRules ?? {};
  if (!rules || Object.getPrototypeOf(rules) !== Object.prototype) fail(at, 'Expected an errorRules object');
  for (const [key, rule] of Object.entries(rules)) {
    if (!routeWord.test(key)) fail(at, 'Invalid error rule name');
    fields(rule, 'message code exitCode', at);
    string(rule.message, at);
    if ('code' in rule) string(rule.code, at);
    if ('exitCode' in rule && (!Number.isInteger(rule.exitCode) || rule.exitCode < 1 || rule.exitCode > 255)) {
      fail(at, 'Invalid error exit code');
    }
  }
  const names = new Map(options.map(option => [option.name, option]));
  if (output.json) names.set('json', { type: 'boolean' });
  array(command.conditions ?? [], at).forEach(condition => validateCondition(condition, names, rules, at));
  array(command.examples ?? [], at).forEach(example => {
    fields(example, 'args summary advanced', at);
    array(example.args, at).forEach(arg => {
      if (typeof arg !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(arg)) fail(at, 'Invalid example argument');
    });
    if ('summary' in example) string(example.summary, at);
    booleans(example, ['advanced'], at);
  });
  strings(command.skillTopics ?? [], at);
  if ((command.skillTopics ?? []).some(topic => !routeWord.test(topic))) fail(at, 'Invalid skill topic');
}

function validateAlias(alias, at) {
  fields(alias, 'path target rewrite discoverability', at);
  path(alias.path, at, aliasWord);
  if (!alias.path.length || ['help', '--help', '-h', '--help-all', '--help-advanced', '--json'].includes(alias.path[0])) {
    fail(at, 'Invalid or reserved alias path');
  }
  if ('target' in alias) path(alias.target, at, aliasWord);
  oneOf(alias.discoverability ?? 'advanced', ['public', 'advanced', 'internal'], at);
  const rewrite = alias.rewrite ?? {};
  fields(rewrite, 'prepend rename drop', at);
  array(rewrite.prepend ?? [], at).forEach(arg => {
    if (typeof arg !== 'string' || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(arg) ||
        ['--', '--json', '--help', '-h', '--help-all', '--help-advanced'].includes(arg)) fail(at, 'Invalid rewrite argument');
  });
  const optionName = name => typeof name === 'string' && /^--[a-z][a-z0-9-]*$/.test(name) && !reserved.has(name.slice(2));
  strings(rewrite.drop ?? [], at);
  if ((rewrite.drop ?? []).some(name => !optionName(name))) fail(at, 'Invalid dropped switch');
  const rename = rewrite.rename ?? {};
  if (!rename || Object.getPrototypeOf(rename) !== Object.prototype ||
      Object.entries(rename).some(([old, next]) => !optionName(old) || !optionName(next))) fail(at, 'Invalid renamed option');
}

export function validateManifest(value) {
  fields(value, 'program roles commands', 'root');
  if (typeof value.program !== 'string' || !routeWord.test(value.program)) fail('root', 'Invalid program name');
  strings(value.roles, 'roles');
  if (value.roles.some(role => !routeWord.test(role))) fail('roles', 'Invalid role name');

  const routes = new Set();
  const aliases = new Map();
  for (const command of array(value.commands, 'commands')) {
    const at = Array.isArray(command?.path) ? command.path.join(' ') || '(root)' : 'command';
    validateCommand(command, value.roles, at);
    const key = command.path.join(' ');
    if (routes.has(key)) fail(at, 'Duplicate path');
    routes.add(key);
    for (const alias of array(command.aliases ?? [], at)) {
      validateAlias(alias, at);
      const name = alias.path.join(' ');
      if (aliases.has(name)) fail(at, `Duplicate alias "${name}"`);
      aliases.set(name, alias.target ? alias.target.join(' ') : key);
    }
  }
  if (!routes.has('')) fail('root', 'A root command with path [] is required');
  for (const key of routes) {
    const parent = key.split(' ').slice(0, -1).join(' ');
    if (key && !routes.has(parent)) fail(key, `Missing parent path "${parent}"`);
  }
  for (const [name, target] of aliases) {
    if (routes.has(name)) fail(name, 'Alias collides with a command path');
    const visited = new Set([name]);
    let next = target;
    while (aliases.has(next)) {
      if (visited.has(next)) fail(name, 'Alias cycle');
      visited.add(next);
      next = aliases.get(next);
    }
    if (!routes.has(next)) fail(name, `Unknown alias target "${next}"`);
  }
  return true;
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export function loadManifest(source) {
  const value = typeof source === 'string' ? JSON.parse(source) : source;
  validateManifest(value);
  return freeze(structuredClone(value));
}
