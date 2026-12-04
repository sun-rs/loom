const heading = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/;

export function numberedRulings(text, { continuations = false } = {}) {
  const entries = [];
  let current;
  for (const line of text.split(/\r?\n/)) {
    const title = heading.exec(line)?.[1];
    const ledger = /^ {0,3}R(\d+)(?:[.．][ \t]*|[ \t]+(?=(?:修正|更正|补充)))(\S.*)$/iu.exec(line);
    const continuation = /^ {0,3}R\d+[ \t]+(修正|更正|补充)/iu.exec(line)?.[1];
    if (ledger) {
      if (continuation && !continuations) {
        current = undefined;
        continue;
      }
      current = { number: ledger[1], title: 'R' + ledger[1], quote: ['> ' + ledger[2].replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')],
        ...(continuation && { continuation }) };
      entries.push(current);
    } else if (title !== undefined) {
      const number = /^(?:(?:裁决|ruling|R)\s*)?#?(\d+)(?=\s|[.·、:：)]|$)/i.exec(title)?.[1];
      current = number === undefined ? undefined : { number, title, quote: [] };
      if (current) entries.push(current);
    } else if (current && /^ {0,3}>/.test(line)) {
      current.quote.push(line.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ''));
    }
  }
  return entries.filter(entry => entry.quote.some(line => !/^ {0,3}>\s*$/.test(line)));
}
