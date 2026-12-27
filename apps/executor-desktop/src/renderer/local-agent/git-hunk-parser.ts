/**
 * Pure unified-diff hunk splitter, single-hunk patch reconstructor, and
 * snippet-chip citation builder for the desktop workbench renderer.
 *
 * Security & correctness invariants (aligned with main-process `git-write.ts`):
 *  - Zero DOM / Electron / IPC dependencies (safe in browser, SSR, and Node selftests).
 *  - Strictly reconstructs single-file unified patches with exact
 *    `--- a/<relPath>` and `+++ b/<relPath>` headers, exact `@@` line counts,
 *    no NUL bytes, no multi-file smuggling, and UTF-8 size <= 64 KB.
 *  - Detects binary, new/deleted (`/dev/null`), rename/copy, mode-change (including
 *    120000 symlinks / 160000 submodules), and truncated diffs so write actions
 *    fail-closed while read-only quoting remains available for text hunks.
 */
import { REDACTED_PLACEHOLDER, redactSensitiveText } from '../utils/smart-error-detector';

/** Must match `GIT_HUNK_PATCH_MAX_BYTES` in `src/main/local-agent/git-write.ts`. */
export const GIT_HUNK_PATCH_MAX_BYTES = 64 * 1024;
/** Must match `GIT_WRITE_PATH_MAX` in `src/main/local-agent/git-write.ts`. */
export const GIT_HUNK_PATH_MAX_CHARS = 4096;
/** Maximum character budget for a quoted hunk snippet sent to the Agent composer. */
export const HUNK_QUOTE_MAX_CHARS = 4000;

export type GitHunkAction = 'stageHunk' | 'unstageHunk' | 'revertHunk';

export type GitHunkUnpatchableReason =
  | 'invalid_path'
  | 'binary_diff'
  | 'new_or_deleted_file'
  | 'rename_or_mode_change'
  | 'truncated_diff'
  | 'malformed_hunk'
  | 'no_changes'
  | 'patch_too_large'
  | 'null_byte';

export interface ParsedGitHunk {
  /** 0-based hunk ordinal within the file diff. */
  index: number;
  /** 0-based line index of the `@@ ... @@` line in the split diff array. */
  headerLineIndex: number;
  /** 0-based inclusive line index of the last body line belonging to this hunk. */
  endLineIndex: number;
  /** Relative POSIX path of the target file. */
  path: string;
  /** Canonical `@@ -oldStart,oldCount +newStart,newCount @@[ heading]` header line. */
  header: string;
  /** Original raw `@@ ... @@` header line from the diff. */
  rawHeader: string;
  /** Optional trimmed section heading following the closing `@@`. */
  heading: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  /** 1-based start line for `filePath:Lstart-Lend` citation. */
  citeStartLine: number;
  /** 1-based inclusive end line for `filePath:Lstart-Lend` citation. */
  citeEndLine: number;
  /** Citation chip label (`filePath:Lstart-Lend`). */
  citation: string;
  added: number;
  removed: number;
  /** Hunk body lines (`' '`, `'-'`, `'+'`, or `'\\ No newline at end of file'`). */
  bodyLines: readonly string[];
  /**
   * Reconstructed single-hunk unified patch compliant with main-process
   * `validateGitHunkPatch`, or `null` when `patchable === false`.
   */
  patch: string | null;
  /** UTF-8 byte length of the reconstructed patch candidate. */
  patchBytes: number;
  /** Whether this hunk can be safely passed to `stageHunk` / `unstageHunk` / `revertHunk`. */
  patchable: boolean;
  /** Reason code when `patchable === false`. */
  unpatchableReason?: GitHunkUnpatchableReason;
}

export interface ParsedGitHunkFile {
  path: string;
  pathValid: boolean;
  binary: boolean;
  hunks: readonly ParsedGitHunk[];
  /** Fast lookup from `@@` header line index to its parsed hunk (O(1) in diff render loops). */
  hunkByHeaderLine: ReadonlyMap<number, ParsedGitHunk>;
  /** Present when file-level headers disallow hunk-level patching for all hunks. */
  fileUnpatchableReason?: GitHunkUnpatchableReason;
}

