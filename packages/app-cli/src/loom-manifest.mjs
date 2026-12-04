import { loadManifest } from './manifest.mjs';

const roles = ['super', 'leader', 'auditor', 'worker'];
const flag = (name, summary, extra) => ({ name, summary, type: 'boolean', ...extra });
const option = (name, summary, extra) => ({ name, summary, type: 'string', ...extra });
const pick = (name, summary, values, extra) => option(name, summary, { values, ...extra });
const extra = { advanced: true };
const positive = { format: 'positive-integer' };
const nonblank = { format: 'nonblank' };
const project = option('project', 'Select the project root (absolute or relative to the current directory).', { ...nonblank, valueName: 'DIR' });
const run = option('run', 'Select a run by ID.', nonblank);
const all = flag('all', 'Include detailed or historical entries.');
const exclusive = (...options) => ({ kind: 'exclusive', options });
const example = (...args) => ({ args });

const commands = [];
function command(path, summary, declaration = {}) {
  const { json, human = 'text', topics, ...spec } = declaration;
  commands.push({
    path: path.split(' ').filter(Boolean), summary, ...spec,
    output: { human, ...(json && { json: typeof json === 'string' ? json : (path.replaceAll(' ', '-') + '-v1') }) },
    ...(topics && { skillTopics: topics }),
  });
}

function group(path, summary, spec) {
  command(path, summary, { subcommandsOnly: true, ...spec });
}

export const statusSections = Object.freeze(/** @type {const} */ (['deliveries', 'todos', 'roles', 'roster']));
const page = [option('offset', 'Skip entries.', positive), option('limit', 'Limit entries.', positive)];
group('', 'Inspect Loom projects.', { examples: [example('status')] });
command('status', 'Summarize the current project or run, or show one section.', {
  json: true, human: 'status', topics: ['status'],
  options: [project, run, pick('section', 'Show one status section.', statusSections),
    pick('view', 'Use the compatible roster view spelling.', ['roster'], extra),
    option('id', 'Show an ID from the selected section.', nonblank), ...page],
  conditions: [exclusive('section', 'view')],
  examples: [example('--section', 'todos'), example('--run', 'RUN')],
});

const todoRead = [project, run, all, pick('owner', 'Filter by owner.', roles), flag('overdue', 'Include only overdue items.'), ...page];
group('todo', 'Read project to-dos.', {
  dispatch: 'todo list', json: 'todo-v1', human: 'list', topics: ['work'], options: todoRead,
  examples: [example('--owner', 'leader'), example('--overdue')],
});
command('todo list', 'List project to-dos.', { options: todoRead, json: 'todo-v1', human: 'list', topics: ['work'], examples: [example()] });
command('todo show', 'Show a to-do by ID.', {
  params: [{ name: 'id', summary: 'Identifier.', required: true, ...nonblank }], options: [project, run],
  json: true, topics: ['work'], examples: [example('example-todo')],
});

command('skill', 'Browse the command index by role or topic.', {
  json: true, topics: ['work'], aliases: [{ path: ['--skill'], discoverability: 'advanced' }],
  options: [pick('role', 'Select a role.', roles), option('topic', 'Select a topic.', nonblank), all],
  examples: [example('--role', 'worker', '--topic', 'status')],
});

export const loomManifest = loadManifest({ program: 'loom', roles, commands });
