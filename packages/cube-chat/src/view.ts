import { stripVTControlCharacters } from 'node:util';
import {
  appRequestKind, appRequestText, noticeText, userQuestionOf,
  type PendingRequest, type ViewMessage, type ViewPart,
} from '@botiverse/oar/observe';
import { Container, Markdown, Text } from '../vendor/pi-tui/dist/index.js';

export const clean = (text: string) => stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const color = (sgr: number) => (text: string) => `\x1b[${sgr}m${text}\x1b[0m`;
const bold = color(1);
export const dim = color(2);
const accent = color(36);
const error = color(31);
const theme = {
  heading: bold, link: accent, linkUrl: dim, code: accent, codeBlock: accent, codeBlockBorder: dim,
  quote: dim, quoteBorder: dim, hr: dim, listBullet: accent,
  bold, italic: color(3), strikethrough: color(9), underline: color(4),
};

export function requestLabel({ type, body }: Pick<PendingRequest, 'type' | 'body'>) {
  return `${appRequestKind(type, body)} · ${appRequestText(type, body) ?? type}`;
}

export function questionText(request: PendingRequest, canAnswer: boolean) {
  const questions = userQuestionOf(request.type, request.body)?.questions;
  const lines = questions?.map(item =>
    `  ${item.id} · ${item.question}${item.options?.length ? ` [${item.options.map(option => option.label).join(' / ')}]` : ''}`)
    ?? [requestLabel(request)];
  return clean([`Request ${request.requestId}`, ...lines,
    canAnswer && questions ? `/answer ${request.requestId} <JSON>  ·  /decline ${request.requestId}` : ''
  ].filter(Boolean).join('\n'));
}

export class Transcript extends Container {
  private readonly cache = new WeakMap<ViewMessage, Container>();
  private messages?: readonly ViewMessage[];

  update(messages: readonly ViewMessage[]) {
    if (messages === this.messages) return;
    this.messages = messages;
    this.children = messages.map(message => {
      const cached = this.cache.get(message);
      if (cached) return cached;
      const block = new Container();
      const add = (label: string, body: string, style = dim) => block.addChild(new Text(style(label) + clean(body), 1));
      const part = (item: ViewPart) => {
        if (item.kind === 'text') block.addChild(new Markdown(clean(item.text), 1, 0, theme));
        if (item.kind === 'tool') add('Tool · ', `${item.tool} · ${item.result}`);
        if (item.kind === 'notice') add('', noticeText(item.notice));
        if (item.kind === 'app_request' && appRequestKind(item.type, item.body) !== 'service') {
          add('Request · ', `${requestLabel(item)}${item.cancelled ? ' · withdrawn' : item.answered ? ' · answered' : ''}`);
        }
      };
      if (message.kind === 'input') {
        add('You', message.input.state === 'dropped' ? ' · dropped' : '', accent);
        add('', message.input.input, text => text);
      } else if (message.kind === 'notice') add('', noticeText(message.notice));
      else {
        for (const section of message.sections) {
          if (section.parts.some(item => item.kind === 'text')) add('Assistant', section.agentPath.length ? ` · ${section.agentPath.join('/')}` : '', bold);
          section.parts.forEach(part);
        }
        if (message.kind === 'turn' && message.outcome?.kind === 'failed') add('Error · ', message.outcome.reason, error);
        if (message.kind === 'turn' && message.outcome?.kind === 'aborted') add('', 'Interrupted');
      }
      if (block.children.length) block.addChild(new Text(' ', 1));
      this.cache.set(message, block);
      return block;
    });
  }
}