export interface ParseGitHunksOptions {
  binary?: boolean;
  truncated?: boolean;
}

export interface HunkQuoteChipPayload {
  kind: 'git-hunk';
  /** Chip display label in exact `filePath:Lstart-Lend` format. */
  chipLabel: string;
  filePath: string;
  startLine: number;
  endLine: number;
  header: string;
  /** Sanitized, bounded diff snippet text. */
  snippet: string;
  /** Ready-to-insert markdown prompt block (chip citation + fenced diff, bounded <= maxChars). */
  promptText: string;
  truncated: boolean;
  redactionCount: number;
}

export interface BuildHunkQuoteOptions {
  maxChars?: number;
  locale?: 'zh' | 'en';
}

export type SingleHunkPatchResult =
  | { ok: true; patch: string; bytes: number; header: string }
  | { ok: false; reason: GitHunkUnpatchableReason; bytes: number };

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@( .*)?$/;
const INDEX_HEADER_RE = /^index [0-9a-f]{4,64}\.\.[0-9a-f]{4,64}(?: (\d{6}))?$/i;
const NO_NEWLINE_MARKER = '\\ No newline at end of file';
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const PROTOCOL_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

/** Exact UTF-8 byte length (works identically in browser and Node without `Buffer`). */
export function utf8ByteLength(text: string): number {
  if (!text) return 0;
  if (textEncoder) return textEncoder.encode(text).byteLength;
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Pure POSIX relative path guard mirroring `validateGitWritePath` in
 * `apps/executor-desktop/src/main/local-agent/git-write.ts`.
 */
export function isValidGitHunkRelPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < 1 || value.length > GIT_HUNK_PATH_MAX_CHARS) return false;
  if (CONTROL_CHAR_RE.test(value)) return false;
  if (value.includes('\\')) return false;
  if (value.startsWith('/')) return false;
  if (PROTOCOL_RE.test(value) || value.includes('://')) return false;
  const segments = value.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return false;
  }
  if (segments.some((segment) => segment === '.git')) return false;
  return true;
}

/** Formats a line-range citation chip label as `filePath:Lstart-Lend`. */
export function formatHunkCitation(relPath: string, startLine: number, endLine: number): string {
  const safePath = typeof relPath === 'string' && relPath.trim() ? relPath.trim() : 'diff';
  const start = Number.isFinite(startLine) && startLine >= 1 ? Math.trunc(startLine) : 1;
  const end = Number.isFinite(endLine) && endLine >= start ? Math.trunc(endLine) : start;
  return `${safePath}:L${start}-L${end}`;
}

function parseHunkHeader(line: string): {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  headingSuffix: string;
} | null {
  const match = HUNK_HEADER_RE.exec(line);
  if (!match) return null;
  const oldStart = Number(match[1]);
  const oldCount = match[2] !== undefined ? Number(match[2]) : 1;
  const newStart = Number(match[3]);
  const newCount = match[4] !== undefined ? Number(match[4]) : 1;
  if (
    !Number.isSafeInteger(oldStart)
    || !Number.isSafeInteger(oldCount)
    || !Number.isSafeInteger(newStart)
    || !Number.isSafeInteger(newCount)
    || (oldCount === 0 && newCount === 0)
  ) {
    return null;
  }
  const rawSuffix = match[5] ?? '';
  const headingSuffix = rawSuffix && !CONTROL_CHAR_RE.test(rawSuffix) ? rawSuffix : '';
  return { oldStart, oldCount, newStart, newCount, headingSuffix };
}

