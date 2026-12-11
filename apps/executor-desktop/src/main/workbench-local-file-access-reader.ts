import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { TextDecoder } from 'node:util';
import type { BigIntStats } from 'node:fs';

export const EMPLOYEE_FILE_MAX_BYTES = 16_384;

const NOFOLLOW = constants.O_NOFOLLOW;
const NONBLOCK = constants.O_NONBLOCK;
const MAX_BYTES = BigInt(EMPLOYEE_FILE_MAX_BYTES);

export interface SelectedEmployeeFile {
  name: string;
  read: (signal: AbortSignal) => Promise<string | null>;
}

/** On platforms without these flags the process cannot safely open a swapped entry. */
export function supportsSecureEmployeeFileReads(): boolean {
  return Boolean(NOFOLLOW && NONBLOCK);
}

export function singleLineForConsent(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, ' ');
}

function sameFile(expected: BigIntStats, current: BigIntStats) {
  return current.isFile() && expected.dev === current.dev && expected.ino === current.ino
    && expected.size === current.size && expected.mtimeNs === current.mtimeNs && expected.ctimeNs === current.ctimeNs;
}

/** The picker captures metadata only. The returned read operation must run after approval. */
export async function captureSelectedEmployeeFile(path: string): Promise<SelectedEmployeeFile | null> {
  if (!supportsSecureEmployeeFileReads() || !isAbsolute(path)) return null;
  try {
    const expected = await lstat(path, { bigint: true });
    if (!expected.isFile() || expected.ino === 0n || expected.size > MAX_BYTES) return null;
    const name = singleLineForConsent(basename(path));
    return name.trim() ? { name, read: (signal) => readSelectedText(path, expected, signal) } : null;
  } catch {
    return null;
  }
}

async function readSelectedText(path: string, expected: BigIntStats, signal: AbortSignal): Promise<string | null> {
  if (signal.aborted) return null;
  try {
    const file = await open(path, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
    try {
      const before = await file.stat({ bigint: true });
      if (signal.aborted || !sameFile(expected, before)) return null;

      const buffer = Buffer.alloc(EMPLOYEE_FILE_MAX_BYTES + 1);
      let length = 0;
      while (!signal.aborted && length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      const after = await file.stat({ bigint: true });
      if (signal.aborted || length > EMPLOYEE_FILE_MAX_BYTES || BigInt(length) !== expected.size
        || !sameFile(expected, after)) return null;
      const bytes = buffer.subarray(0, length);
      return bytes.includes(0) ? null : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
