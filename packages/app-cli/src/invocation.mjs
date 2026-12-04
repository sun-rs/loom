import { isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';

export const helpOptions = [
  { name: 'help', short: 'h', type: 'boolean', summary: 'Show command help.' },
  { name: 'help-all', type: 'boolean', summary: 'Show advanced items for the selected role.' },
];
export const jsonOption = { name: 'json', type: 'boolean', summary: 'Write one JSON document.' };
const helpAll = ['--help-all', '--help-advanced'];
const helpFlags = new Set(['--help', '-h', ...helpAll]);
const common = Object.fromEntries([...helpOptions, jsonOption, { name: 'help-advanced', type: 'boolean' }]
  .map(({ name, type, short }) => [name, { type, ...(short && { short }) }]));

export function visible(entry, { role, all = false, includeInternal = false } = {}) {
  if (role !== undefined && entry.roles && !entry.roles.includes(role)) return false;
  if (entry.discoverability === 'internal') return includeInternal;
  return entry.discoverability !== 'advanced' || all;
}

export function hasVisibleRoute(manifest, entry, view) {
  return visible(entry, view) && (!entry.subcommandsOnly || entry.dispatch ||
    directChildren(manifest, entry.path).some(child => hasVisibleRoute(manifest, child, view)));
}

export function directChildren(manifest, path) {
  return manifest.commands.filter(entry => entry.path.length === path.length + 1 &&
    path.every((word, i) => word === entry.path[i]));
}

function index(manifest) {
  const commands = new Map(manifest.commands.map(entry => [entry.path.join(' '), entry]));
  const aliases = new Map(manifest.commands.flatMap(entry =>
    (entry.aliases ?? []).map(alias => [alias.path.join(' '), { alias, target: alias.target ?? entry.path }])));
  const prefixes = new Set([...commands.keys(), ...aliases.keys()].flatMap(name => {
    const words = name.split(' ');
    return words.map((_, i) => words.slice(0, i + 1).join(' '));
  }));
  return { commands, aliases, prefixes };
}

export function aliasChain(routes, name) {
  const chain = [];
  while (routes.aliases.has(name)) {
    const { alias, target } = routes.aliases.get(name);
    chain.push(alias);
    name = target.join(' ');
  }
  return { entry: routes.commands.get(name), chain };
}

export function commandAliases(manifest, entry) {
  const routes = index(manifest);
  return [...routes.aliases].flatMap(([name, { alias }]) => aliasChain(routes, name).entry === entry ? [alias] : []);
}

function optionSpec(entry) {
  return {
    ...common,
    ...Object.fromEntries((entry?.options ?? []).map(({ name, type, short, multiple }) =>
      [name, { type, ...(short && { short }), ...(multiple && { multiple }) }])),
  };
}

function tokenise(args, options) {
  return parseArgs({ args, options, strict: false, allowPositionals: true, tokens: true }).tokens;
}

function rewrite(args, options, plan = {}) {
  const renamed = Object.entries(plan.rename ?? {});
  const dropped = new Set(plan.drop ?? []);
  const legacy = {
    ...options,
    ...Object.fromEntries(renamed.map(([from, to]) => [from.slice(2), options[to.slice(2)] ?? { type: 'boolean' }])),
    ...Object.fromEntries([...dropped].map(name => [name.slice(2), { type: 'boolean' }])),
  };
  const edits = new Map(tokenise(args, legacy).filter(token => token.kind === 'option').flatMap(token => {
    if (dropped.has(token.rawName) && args[token.index] === token.rawName) return [[token.index, null]];
    const next = plan.rename?.[token.rawName];
    return next === undefined ? [] : [[token.index, next + args[token.index].slice(token.rawName.length)]];
  }));
  return [...(plan.prepend ?? []), ...args.flatMap((arg, i) => edits.has(i) ? edits.get(i) ?? [] : arg)];
}

function distance(a, b) {
  const grid = [Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(row[j - 1] + 1, grid[i - 1][j] + 1, grid[i - 1][j - 1] + Number(a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j], grid[i - 2][j - 2] + 1);
      }
    }
    grid.push(row);
  }
  return grid.at(-1).at(-1);
}

function nearest(input, candidates, name) {
  if (input.length < 2 || input.length > 80) return undefined;
  const limit = input.length < 5 ? 1 : 2;
  const ranked = candidates.flatMap(candidate => {
    const word = name(candidate);
    if (Math.abs(word.length - input.length) > limit) return [];
    const score = distance(input, word);
    return score <= limit ? [{ candidate, score }] : [];
  }).sort((a, b) => a.score - b.score);
  return ranked[0]?.score !== ranked[1]?.score ? ranked[0]?.candidate : undefined;
}

