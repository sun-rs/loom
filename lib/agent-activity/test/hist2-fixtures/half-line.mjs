export const whole = Buffer.from(JSON.stringify({
  type: 'response_item', payload: { type: 'message', id: 'reply-a', role: 'assistant',
    content: [{ type: 'output_text', text: '完整😀' }] },
}) + '\n');
export const split = whole.indexOf(Buffer.from('😀')) + 2;
