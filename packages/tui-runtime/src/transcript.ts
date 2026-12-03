import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { NativeEntry, TuiProfile } from './profile.ts';
import type { PtyBinding } from './pty-host.ts';

const MAX_BYTES = 16 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });

export interface TranscriptWatermark {
  readonly generation: string;
  readonly end: number;
  readonly digest: string;
}

export interface TranscriptBatch {
  readonly watermark: TranscriptWatermark;
  readonly entries: readonly NativeEntry[];
  readonly trailing: boolean;
  readonly unexplained: boolean;
  watermarkAt(end: number): TranscriptWatermark;
}

export function sha256(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Only a bounded authorized regular file is opened. The frozen prefix is rechecked for rewrite. */
export async function readTranscript(
  path: string | null,
  binding: PtyBinding,
  profile: TuiProfile,
  from?: TranscriptWatermark,
): Promise<TranscriptBatch | null> {
  if (path === null) return null;
  try {
    usingFile: {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = await file.stat({ bigint: true });
        if (!before.isFile() || before.size > BigInt(MAX_BYTES)) break usingFile;
        const generation = `${before.dev}:${before.ino}:${before.birthtimeNs}`;
        const length = Number(before.size);
        const bytes = Buffer.alloc(length);
        let taken = 0;
        while (taken < length) {
          const { bytesRead } = await file.read(bytes, taken, length - taken, taken);
          if (bytesRead === 0) break usingFile;
          taken += bytesRead;
        }
        const after = await file.stat({ bigint: true });
        if (after.size < before.size || (after.size === before.size && after.mtimeNs !== before.mtimeNs)) break usingFile;
        const end = bytes.lastIndexOf(10) + 1;
        const start = from?.end ?? 0;
        if (from && (from.generation !== generation || !Number.isSafeInteger(start) || start < 0 || start > end ||
            (start > 0 && bytes[start - 1] !== 10) || sha256(bytes.subarray(0, start)) !== from.digest)) {
          break usingFile;
        }
        const entries: NativeEntry[] = [];
        let unexplained = false;
        for (let cursor = start; cursor < end;) {
          const next = bytes.indexOf(10, cursor) + 1;
          const line = utf8.decode(bytes.subarray(cursor, next - 1));
          if (line.trim() !== '') {
            const row: unknown = JSON.parse(line);
            if (!row || typeof row !== 'object' || Array.isArray(row)) break usingFile;
            const entry = profile.decode(row as Record<string, unknown>, { generation, start: cursor, end: next }, binding);
            if (entry) entries.push(entry);
            else unexplained = true;
          }
          cursor = next;
        }
        const watermarkAt = (offset: number) => ({ generation, end: offset, digest: sha256(bytes.subarray(0, offset)) });
        return {
          watermark: watermarkAt(end),
          entries,
          unexplained,
          trailing: end !== length || before.size !== after.size,
          watermarkAt,
        };
      } finally {
        await file.close();
      }
    }
  } catch {
    // Files may be late, inaccessible, truncated or only partially written.
  }
  return null;
}
