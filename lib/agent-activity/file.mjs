import { constants, openSync, fstatSync, readSync, closeSync } from 'node:fs';

function local(operation) {
  try { return operation(); } catch {
    throw Object.assign(new Error('Transcript file operation failed.'), { code: 'source-unavailable' });
  }
}

export function openActivityFile(path) {
  if (typeof path !== 'string' || !path) {
    throw Object.assign(new Error('Provide a transcript file path.'), { code: 'invalid-session' });
  }
  const fd = local(() => openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
  return {
    stat() {
      const v = local(() => fstatSync(fd, { bigint: true }));
      if (!v.isFile() || v.size > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw Object.assign(new Error('Transcript requires a regular file of a supported size.'), { code: 'source-unavailable' });
      }
      return { identity: `${v.dev}:${v.ino}`, revision: `${v.mtimeNs}:${v.ctimeNs}`, size: Number(v.size) };
    },
    read(offset, length) {
      return local(() => {
        const buffer = Buffer.allocUnsafe(length);
        let count = 0;
        while (count < length) {
          const n = readSync(fd, buffer, count, length - count, offset + count);
          if (!n) break;
          count += n;
        }
        return buffer.subarray(0, count);
      });
    },
    close: () => local(() => closeSync(fd)),
  };
}
