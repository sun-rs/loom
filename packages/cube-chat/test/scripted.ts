import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { scriptedRuntime } from '@botiverse/oar/testing';
import { openSession, runChat } from '../src/chat.ts';

export const scripted = scriptedRuntime({ turn: async ({ input, say, tool, signal }) => {
  say('First chunk');
  await delay(90, undefined, { signal });
  say(' + second chunk');
  await tool('demo-tool', '{}');
  if (input.includes('hold')) await once(signal, 'abort');
  if (input.includes('fail')) throw new Error('Scripted failure');
} });

export const openScripted = () => openSession(scripted, { cwd: process.cwd() });
if (import.meta.main) await runChat(await openScripted(), scripted.id);