function computeCitationRange(
  oldStart: number,
  oldCount: number,
  newStart: number,
  newCount: number,
): { start: number; end: number } {
  if (newCount > 0 && newStart > 0) {
    return { start: newStart, end: newStart + newCount - 1 };
  }
  if (oldCount > 0 && oldStart > 0) {
    return { start: oldStart, end: oldStart + oldCount - 1 };
  }
  const fallback = Math.max(1, newStart || oldStart || 1);
  return { start: fallback, end: fallback };
}

/**
 * Reconstructs and strictly validates a single-hunk unified patch for `relPath`.
 * Every `{ ok: true }` patch is guaranteed to pass main-process `validateGitHunkPatch`.
 */
export function buildSingleHunkPatch(
  relPath: string,
  rawHeader: string,
  bodyLines: readonly string[],
): SingleHunkPatchResult {
  if (!isValidGitHunkRelPath(relPath)) {
    return { ok: false, reason: 'invalid_path', bytes: 0 };
  }
  if (typeof rawHeader !== 'string' || !Array.isArray(bodyLines)) {
    return { ok: false, reason: 'malformed_hunk', bytes: 0 };
  }
  if (rawHeader.includes('\u0000')) {
    return { ok: false, reason: 'null_byte', bytes: 0 };
  }

  const parsedHeader = parseHunkHeader(rawHeader);
  if (!parsedHeader) {
    return { ok: false, reason: 'malformed_hunk', bytes: 0 };
  }

  let actualOld = 0;
  let actualNew = 0;
  let hasChange = false;
  let canExpectNoNewline = false;
  const cleanBody: string[] = [];

  for (const rawLine of bodyLines) {
    if (typeof rawLine !== 'string') {
      return { ok: false, reason: 'malformed_hunk', bytes: 0 };
    }
    if (rawLine.includes('\u0000')) {
      return { ok: false, reason: 'null_byte', bytes: 0 };
    }
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === NO_NEWLINE_MARKER) {
      if (!canExpectNoNewline) {
        return { ok: false, reason: 'malformed_hunk', bytes: 0 };
      }
      canExpectNoNewline = false;
      cleanBody.push(line);
      continue;
    }
    if (line.startsWith(' ')) {
      actualOld += 1;
      actualNew += 1;
      canExpectNoNewline = true;
      cleanBody.push(line);
      continue;
    }
    if (line.startsWith('-')) {
      actualOld += 1;
      hasChange = true;
      canExpectNoNewline = true;
      cleanBody.push(line);
      continue;
    }
    if (line.startsWith('+')) {
      actualNew += 1;
      hasChange = true;
      canExpectNoNewline = true;
      cleanBody.push(line);
      continue;
    }
    return { ok: false, reason: 'malformed_hunk', bytes: 0 };
  }

  if (!hasChange) {
    return { ok: false, reason: 'no_changes', bytes: 0 };
  }
  if (actualOld !== parsedHeader.oldCount || actualNew !== parsedHeader.newCount) {
    return { ok: false, reason: 'malformed_hunk', bytes: 0 };
  }

  const canonicalHeader =
    `@@ -${parsedHeader.oldStart},${actualOld} +${parsedHeader.newStart},${actualNew} @@${parsedHeader.headingSuffix}`;
  const patch = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    canonicalHeader,
    ...cleanBody,
    '',
  ].join('\n');

  const bytes = utf8ByteLength(patch);
  if (bytes > GIT_HUNK_PATCH_MAX_BYTES) {
    return { ok: false, reason: 'patch_too_large', bytes };
  }

  return { ok: true, patch, bytes, header: canonicalHeader };
}