function renderCondition(condition) {
  const options = condition.options.map(option => '--' + option);
  const { option, equals } = condition.when ?? {};
  const trigger = option ? '--' + option + (equals === undefined ? '' : '=' + equals) : '';
  const scope = trigger ? ' when using ' + trigger : '';
  if (condition.kind === 'exclusive') return 'Choose at most one of ' + options.join(', ') + scope + '.';
  if (condition.kind === 'one-of') return 'Choose exactly one of ' + options.join(', ') + scope + '.';
  return condition.kind === 'requires' ? trigger + ' requires ' + options.join(' and ') + '.' :
    trigger + ' cannot be combined with ' + options.join(' or ') + '.';
}

export function conditionText(entry, condition) {
  return entry.errorRules?.[condition.rule]?.message ?? renderCondition(condition);
}

function valueProblem(spec, value) {
  if (spec.values && !spec.values.includes(value)) return 'choose one of ' + spec.values.join(', ');
  if (spec.format === 'absolute-path' && !isAbsolute(value)) return 'use an absolute path';
  if (spec.format === 'positive-integer' && !/^[1-9]\d*$/.test(value)) return 'use a positive integer';
  if (spec.format === 'nonblank' && !value.trim()) return 'supply nonblank text';
}

function violates(condition, values) {
  const { kind, options, when } = condition;
  if (when) {
    if (!Object.hasOwn(values, when.option)) return false;
    const value = values[when.option];
    if (Object.hasOwn(when, 'equals') &&
      !(Array.isArray(value) ? value.includes(when.equals) : value === when.equals)) return false;
  }
  const used = options.filter(name => Object.hasOwn(values, name)).length;
  if (kind === 'exclusive') return used > 1;
  if (kind === 'one-of') return used !== 1;
  if (kind === 'requires') return used !== options.length;
  return used !== 0;
}

function optionCandidates(entry, tokens, spec, view) {
  const candidates = [
    ...(entry.options ?? []).filter(item => !item.advanced || view.all),
    ...(entry.output?.json ? [jsonOption] : []), ...helpOptions,
  ];
  const values = Object.fromEntries(tokens.filter(token => token.kind === 'option' && Object.hasOwn(spec, token.name))
    .map(token => [token.name, token.value ?? true]));
  const constraints = (entry.conditions ?? []).filter(condition => condition.kind !== 'requires' && !violates(condition, values));
  return candidates.filter(({ name, type }) => Object.hasOwn(values, name) ||
    constraints.every(condition => !violates(condition, { ...values, [name]: type === 'boolean' ? true : '' })));
}

function checkArguments(entry, values, positionals, fail) {
  const params = Object.create(null);
  let count = 0;
  for (const spec of entry.params ?? []) {
    const items = spec.rest ? positionals.slice(count) : positionals.slice(count, count + 1);
    if (spec.required && !items.length) return fail('missing-parameter', 'Missing <' + spec.name + '>.');
    if (items.length) params[spec.name] = spec.rest ? items : items[0];
    for (const item of items) {
      const problem = valueProblem(spec, item);
      if (problem) return fail('invalid-value', '<' + spec.name + '>: ' + problem + '.');
    }
    count += items.length;
  }
  if (count < positionals.length) return fail('extra-parameter', 'Unexpected positional argument: ' + positionals[count] + '.');

  for (const spec of entry.options ?? []) {
    const value = values[spec.name];
    if (spec.required && value === undefined) return fail('missing-option', 'Missing --' + spec.name + '.');
    for (const item of value === undefined ? [] : spec.multiple ? value : [value]) {
      const problem = valueProblem(spec, item);
      if (problem) return fail('invalid-value', '--' + spec.name + ': ' + problem + '.');
    }
  }

  for (const condition of entry.conditions ?? []) {
    if (violates(condition, values)) return fail(condition.rule ?? 'condition', conditionText(entry, condition));
  }
  return { params };
}

