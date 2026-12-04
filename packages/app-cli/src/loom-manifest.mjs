import { loadManifest } from './manifest.mjs';

const roles = ['leader', 'auditor', 'worker'];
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

export const statusSections = Object.freeze(/** @type {const} */ (['deliveries', 'todos', 'roles', 'roster', 'decisions', 'incidents', 'usage']));
const page = [option('offset', 'Skip entries.', positive), option('limit', 'Limit entries.', positive)];
group('', 'Work with Loom projects.', { examples: [example('status')] });
command('status', 'Summarize the current project or run, or show one section.', {
  json: true, human: 'status', topics: ['status'],
  options: [project, run, pick('section', 'Show one status section.', statusSections),
    pick('view', 'Use the compatible roster view spelling.', ['roster'], extra),
    option('id', 'Show an ID from the selected section.', nonblank), ...page],
  conditions: [exclusive('section', 'view')],
  examples: [example('--section', 'todos'), example('--run', 'RUN')],
});

const todoRead = [project, run, all, pick('owner', 'Filter by owner.', [...roles, 'user']), flag('overdue', 'Include only overdue items.'), ...page];
group('todo', 'Read project to-dos.', {
  dispatch: 'todo list', json: 'todo-v1', human: 'list', topics: ['work'], options: todoRead,
  examples: [example('--owner', 'leader'), example('--overdue')],
});
command('todo list', 'List project to-dos.', { options: todoRead, json: 'todo-v1', human: 'list', topics: ['work'], examples: [example()] });
command('todo show', 'Show a to-do by ID.', {
  params: [{ name: 'id', summary: 'Identifier.', required: true, ...nonblank }], options: [project, run],
  json: true, topics: ['work'], examples: [example('example-todo')],
});

group('card', 'Dispatch, inspect and review task cards.');
const cardId = { name: 'id', summary: 'Task ID.', required: true, ...nonblank };
const required = name => option(name, name, { ...nonblank, required: true });
const card = (verb, summary, options = [], params = [cardId]) => command(`card ${verb}`, summary, {
  json: true, topics: ['work'], effect: verb === 'show' ? 'read' : 'write', options: [project, run, ...options], params,
});
card('start', 'File a task card and dispatch its first attempt.', [required('spec'), required('path'), required('cwd'), required('base'),
  { ...required('write-path'), multiple: true }]);
card('check', 'Verify the current dispatch and worktree before starting work.', [option('dispatch', 'Dispatch ID.', nonblank)], [{ ...cardId, required: false }]);
card('show', 'Show the current card, dispatch and evidence.');
card('handoff', 'Record work in progress, passed checks and pending acceptance.',
  ['dispatch', 'wip', 'passed', 'pending', 'path'].map(required), [{ ...cardId, required: false }]);
card('report', 'Submit the original three-line Worker receipt.', ['dispatch', 'receipt'].map(required));
card('accept', 'Accept the current completed result.');

const mail = (verb, summary, target, options = []) => command(verb, summary, {
  json: true, topics: ['work'], effect: 'write', options: [project, run, required('id'), ...options],
  params: [{ ...cardId, name: 'target', summary: target }, { ...cardId, name: 'body', summary: 'Message text.' }],
});
mail('send', 'Send a message within the current Run.', 'Role slot or mailbox.');
mail('ask', 'Ask about the current Worker card.', 'Coordinator or card owner mailbox.', [option('wait-ms', 'Wait for an answer in milliseconds.', positive)]);
mail('reply', 'Reply to a message in your mailbox.', 'Original message ID.');

command('skill', 'Browse the command index by role or topic.', {
  json: true, topics: ['work'], aliases: [{ path: ['--skill'], discoverability: 'advanced' }],
  options: [pick('role', 'Select a role.', roles), option('topic', 'Select a topic.', nonblank), all],
  examples: [example('--role', 'worker', '--topic', 'status')],
});

export const loomManifest = loadManifest({ program: 'loom', roles, commands });