function splitPreservingIndices(diff: string): string[] {
  if (!diff) return [];
  const normalized = diff.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function detectFileHeaderRestriction(
  headerLines: readonly string[],
  relPath: string,
  pathValid: boolean,
  explicitBinary: boolean,
): { binary: boolean; reason?: GitHunkUnpatchableReason } {
  if (explicitBinary) {
    return { binary: true, reason: 'binary_diff' };
  }
  let binary = false;
  let reason: GitHunkUnpatchableReason | undefined;

  for (const line of headerLines) {
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      binary = true;
      reason = 'binary_diff';
      break;
    }
    if (
      line.startsWith('new file mode ')
      || line.startsWith('deleted file mode ')
      || line === '--- /dev/null'
      || line === '+++ /dev/null'
    ) {
      reason ??= 'new_or_deleted_file';
      continue;
    }
    if (
      line.startsWith('rename from ')
      || line.startsWith('rename to ')
      || line.startsWith('copy from ')
      || line.startsWith('copy to ')
      || line.startsWith('old mode ')
      || line.startsWith('new mode ')
      || line.startsWith('similarity index ')
      || line.startsWith('dissimilarity index ')
    ) {
      reason ??= 'rename_or_mode_change';
      continue;
    }
    const indexMatch = INDEX_HEADER_RE.exec(line);
    if (indexMatch && indexMatch[1] && indexMatch[1] !== '100644' && indexMatch[1] !== '100755') {
      reason ??= 'rename_or_mode_change';
      continue;
    }
    if (pathValid && line.startsWith('--- ') && line !== `--- a/${relPath}`) {
      reason ??= 'invalid_path';
      continue;
    }
    if (pathValid && line.startsWith('+++ ') && line !== `+++ b/${relPath}`) {
      reason ??= 'invalid_path';
      continue;
    }
    if (pathValid && line.startsWith('diff --git ') && line !== `diff --git a/${relPath} b/${relPath}`) {
      reason ??= 'invalid_path';
    }
  }

  if (!pathValid && !reason) {
    reason = 'invalid_path';
  }
  return { binary, reason };
}

/**
 * Splits a single-file unified diff string into structured, individually patchable hunks.
 * Preserves 0-based `headerLineIndex` matching `parseDiffLines` and `parseGitDiff`.
 */