export function parseInvocation(manifest, argv, view = {}) {
  if (!Array.isArray(argv) || argv.some(arg => typeof arg !== 'string')) throw new TypeError('Expected argv as an array of strings');
  const routes = index(manifest);
  const root = routes.commands.get('');
  const leadingHelp = argv[0] === 'help' || helpFlags.has(argv[0]);
  const prefixAll = helpAll.includes(argv[0]);
  const args = leadingHelp ? argv.slice(1) : argv;
  // In help-verb syntax the global switches may precede the topic.
  const helpPrefix = leadingHelp ? args.findIndex(arg => !['--all', ...helpFlags].includes(arg)) : 0;
  const offset = helpPrefix < 0 ? args.length : helpPrefix;
  const prefix = args.slice(0, offset);
  let matched = { entry: root, chain: [] };
  let length = 0;
  let name = '';
  for (let i = offset; i < args.length && args[i] !== '--'; i++) {
    if (/\s/.test(args[i])) break;
    name = name ? name + ' ' + args[i] : args[i];
    if (routes.commands.has(name) || routes.aliases.has(name)) {
      matched = aliasChain(routes, name);
      length = i + 1 - offset;
    }
    if (!routes.prefixes.has(name)) break;
  }
  const { entry, chain } = matched;
  const rest = args.slice(offset + length);
  const spec = optionSpec(entry);
  let normalized = rest;
  let forHelp = rest;
  for (const alias of chain) {
    normalized = rewrite(normalized, spec, alias.rewrite);
    forHelp = rewrite(forHelp, spec, { ...alias.rewrite, prepend: [] });
  }
  const tokens = tokenise(normalized, spec);
  const has = name => tokens.some(token => token.kind === 'option' && token.name === name &&
    token.value === undefined && normalized[token.index] === token.rawName);
  const mode = has('json') ? 'json' : 'human';
  const isHelp = leadingHelp || has('help') || has('help-all') || has('help-advanced') || argv.length === 0;
  const scope = { ...view, all: view.all === true || prefixAll || prefix.includes('--all') ||
    prefix.some(flag => helpAll.includes(flag)) || has('help-all') || has('help-advanced') || isHelp && has('all') };
  const base = { entry, mode, view: scope, args: normalized, aliases: chain.map(alias => alias.path) };

  const fail = (ruleName, message, extra = {}) => {
    const rule = entry.errorRules?.[ruleName];
    return {
      ...base, ...extra, kind: 'error',
      error: { code: rule?.code ?? 'invalid-arguments', message: rule?.message ?? message, rule: ruleName },
      exitCode: rule?.exitCode ?? 2,
    };
  };

  const first = tokens[0];
  const unknownAction = first?.index === 0 && (first.kind === 'positional' ||
    entry === root && first.kind === 'option' && !Object.hasOwn(common, first.name));
  if (unknownAction && (entry === root || entry.subcommandsOnly || isHelp)) {
    const word = first.value ?? first.rawName;
    const peers = directChildren(manifest, entry.path).filter(child => hasVisibleRoute(manifest, child, scope) &&
      child.effect !== 'dangerous' && child.discoverability !== 'internal');
    const suggestion = nearest(word, peers, child => child.path.at(-1));
    return fail('unknown-command', 'Unknown command: ' + [...entry.path, word].join(' ') + '.', { suggestion });
  }
  if (isHelp && mode === 'json') return fail('unsupported-output', 'Help is available as text.');
  if (isHelp) {
    if (!visible(entry, scope) || chain.some(alias => alias.discoverability === 'internal' && !scope.includeInternal)) {
      return fail('hidden-help', 'Help for this command is outside the selected view.');
    }
    const helpNames = new Set(['help', 'help-all', 'help-advanced', 'all']);
    if (tokenise(forHelp, spec).some(token => token.kind !== 'option' ||
      (helpNames.has(token.name) ? token.value !== undefined : leadingHelp || !Object.hasOwn(spec, token.name)))) {
      return fail('invalid-help', 'Use a command topic and help switches.');
    }
    return { ...base, kind: 'help' };
  }

  const unknownOption = tokens.find(token => token.kind === 'option' && !Object.hasOwn(spec, token.name));
  if (unknownOption) {
    const option = visible(entry, scope) &&
      nearest(unknownOption.name, optionCandidates(entry, tokens, spec, scope), item => item.name);
    return fail('unknown-option', 'Unknown option ' + unknownOption.rawName + '.', {
      optionSuggestion: option ? '--' + option.name : undefined,
    });
  }

  let parsed;
  try {
    parsed = parseArgs({ args: normalized, options: spec, allowPositionals: true });
  } catch (error) {
    if (!error.code?.startsWith('ERR_PARSE_ARGS_')) throw error;
    return fail('invalid-option', error.message.split(' To specify')[0]);
  }
  if (entry.subcommandsOnly && !entry.dispatch) return fail('missing-command', 'Choose a subcommand.');
  if (mode === 'json' && !entry.output?.json) return fail('unsupported-output', 'This command has no JSON success output.');
  const { values, positionals } = parsed;
  const argumentsCheck = checkArguments(entry, values, positionals, fail);
  if (argumentsCheck.kind === 'error') return argumentsCheck;
  return { ...base, kind: 'command', values, positionals, ...argumentsCheck };
}
