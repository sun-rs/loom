const base = { streamId: 'worker-a', inputId: 'prompt-a', messageId: 'reply-a' };
export const slow = [
  { ...base, seq: 1, kind: 'text_delta', text: '缓' },
  { ...base, seq: 2, kind: 'text_delta', text: '慢' },
  { ...base, seq: 3, kind: 'text_delta', text: '完成' },
  { ...base, seq: 4, kind: 'message_ended' },
];