export function parseGitDiffHunks(
  relPath: string,
  diff: string,
  options: ParseGitHunksOptions = {},
): ParsedGitHunkFile {
  const safePath = typeof relPath === 'string' ? relPath : '';
  const pathValid = isValidGitHunkRelPath(safePath);
  const explicitBinary = options.binary === true;
  const hunkByHeaderLine = new Map<number, ParsedGitHunk>();

  if (typeof diff !== 'string' || diff.length === 0) {
    return {
      path: safePath,
      pathValid,
      binary: explicitBinary,
      hunks: [],
      hunkByHeaderLine,
      ...(explicitBinary
        ? { fileUnpatchableReason: 'binary_diff' as const }
        : !pathValid
          ? { fileUnpatchableReason: 'invalid_path' as const }
          : {}),
    };
  }

  const lines = splitPreservingIndices(diff);
  const preambleLines: string[] = [];
  let cursor = 0;

  // Collect file-level preamble up to the first hunk header (or second file boundary).
  let seenFirstDiffGit = false;
  while (cursor < lines.length) {
    const line = lines[cursor];
    if (line.startsWith('@@')) break;
    if (line.startsWith('diff --git ')) {
      if (seenFirstDiffGit) {
        // Multi-file diff boundary reached before any hunk for this file.
        break;
      }
      seenFirstDiffGit = true;
    }
    preambleLines.push(line);
    cursor += 1;
  }

  const headerCheck = detectFileHeaderRestriction(preambleLines, safePath, pathValid, explicitBinary);
  if (headerCheck.binary) {
    return {
      path: safePath,
      pathValid,
      binary: true,
      hunks: [],
      hunkByHeaderLine,
      fileUnpatchableReason: 'binary_diff',
    };
  }

  const hunks: ParsedGitHunk[] = [];

  while (cursor < lines.length) {
    const line = lines[cursor];
    // Stop at any second file boundary so we never smuggle multi-file hunks.
    if (line.startsWith('diff --git ')) break;
    if (!line.startsWith('@@')) {
      cursor += 1;
      continue;
    }

    const headerLineIndex = cursor;
    const rawHeader = line;
    const parsedHeader = parseHunkHeader(rawHeader);
    cursor += 1;

    const bodyLines: string[] = [];
    let endLineIndex = headerLineIndex;
    let oldRemaining = parsedHeader?.oldCount ?? 0;
    let newRemaining = parsedHeader?.newCount ?? 0;
    let added = 0;
    let removed = 0;
    let hasUnexpectedBodyLine = false;
    let hasNullByte = rawHeader.includes('\u0000');
    let canExpectNoNewline = false;

    while (cursor < lines.length) {
      const next = lines[cursor];
      if (next.startsWith('@@') || next.startsWith('diff --git ')) break;

      if (next.includes('\u0000')) {
        hasNullByte = true;
      }

      // If hunk counts are already satisfied, only a trailing `\ No newline` marker
      // (immediately after a body line) or trailing blank lines before EOF/next header are allowed.
      if (parsedHeader && oldRemaining === 0 && newRemaining === 0) {
        if (next === NO_NEWLINE_MARKER && canExpectNoNewline) {
          bodyLines.push(next);
          endLineIndex = cursor;
          canExpectNoNewline = false;
          cursor += 1;
          continue;
        }
        if (next === '') {
          cursor += 1;
          continue;
        }
        // Stray non-empty content after hunk completion (e.g. second-file `---` smuggling).
        hasUnexpectedBodyLine = true;
        break;
      }

      if (next === NO_NEWLINE_MARKER) {
        if (!canExpectNoNewline) {
          hasUnexpectedBodyLine = true;
        }
        bodyLines.push(next);
        endLineIndex = cursor;
        canExpectNoNewline = false;
        cursor += 1;
        continue;
      }

      if (next.startsWith(' ')) {
        bodyLines.push(next);
        endLineIndex = cursor;
        if (parsedHeader) {
          oldRemaining -= 1;
          newRemaining -= 1;
        }
        canExpectNoNewline = true;
        cursor += 1;
        continue;
      }

      if (next.startsWith('-')) {
        bodyLines.push(next);
        endLineIndex = cursor;
        removed += 1;
        if (parsedHeader) oldRemaining -= 1;
        canExpectNoNewline = true;
        cursor += 1;
        continue;
      }

      if (next.startsWith('+')) {
        bodyLines.push(next);
        endLineIndex = cursor;
        added += 1;
        if (parsedHeader) newRemaining -= 1;
        canExpectNoNewline = true;
        cursor += 1;
        continue;
      }

      // Tolerate blank context lines whose single leading space was trimmed upstream,
      // ONLY while both old & new counts still expect a context line.
      if (next === '' && parsedHeader && oldRemaining > 0 && newRemaining > 0) {
        bodyLines.push(' ');
        endLineIndex = cursor;
        oldRemaining -= 1;
        newRemaining -= 1;
        canExpectNoNewline = true;
        cursor += 1;
        continue;
      }

      hasUnexpectedBodyLine = true;
      break;
    }

    const oldStart = parsedHeader?.oldStart ?? 1;
    const oldCount = parsedHeader?.oldCount ?? 0;
    const newStart = parsedHeader?.newStart ?? 1;
    const newCount = parsedHeader?.newCount ?? 0;
    const heading = (parsedHeader?.headingSuffix ?? '').trim();
    const citeRange = computeCitationRange(oldStart, oldCount, newStart, newCount);
    const citation = formatHunkCitation(safePath, citeRange.start, citeRange.end);

    let patch: string | null = null;
    let patchBytes = 0;
    let patchable = false;
    let unpatchableReason: GitHunkUnpatchableReason | undefined;
    let header = rawHeader;

    if (headerCheck.reason) {
      unpatchableReason = headerCheck.reason;
    } else if (hasNullByte) {
      unpatchableReason = 'null_byte';
    } else if (!parsedHeader) {
      unpatchableReason = 'malformed_hunk';
    } else if (options.truncated === true && (oldRemaining !== 0 || newRemaining !== 0)) {
      unpatchableReason = 'truncated_diff';
    } else if (hasUnexpectedBodyLine) {
      unpatchableReason = 'malformed_hunk';
    } else {
      const built = buildSingleHunkPatch(safePath, rawHeader, bodyLines);
      if (built.ok) {
        patch = built.patch;
        patchBytes = built.bytes;
        header = built.header;
        patchable = true;
      } else {
        patchBytes = built.bytes;
        unpatchableReason = built.reason;
      }
    }

    const hunk: ParsedGitHunk = {
      index: hunks.length,
      headerLineIndex,
      endLineIndex,
      path: safePath,
      header,
      rawHeader,
      heading,
      oldStart,
      oldCount,
      newStart,
      newCount,
      citeStartLine: citeRange.start,
      citeEndLine: citeRange.end,
      citation,
      added,
      removed,
      bodyLines,
      patch,
      patchBytes,
      patchable,
      ...(unpatchableReason ? { unpatchableReason } : {}),
    };

    hunks.push(hunk);
    hunkByHeaderLine.set(headerLineIndex, hunk);

    // Stop scanning if we aborted on stray non-hunk content (e.g., second-file headers).
    if (hasUnexpectedBodyLine) break;
  }

  return {
    path: safePath,
    pathValid,
    binary: false,
    hunks,
    hunkByHeaderLine,
    ...(headerCheck.reason ? { fileUnpatchableReason: headerCheck.reason } : {}),
  };
}

