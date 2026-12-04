import { commandAliases, conditionText, directChildren, hasVisibleRoute, helpOptions, jsonOption, visible } from './invocation.mjs';
import { document, heading, indent, layout } from './render.mjs';
import { displayWidth, wrapText } from './width.mjs';

function pathOf(manifest, entry) {
  return [manifest.program, ...entry.path].join(' ');
}

function shellWord(arg) {
  if (/^[a-zA-Z0-9_./:=,@%+-]+$/.test(arg)) return arg;
  return "'" + arg.replaceAll("'", "'\"'\"'") + "'";
}

function shownExamples(entry, view) {
  return (entry.examples ?? []).filter(example => !example.advanced || view.all);
}

function exampleCommand(manifest, entry, example) {
  return [pathOf(manifest, entry), ...example.args.map(shellWord)].join(' ');
}

function usage(manifest, entry, view) {
  const args = (entry.params ?? []).map(({ name, required, rest }) => {
    const label = '<' + name + '>' + (rest ? '…' : '');
    return required ? label : '[' + label + ']';
  });
  const options = (entry.options ?? []).filter(option => !option.advanced || view.all);
  return [pathOf(manifest, entry), ...(entry.subcommandsOnly ? [entry.dispatch ? '[<command>]' : '<command>'] : []), ...args,
    ...options.filter(option => option.required).map(optionLabel),
    ...(options.some(option => !option.required) || entry.output?.json ? ['[options]'] : [])].join(' ');
}

function optionLabel({ name, type, valueName, multiple, short }) {
  return (short ? '-' + short + ', ' : '') + '--' + name +
    (type === 'string' ? ' ' + (valueName ?? name.toUpperCase()) : '') + (multiple ? '…' : '');
}

function labelledRows(rows, width) {
  const size = Math.min(Math.floor(width / 2), Math.max(0, ...rows.map(([label]) => displayWidth(label))));
  return rows.flatMap(([label, description]) => {
    if (!description || width < 60 || displayWidth(label) > size || width - size < 24) {
      return [...indent(label, width), ...(description ? indent(description, width, 4) : [])];
    }
    const parts = wrapText(description, width - size - 4);
    return parts.map((part, i) => (i ? ' '.repeat(size + 4) :
      '  ' + label + ' '.repeat(size - displayWidth(label) + 2)) + part);
  });
}

export function renderHelp(manifest, path = [], view = {}, terminal) {
  const entry = manifest.commands.find(command => command.path.join(' ') === path.join(' '));
  if (!entry || !visible(entry, view)) throw new RangeError('Command help is outside the selected view');
  const frame = layout(terminal);
  const lines = [];
  const section = (name, content) => {
    if (content.length) lines.push(...(lines.length ? [''] : []), ...heading(name, frame), ...content);
  };
  section('Usage', [...indent(usage(manifest, entry, view), frame.width), ...indent(entry.summary, frame.width)]);
  const children = directChildren(manifest, path).filter(child => hasVisibleRoute(manifest, child, view));
  section(path.length ? 'Subcommands' : 'Commands', labelledRows(children.map(child =>
    [usage(manifest, child, view), child.summary]), frame.width));
  section('Arguments', labelledRows((entry.params ?? []).map(param => [
    '<' + param.name + '>' + (param.rest ? '…' : ''), param.summary,
  ]), frame.width));
  const options = [...(entry.options ?? []), ...(entry.output?.json ? [jsonOption] : []), ...helpOptions];
  const optionRows = items => labelledRows(items.map(option => [optionLabel(option),
    option.summary + (option.values ? ' Values: ' + option.values.join(', ') + '.' : '')]), frame.width);
  section('Options', optionRows(options.filter(option => !option.advanced)));
  if (view.all) section('Advanced options', optionRows(options.filter(option => option.advanced)));
  const advancedNames = new Set(options.filter(option => option.advanced).map(option => option.name));
  section('Conditions', (entry.conditions ?? []).filter(condition => view.all ||
    ![...condition.options, condition.when?.option].some(option => advancedNames.has(option)))
    .flatMap(condition => indent(conditionText(entry, condition), frame.width)));
  section('Examples', labelledRows(shownExamples(entry, view).map(example =>
    [exampleCommand(manifest, entry, example), example.summary]), frame.width));

  const targets = path.length ? [entry] : manifest.commands.filter(command => visible(command, view));
  const aliases = targets.flatMap(target => commandAliases(manifest, target)
    .filter(alias => visible({ discoverability: alias.discoverability ?? 'advanced' }, view))
    .map(alias => [[manifest.program, ...alias.path].join(' '), pathOf(manifest, target)]));
  section('Compatibility', labelledRows(aliases, frame.width));
  return document(lines);
}