function safeTruncatePreservingRedaction(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const suffix = '\n…';
  let cut = Math.max(0, limit - suffix.length);
  // Avoid splitting surrogate pairs.
  if (cut > 0) {
    const prev = text.charCodeAt(cut - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) cut -= 1;
  }
  // Avoid splitting `[REDACTED]`.
  const markerStart = text.lastIndexOf(REDACTED_PLACEHOLDER, cut);
  if (markerStart !== -1 && markerStart + REDACTED_PLACEHOLDER.length > cut) {
    cut = markerStart;
  }
  return { text: `${text.slice(0, cut).trimEnd()}${suffix}`, truncated: true };
}

/**
 * Builds a bounded, locally secret-redacted `filePath:Lstart-Lend` snippet-chip
 * payload ready to attach to the Agent composer.
 */
export function buildHunkQuotePayload(
  hunk: ParsedGitHunk,
  options: BuildHunkQuoteOptions = {},
): HunkQuoteChipPayload {
  const maxChars = Math.min(
    HUNK_QUOTE_MAX_CHARS,
    Math.max(160, Math.floor(options.maxChars ?? HUNK_QUOTE_MAX_CHARS)),
  );
  const chipLabel = hunk.citation || formatHunkCitation(hunk.path, hunk.citeStartLine, hunk.citeEndLine);
  const rawBody = [hunk.header, ...hunk.bodyLines].join('\n');
  const redacted = redactSensitiveText(rawBody);

  const headingLabel = hunk.heading ? ` (${hunk.heading.slice(0, 80)})` : '';
  const lead = options.locale === 'en'
    ? `Reference diff hunk \`${chipLabel}\`${headingLabel}:`
    : `引用变更片段 \`${chipLabel}\`${headingLabel}：`;
  const fenceOpen = '\n```diff\n';
  const fenceClose = '\n```';
  const overhead = lead.length + fenceOpen.length + fenceClose.length;
  const snippetBudget = Math.max(64, maxChars - overhead);

  const bounded = safeTruncatePreservingRedaction(redacted.text, snippetBudget);
  const promptText = `${lead}${fenceOpen}${bounded.text}${fenceClose}`;

  return {
    kind: 'git-hunk',
    chipLabel,
    filePath: hunk.path,
    startLine: hunk.citeStartLine,
    endLine: hunk.citeEndLine,
    header: hunk.header,
    snippet: bounded.text,
    promptText,
    truncated: bounded.truncated,
    redactionCount: redacted.redactionCount,
  };
}