export function renderUsageError(manifest, invocation, error, terminal) {
  const frame = layout(terminal);
  const { view = {}, entry, suggestion, optionSuggestion } = invocation;
  const target = suggestion ?? entry;
  const shown = target && visible(target, view);
  const exampleTarget = shown && (suggestion || error.rule !== 'unknown-command') &&
    (shownExamples(target, view).length ? target : suggestion && manifest.commands.find(command =>
      command.path.length > target.path.length && target.path.every((word, i) => word === command.path[i]) &&
      command.effect !== 'dangerous' && command.discoverability !== 'internal' &&
      visible(command, view) && shownExamples(command, view).length));
  const example = exampleTarget && shownExamples(exampleTarget, view)[0];
  const directory = shown ? pathOf(manifest, target) : manifest.program;
  const lines = [
    ...heading('Error', frame),
    ...indent(error.message, frame.width),
    ...(suggestion ? indent('Did you mean ' + pathOf(manifest, suggestion) + '?', frame.width) : []),
    ...(optionSuggestion ? indent('Did you mean ' + optionSuggestion + '?', frame.width) : []),
    '',
    ...heading('Usage', frame),
    ...indent(shown ? usage(manifest, target, view) : manifest.program + ' <command>', frame.width),
    ...(example ? ['', ...heading('Example', frame), ...indent(exampleCommand(manifest, exampleTarget, example), frame.width)] : []),
    ...indent('See ' + directory + ' --help.', frame.width),
  ];
  return document(lines);
}

function markdownCode(text) {
  const ticks = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length)) + 1);
  return ticks + ' ' + text + ' ' + ticks;
}

function markdownText(text) {
  return text.replace(/[\\`*_{}\[\]<>]/g, '\\$&');
}

/** @returns {{ role: string, topics: { topic: string, commands: { path: string[], summary: string }[] }[] }[]} */
export function skillSections(manifest, { role, topic, all = false } = {}) {
  if (role !== undefined && !manifest.roles.includes(role)) throw new RangeError('Unknown role ' + role);
  return (role === undefined ? manifest.roles : [role]).map(name => {
    const commands = manifest.commands.filter(entry => entry.path.length && visible(entry, { role: name, all }) && entry.skillTopics?.length);
    const topics = [...new Set(commands.flatMap(entry => entry.skillTopics))].sort();
    return { role: name, topics: topics.filter(key => topic === undefined || topic === key).map(key => ({
      topic: key, commands: commands.filter(entry => entry.skillTopics.includes(key)),
    })) };
  }).filter(section => section.topics.length);
}

export function renderSkillIndex(manifest, { role, topic, all = false } = {}) {
  const lines = ['# ' + manifest.program + ' command index'];
  for (const section of skillSections(manifest, { role, topic, all })) {
    lines.push('', '## ' + section.role);
    for (const { topic: key, commands } of section.topics) {
      lines.push('', '### ' + key, '');
      for (const entry of commands) {
        const example = shownExamples(entry, { all })[0];
        lines.push('- ' + markdownCode(usage(manifest, entry, { all })) + ' — ' + markdownText(entry.summary) +
          (example ? ' Example ' + markdownCode(exampleCommand(manifest, entry, example)) + '.' : ''));
      }
    }
  }
  return document(lines);
}
