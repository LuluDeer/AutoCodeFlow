// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1210 > 900、SideBySideDiffCard@L795 函数体 552 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Zero-dependency Unified / Side-by-Side Markdown Diff Card (inspired by R8 + R10).
 *
 * Features:
 *  - Pure `isDiffBlock(lang)`, `parseUnifiedDiff(text)`, and `extractPatchedCode(parsed)`
 *  - Unified | Split (Side-by-Side) keyboard-accessible toggle with ArrowLeft/ArrowRight
 *  - Collapsible hunks with hidden-line summary pills
 *  - Dual line-number gutters, `+N / -M` pill badges, and subtle change-ratio meter
 *  - 1-click Copy Patch & Copy Patched Code (clean post-patch code without +/- prefixes)
 *  - Wrap toggle and graceful fallback surface on malformed or non-diff input
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import {
  CheckOutlined,
  ColumnWidthOutlined,
  CopyOutlined,
  DownOutlined,
  FileTextOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  SnippetsOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';
import { groupDigits } from '../../utils/number-format';
import { message } from '../../utils/toast';
import './diff-and-empty-wave58.css';

export type DiffViewMode = 'unified' | 'split';
export type DiffLineKind = 'add' | 'remove' | 'context' | 'meta';
export type DiffFileChangeType = 'added' | 'deleted' | 'modified' | 'renamed';

export interface DiffLine {
  kind: DiffLineKind;
  prefix: '+' | '-' | ' ' | '';
  content: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface DiffSplitCell {
  lineNumber: number | null;
  content: string;
  kind: 'add' | 'remove' | 'context' | 'empty';
}

export interface DiffSplitRow {
  type: 'pair' | 'meta';
  metaText?: string;
  left: DiffSplitCell | null;
  right: DiffSplitCell | null;
}

export interface DiffHunk {
  id: string;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  sectionHeading?: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  splitRows: DiffSplitRow[];
}

export interface DiffFile {
  id: string;
  oldPath: string;
  newPath: string;
  displayPath: string;
  changeType: DiffFileChangeType;
  isBinary: boolean;
  additions: number;
  deletions: number;
  metaLines: string[];
  hunks: DiffHunk[];
}

export interface DiffStats {
  additions: number;
  deletions: number;
  filesCount: number;
}

export interface ParsedUnifiedDiff {
  files: DiffFile[];
  stats: DiffStats;
  isMalformed: boolean;
  fallbackReason?: 'empty' | 'no_diff_markers' | 'invalid_hunk';
  rawText: string;
}

const DIFF_LANGS = new Set(['diff', 'patch', 'udiff']);
const DIFF_GIT_RE = /^diff --git\s+(?:a\/|")?(.+?)"?\s+(?:b\/|")?(.+?)"?$/;
const HUNK_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(?:\s*(.*))?$/;
const INLINE_DIFF_MAX_LEN = 600;

// eslint-disable-next-line react-refresh/only-export-components
export function isDiffBlock(lang: string): boolean {
  return DIFF_LANGS.has(lang.trim().toLowerCase());
}

function cleanHeaderPath(raw: string): string {
  const firstToken = raw.trim().split('\t')[0]?.trim() ?? '';
  const unquoted =
    firstToken.startsWith('"') && firstToken.endsWith('"') && firstToken.length >= 2
      ? firstToken.slice(1, -1)
      : firstToken;
  if (unquoted === '/dev/null') return unquoted;
  return unquoted.replace(/^[ab]\//, '');
}

function isFileMetaLine(line: string): boolean {
  return (
    line.startsWith('index ') ||
    line.startsWith('new file mode') ||
    line.startsWith('deleted file mode') ||
    line.startsWith('old mode') ||
    line.startsWith('new mode') ||
    line.startsWith('similarity index') ||
    line.startsWith('dissimilarity index') ||
    line.startsWith('rename from ') ||
    line.startsWith('rename to ') ||
    line.startsWith('copy from ') ||
    line.startsWith('copy to ') ||
    line.startsWith('Binary files ')
  );
}

function buildSplitRows(lines: DiffLine[]): DiffSplitRow[] {
  const rows: DiffSplitRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.kind === 'meta') {
      rows.push({
        type: 'meta',
        metaText: line.content,
        left: null,
        right: null,
      });
      i += 1;
      continue;
    }

    if (line.kind === 'context') {
      rows.push({
        type: 'pair',
        left: { lineNumber: line.oldLine, content: line.content, kind: 'context' },
        right: { lineNumber: line.newLine, content: line.content, kind: 'context' },
      });
      i += 1;
      continue;
    }

    const removes: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === 'remove') {
      removes.push(lines[i]);
      i += 1;
    }
    while (i < lines.length && lines[i].kind === 'add') {
      adds.push(lines[i]);
      i += 1;
    }

    const maxLen = Math.max(removes.length, adds.length);
    for (let k = 0; k < maxLen; k += 1) {
      const rem = removes[k];
      const add = adds[k];
      rows.push({
        type: 'pair',
        left: rem
          ? { lineNumber: rem.oldLine, content: rem.content, kind: 'remove' }
          : { lineNumber: null, content: '', kind: 'empty' },
        right: add
          ? { lineNumber: add.newLine, content: add.content, kind: 'add' }
          : { lineNumber: null, content: '', kind: 'empty' },
      });
    }
  }

  return rows;
}

function resolveChangeType(oldPath: string, newPath: string, metaLines: string[]): DiffFileChangeType {
  if (oldPath === '/dev/null' || metaLines.some((m) => m.startsWith('new file mode'))) {
    return 'added';
  }
  if (newPath === '/dev/null' || metaLines.some((m) => m.startsWith('deleted file mode'))) {
    return 'deleted';
  }
  if (
    metaLines.some((m) => m.startsWith('rename from ')) ||
    (oldPath && newPath && oldPath !== newPath)
  ) {
    return 'renamed';
  }
  return 'modified';
}

/**
 * Pure zero-dependency parser for Unified Diff / Patch text.
 * Supports multi-file `diff --git`, standard `---`/`+++`/`@@ -a,b +c,d @@` hunks,
 * hunkless bare `+`/`-` patches, and graceful fallback on malformed inputs.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function parseUnifiedDiff(text: string, fallbackFileName = ''): ParsedUnifiedDiff {
  const safeText = typeof text === 'string' ? text : '';
  const normalized = safeText.replace(/\r\n?/g, '\n');

  if (!normalized.trim()) {
    return {
      files: [],
      stats: { additions: 0, deletions: 0, filesCount: 0 },
      isMalformed: true,
      fallbackReason: 'empty',
      rawText: safeText,
    };
  }

  const rawLines = normalized.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  interface MutableHunk {
    header: string;
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    sectionHeading?: string;
    additions: number;
    deletions: number;
    lines: DiffLine[];
    implicit: boolean;
  }

  interface MutableFile {
    oldPath: string;
    newPath: string;
    isBinary: boolean;
    metaLines: string[];
    hunks: MutableHunk[];
  }

  const mutableFiles: MutableFile[] = [];
  let currentFile: MutableFile | null = null;
  let currentHunk: MutableHunk | null = null;
  let oldLineNum = 1;
  let newLineNum = 1;
  let oldRemaining = 0;
  let newRemaining = 0;
  let inExplicitHunk = false;
  let expectingPlusHeader = false;
  let hasDiffSignal = false;
  let sawMalformedHunk = false;

  const ensureFile = (): MutableFile => {
    if (!currentFile) {
      currentFile = {
        oldPath: fallbackFileName,
        newPath: fallbackFileName,
        isBinary: false,
        metaLines: [],
        hunks: [],
      };
      mutableFiles.push(currentFile);
    }
    return currentFile;
  };

  const ensureImplicitHunk = (): MutableHunk => {
    const file = ensureFile();
    if (!currentHunk) {
      oldLineNum = 1;
      newLineNum = 1;
      currentHunk = {
        header: '@@ -1 +1 @@',
        oldStart: 1,
        oldCount: 0,
        newStart: 1,
        newCount: 0,
        additions: 0,
        deletions: 0,
        lines: [],
        implicit: true,
      };
      file.hunks.push(currentHunk);
    }
    return currentHunk;
  };

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const nextLine = i + 1 < rawLines.length ? rawLines[i + 1] : '';

    // 1. `diff --git a/... b/...`
    const gitMatch = DIFF_GIT_RE.exec(line);
    if (gitMatch) {
      hasDiffSignal = true;
      currentFile = {
        oldPath: cleanHeaderPath(gitMatch[1]),
        newPath: cleanHeaderPath(gitMatch[2]),
        isBinary: false,
        metaLines: [line],
        hunks: [],
      };
      mutableFiles.push(currentFile);
      currentHunk = null;
      inExplicitHunk = false;
      expectingPlusHeader = false;
      oldRemaining = 0;
      newRemaining = 0;
      continue;
    }

    // 2. `--- oldPath` file header (disambiguated from removed `--foo` lines inside active hunks)
    const hunkExhausted = !inExplicitHunk || (oldRemaining <= 0 && newRemaining <= 0);
    if (line.startsWith('--- ') && (hunkExhausted || nextLine.startsWith('+++ '))) {
      hasDiffSignal = true;
      if (currentFile && currentFile.hunks.length > 0) {
        currentFile = null;
      }
      const file = ensureFile();
      file.oldPath = cleanHeaderPath(line.slice(4));
      file.metaLines.push(line);
      currentHunk = null;
      inExplicitHunk = false;
      expectingPlusHeader = true;
      oldRemaining = 0;
      newRemaining = 0;
      continue;
    }

    // 3. `+++ newPath` file header
    if (line.startsWith('+++ ') && (expectingPlusHeader || !inExplicitHunk)) {
      hasDiffSignal = true;
      const file = ensureFile();
      file.newPath = cleanHeaderPath(line.slice(4));
      file.metaLines.push(line);
      expectingPlusHeader = false;
      continue;
    }

    expectingPlusHeader = false;

    // 4. `@@ -a,b +c,d @@ section` hunk header
    if (line.startsWith('@@')) {
      const hunkMatch = HUNK_RE.exec(line);
      if (hunkMatch) {
        hasDiffSignal = true;
        const file = ensureFile();
        const oldStart = Number(hunkMatch[1]);
        const oldCount = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : oldStart === 0 ? 0 : 1;
        const newStart = Number(hunkMatch[3]);
        const newCount = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : newStart === 0 ? 0 : 1;
        const sectionHeading = hunkMatch[5]?.trim() || undefined;

        oldLineNum = oldStart;
        newLineNum = newStart;
        oldRemaining = oldCount;
        newRemaining = newCount;
        inExplicitHunk = true;

        currentHunk = {
          header: line,
          oldStart,
          oldCount,
          newStart,
          newCount,
          sectionHeading,
          additions: 0,
          deletions: 0,
          lines: [],
          implicit: false,
        };
        file.hunks.push(currentHunk);
        continue;
      }
      sawMalformedHunk = true;
      if (!inExplicitHunk) {
        continue;
      }
    }

    // 5. File metadata outside hunks
    if (!inExplicitHunk && isFileMetaLine(line)) {
      hasDiffSignal = true;
      const file = ensureFile();
      file.metaLines.push(line);
      if (line.startsWith('Binary files ')) {
        file.isBinary = true;
      } else if (line.startsWith('rename from ')) {
        file.oldPath = cleanHeaderPath(line.slice('rename from '.length));
      } else if (line.startsWith('rename to ')) {
        file.newPath = cleanHeaderPath(line.slice('rename to '.length));
      }
      continue;
    }

    // 6. `\ No newline at end of file`
    if (line.startsWith('\\ No newline at end of file')) {
      hasDiffSignal = true;
      const hunk = ensureImplicitHunk();
      hunk.lines.push({
        kind: 'meta',
        prefix: '',
        content: line,
        oldLine: null,
        newLine: null,
      });
      continue;
    }

    // 7. Added line (`+`)
    if (line.startsWith('+') && (inExplicitHunk || !line.startsWith('+++'))) {
      hasDiffSignal = true;
      const hunk = ensureImplicitHunk();
      hunk.additions += 1;
      if (hunk.implicit) hunk.newCount += 1;
      hunk.lines.push({
        kind: 'add',
        prefix: '+',
        content: line.slice(1),
        oldLine: null,
        newLine: newLineNum,
      });
      newLineNum += 1;
      if (newRemaining > 0) newRemaining -= 1;
      continue;
    }

    // 8. Removed line (`-`)
    if (line.startsWith('-') && (inExplicitHunk || !line.startsWith('---'))) {
      hasDiffSignal = true;
      const hunk = ensureImplicitHunk();
      hunk.deletions += 1;
      if (hunk.implicit) hunk.oldCount += 1;
      hunk.lines.push({
        kind: 'remove',
        prefix: '-',
        content: line.slice(1),
        oldLine: oldLineNum,
        newLine: null,
      });
      oldLineNum += 1;
      if (oldRemaining > 0) oldRemaining -= 1;
      continue;
    }

    // 9. Context line
    const hunk = ensureImplicitHunk();
    const content = line.startsWith(' ') ? line.slice(1) : line;
    if (hunk.implicit) {
      hunk.oldCount += 1;
      hunk.newCount += 1;
    }
    hunk.lines.push({
      kind: 'context',
      prefix: ' ',
      content,
      oldLine: oldLineNum,
      newLine: newLineNum,
    });
    oldLineNum += 1;
    newLineNum += 1;
    if (oldRemaining > 0) oldRemaining -= 1;
    if (newRemaining > 0) newRemaining -= 1;
  }

  if (!hasDiffSignal) {
    return {
      files: [],
      stats: { additions: 0, deletions: 0, filesCount: 0 },
      isMalformed: true,
      fallbackReason: sawMalformedHunk ? 'invalid_hunk' : 'no_diff_markers',
      rawText: safeText,
    };
  }

  let totalAdditions = 0;
  let totalDeletions = 0;

  const files: DiffFile[] = mutableFiles.map((file, fileIdx) => {
    let fileAdditions = 0;
    let fileDeletions = 0;

    const hunks: DiffHunk[] = file.hunks.map((hunk, hunkIdx) => {
      fileAdditions += hunk.additions;
      fileDeletions += hunk.deletions;
      const header = hunk.implicit
        ? `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`
        : hunk.header;
      return {
        id: `diff-f${fileIdx}-h${hunkIdx}`,
        header,
        oldStart: hunk.oldStart,
        oldCount: hunk.oldCount,
        newStart: hunk.newStart,
        newCount: hunk.newCount,
        sectionHeading: hunk.sectionHeading,
        additions: hunk.additions,
        deletions: hunk.deletions,
        lines: hunk.lines,
        splitRows: buildSplitRows(hunk.lines),
      };
    });

    totalAdditions += fileAdditions;
    totalDeletions += fileDeletions;

    const displayPath =
      file.newPath && file.newPath !== '/dev/null'
        ? file.newPath
        : file.oldPath && file.oldPath !== '/dev/null'
          ? file.oldPath
          : fallbackFileName;

    return {
      id: `diff-file-${fileIdx}`,
      oldPath: file.oldPath,
      newPath: file.newPath,
      displayPath,
      changeType: resolveChangeType(file.oldPath, file.newPath, file.metaLines),
      isBinary: file.isBinary,
      additions: fileAdditions,
      deletions: fileDeletions,
      metaLines: file.metaLines,
      hunks,
    };
  });

  return {
    files,
    stats: {
      additions: totalAdditions,
      deletions: totalDeletions,
      filesCount: files.length,
    },
    isMalformed: false,
    rawText: safeText,
  };
}

/**
 * Reconstructs the clean "after" code from a parsed unified diff,
 * keeping context and added lines while stripping all `+`, `-`, ` `,
 * file header, and hunk markers.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function extractPatchedCode(parsed: ParsedUnifiedDiff): string {
  if (!parsed || parsed.isMalformed || parsed.files.length === 0) {
    return '';
  }

  const fileBlocks: string[] = [];
  for (const file of parsed.files) {
    if (file.isBinary || file.changeType === 'deleted') {
      continue;
    }
    const keptLines: string[] = [];
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.kind === 'add' || line.kind === 'context') {
          keptLines.push(line.content);
        }
      }
    }
    if (keptLines.length > 0) {
      fileBlocks.push(keptLines.join('\n'));
    }
  }

  return fileBlocks.join('\n\n');
}

interface InlineHighlightRange {
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
}

function computeInlineHighlight(oldText: string, newText: string): InlineHighlightRange | null {
  if (
    !oldText ||
    !newText ||
    oldText === newText ||
    oldText.length > INLINE_DIFF_MAX_LEN ||
    newText.length > INLINE_DIFF_MAX_LEN
  ) {
    return null;
  }

  let prefixLen = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (prefixLen < minLen && oldText.charCodeAt(prefixLen) === newText.charCodeAt(prefixLen)) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  const maxSuffix = minLen - prefixLen;
  while (
    suffixLen < maxSuffix &&
    oldText.charCodeAt(oldText.length - 1 - suffixLen) ===
      newText.charCodeAt(newText.length - 1 - suffixLen)
  ) {
    suffixLen += 1;
  }

  if (prefixLen === 0 && suffixLen === 0) {
    return null;
  }

  return {
    oldStart: prefixLen,
    oldEnd: oldText.length - suffixLen,
    newStart: prefixLen,
    newEnd: newText.length - suffixLen,
  };
}

function renderHighlightedLine(
  text: string,
  start: number,
  end: number,
  markClass: string,
): ReactNode {
  if (start >= end) return text;
  const before = text.slice(0, start);
  const changed = text.slice(start, end);
  const after = text.slice(end);
  return (
    <>
      {before}
      <mark className={markClass}>{changed}</mark>
      {after}
    </>
  );
}

function buildDiffMeter(additions: number, deletions: number): Array<'add' | 'del' | 'neutral'> {
  const total = additions + deletions;
  if (total === 0) return ['neutral', 'neutral', 'neutral', 'neutral', 'neutral'];
  const slots = 5;
  let addBlocks = Math.round((additions / total) * slots);
  let delBlocks = Math.round((deletions / total) * slots);
  if (additions > 0 && addBlocks === 0) addBlocks = 1;
  if (deletions > 0 && delBlocks === 0) delBlocks = 1;
  while (addBlocks + delBlocks > slots) {
    if (addBlocks >= delBlocks && addBlocks > 1) addBlocks -= 1;
    else if (delBlocks > 1) delBlocks -= 1;
    else break;
  }
  const result: Array<'add' | 'del' | 'neutral'> = [];
  for (let i = 0; i < addBlocks; i += 1) result.push('add');
  for (let i = 0; i < delBlocks; i += 1) result.push('del');
  while (result.length < slots) result.push('neutral');
  return result;
}

interface DiffCardCopy {
  toolbarAria: string;
  viewModeAria: string;
  unified: string;
  split: string;
  wrap: string;
  wrapAria: (wrapped: boolean) => string;
  copyPatch: string;
  copiedPatch: string;
  copyPatchSuccess: string;
  copyPatched: string;
  copiedPatched: string;
  copyPatchedSuccess: string;
  copyRaw: string;
  copiedRaw: string;
  copyFailed: string;
  filesBadge: (n: number) => string;
  fileStatus: Record<DiffFileChangeType, string>;
  binaryNotice: string;
  hunkToggleAria: (expanded: boolean, header: string) => string;
  hunkHiddenSummary: (lines: number, add: number, del: number) => string;
  malformedEmpty: string;
  malformedNotice: string;
  oldLineHeader: string;
  newLineHeader: string;
}

const EN_COPY: DiffCardCopy = {
  toolbarAria: 'Diff viewer controls',
  viewModeAria: 'Diff layout mode',
  unified: 'Unified',
  split: 'Split',
  wrap: 'Wrap',
  wrapAria: (wrapped) => (wrapped ? 'Disable soft wrap' : 'Enable soft wrap'),
  copyPatch: 'Copy Patch',
  copiedPatch: 'Copied Patch',
  copyPatchSuccess: 'Diff patch copied to clipboard',
  copyPatched: 'Copy Patched Code',
  copiedPatched: 'Copied Code',
  copyPatchedSuccess: 'Patched code copied to clipboard',
  copyRaw: 'Copy Raw',
  copiedRaw: 'Copied',
  copyFailed: 'Copy failed. Please check clipboard permissions.',
  filesBadge: (n) => (n === 1 ? '1 file' : `${groupDigits(n)} files`),
  fileStatus: {
    added: 'NEW',
    deleted: 'DEL',
    modified: 'MOD',
    renamed: 'REN',
  },
  binaryNotice: 'Binary file changed (inline text diff unavailable).',
  hunkToggleAria: (expanded, header) =>
    `${expanded ? 'Collapse' : 'Expand'} diff hunk ${header}`,
  hunkHiddenSummary: (lines, add, del) =>
    `${groupDigits(lines)} lines hidden (+${groupDigits(add)} / -${groupDigits(del)})`,
  malformedEmpty: 'Diff block is empty.',
  malformedNotice: 'Could not parse as unified diff; showing raw content instead.',
  oldLineHeader: 'Old line',
  newLineHeader: 'New line',
};

const ZH_COPY: DiffCardCopy = {
  toolbarAria: '差异对比工具栏',
  viewModeAria: '差异视图模式',
  unified: '单栏',
  split: '分栏',
  wrap: '换行',
  wrapAria: (wrapped) => (wrapped ? '关闭自动换行' : '开启自动换行'),
  copyPatch: '复制补丁',
  copiedPatch: '已复制补丁',
  copyPatchSuccess: '补丁原文已复制到剪贴板',
  copyPatched: '复制新代码',
  copiedPatched: '已复制代码',
  copyPatchedSuccess: '合并后代码已复制到剪贴板',
  copyRaw: '复制原文',
  copiedRaw: '已复制',
  copyFailed: '复制失败，请检查剪贴板权限',
  filesBadge: (n) => `${groupDigits(n)} 个文件`,
  fileStatus: {
    added: '新增',
    deleted: '删除',
    modified: '修改',
    renamed: '重命名',
  },
  binaryNotice: '二进制文件已变更（不支持文本行级对比）。',
  hunkToggleAria: (expanded, header) => `${expanded ? '折叠' : '展开'}变更块 ${header}`,
  hunkHiddenSummary: (lines, add, del) =>
    `已折叠 ${groupDigits(lines)} 行（+${groupDigits(add)} / -${groupDigits(del)}）`,
  malformedEmpty: 'Diff 代码块为空。',
  malformedNotice: '未能识别为标准 Unified Diff，已降级展示原始内容。',
  oldLineHeader: '旧行号',
  newLineHeader: '新行号',
};

export interface SideBySideDiffCardProps {
  /** Unified diff / patch text */
  text: string;
  /** Optional Markdown code fence language tag (default: 'diff') */
  lang?: string;
  /** Initial layout mode (default: 'unified') */
  defaultViewMode?: DiffViewMode;
  /** Initial soft-wrap setting (default: false) */
  defaultWrapped?: boolean;
  /** Optional fallback file path when patch omits ---/+++ headers */
  fileName?: string;
  /** Optional explicit locale override */
  locale?: 'zh' | 'en';
  /** Scroll container max height (default: 420) */
  maxHeight?: number | string;
  /** Compact spacing for embedded Markdown rendering */
  compact?: boolean;
  className?: string;
  testId?: string;
}

export function SideBySideDiffCard({
  text,
  lang = 'diff',
  defaultViewMode = 'unified',
  defaultWrapped = false,
  fileName = '',
  locale,
  maxHeight = 420,
  compact = false,
  className,
  testId = 'side-by-side-diff-card',
}: SideBySideDiffCardProps) {
  const { i18n } = useTranslation();
  const isEn = locale ? locale === 'en' : i18n.language.toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const parsed = useMemo(() => parseUnifiedDiff(text, fileName), [text, fileName]);
  const patchedCode = useMemo(() => extractPatchedCode(parsed), [parsed]);
  const meterBlocks = useMemo(
    () => buildDiffMeter(parsed.stats.additions, parsed.stats.deletions),
    [parsed.stats.additions, parsed.stats.deletions],
  );

  const [viewMode, setViewMode] = useState<DiffViewMode>(defaultViewMode);
  const [wrapped, setWrapped] = useState<boolean>(defaultWrapped);
  const [collapsedHunks, setCollapsedHunks] = useState<ReadonlySet<string>>(() => new Set());
  const [copiedState, setCopiedState] = useState<'patch' | 'patched' | 'raw' | null>(null);

  const timerRef = useRef<number | null>(null);
  const unifiedBtnRef = useRef<HTMLButtonElement | null>(null);
  const splitBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setCollapsedHunks(new Set());
  }, [text]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const flashCopied = useCallback((kind: 'patch' | 'patched' | 'raw') => {
    setCopiedState(kind);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopiedState(null), 1800);
  }, []);

  const handleCopyPatch = useCallback(async () => {
    const ok = await copyText(text);
    if (ok) {
      flashCopied(parsed.isMalformed ? 'raw' : 'patch');
      message.success(parsed.isMalformed ? copy.copiedRaw : copy.copyPatchSuccess);
    } else {
      message.error(copy.copyFailed);
    }
  }, [text, parsed.isMalformed, flashCopied, copy]);

  const handleCopyPatched = useCallback(async () => {
    if (!patchedCode) return;
    const ok = await copyText(patchedCode);
    if (ok) {
      flashCopied('patched');
      message.success(copy.copyPatchedSuccess);
    } else {
      message.error(copy.copyFailed);
    }
  }, [patchedCode, flashCopied, copy]);

  const handleToggleHunk = useCallback((hunkId: string) => {
    setCollapsedHunks((prev) => {
      const next = new Set(prev);
      if (next.has(hunkId)) next.delete(hunkId);
      else next.add(hunkId);
      return next;
    });
  }, []);

  const handleSegmentKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      setViewMode('split');
      splitBtnRef.current?.focus();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      setViewMode('unified');
      unifiedBtnRef.current?.focus();
    }
  }, []);

  const langLabel = (lang || 'diff').trim().toUpperCase() || 'DIFF';
  const codeWrapClass = wrapped ? 'acf-w58-diff-code--wrap' : 'acf-w58-diff-code--nowrap';
  const rootClassName = [
    'acf-w58-diff-card',
    compact ? 'acf-w58-diff-card--compact' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const primaryTitle =
    parsed.files.length === 1 && parsed.files[0].displayPath
      ? parsed.files[0].displayPath
      : parsed.files.length > 1
        ? copy.filesBadge(parsed.files.length)
        : '';

  if (parsed.isMalformed) {
    return (
      <section
        className={rootClassName}
        data-testid={testId}
        data-view-mode={viewMode}
        data-wrapped={wrapped ? 'true' : 'false'}
        data-malformed="true"
        aria-label={copy.toolbarAria}
      >
        <div className="acf-w58-diff-toolbar" role="toolbar" aria-label={copy.toolbarAria}>
          <div className="acf-w58-diff-toolbar-group">
            <span className="acf-w58-diff-lang-pill">{langLabel}</span>
            {fileName ? <span className="acf-w58-diff-title">{fileName}</span> : null}
          </div>
          <div className="acf-w58-diff-toolbar-group">
            <button
              type="button"
              className="acf-w58-action-btn"
              data-testid="diff-wrap-toggle"
              aria-pressed={wrapped}
              aria-label={copy.wrapAria(wrapped)}
              data-active={wrapped ? 'true' : 'false'}
              onClick={() => setWrapped((v) => !v)}
            >
              <MenuUnfoldOutlined aria-hidden="true" />
              <span>{copy.wrap}</span>
            </button>
            <button
              type="button"
              className="acf-w58-action-btn"
              data-testid="diff-copy-patch-btn"
              data-copied={copiedState === 'raw' ? 'true' : 'false'}
              disabled={!text}
              onClick={() => void handleCopyPatch()}
            >
              {copiedState === 'raw' ? (
                <CheckOutlined aria-hidden="true" />
              ) : (
                <CopyOutlined aria-hidden="true" />
              )}
              <span>{copiedState === 'raw' ? copy.copiedRaw : copy.copyRaw}</span>
            </button>
          </div>
        </div>

        <div className="acf-w58-diff-fallback-banner" data-testid="diff-malformed-fallback" role="note">
          <WarningOutlined aria-hidden="true" />
          <span>
            {parsed.fallbackReason === 'empty' ? copy.malformedEmpty : copy.malformedNotice}
          </span>
        </div>

        {text.trim().length > 0 ? (
          <div className="acf-w58-diff-scroll" style={{ maxHeight }}>
            <pre className={`acf-w58-diff-fallback-pre ${codeWrapClass}`}>{text}</pre>
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <section
      className={rootClassName}
      data-testid={testId}
      data-view-mode={viewMode}
      data-wrapped={wrapped ? 'true' : 'false'}
      data-malformed="false"
      data-files-count={String(parsed.stats.filesCount)}
      aria-label={copy.toolbarAria}
    >
      <div className="acf-w58-diff-toolbar" role="toolbar" aria-label={copy.toolbarAria}>
        <div className="acf-w58-diff-toolbar-group">
          <span className="acf-w58-diff-lang-pill">{langLabel}</span>
          {primaryTitle ? (
            <span className="acf-w58-diff-title" title={primaryTitle} data-testid="diff-primary-title">
              {primaryTitle}
            </span>
          ) : null}
          <span
            className="acf-w58-diff-stat-pill acf-w58-diff-stat-pill--add"
            data-testid="diff-stats-additions"
          >
            +{groupDigits(parsed.stats.additions)}
          </span>
          <span
            className="acf-w58-diff-stat-pill acf-w58-diff-stat-pill--del"
            data-testid="diff-stats-deletions"
          >
            -{groupDigits(parsed.stats.deletions)}
          </span>
          <span className="acf-w58-diff-meter" aria-hidden="true">
            {meterBlocks.map((kind, idx) => (
              <span
                key={idx}
                className={
                  kind === 'add'
                    ? 'acf-w58-diff-meter-block acf-w58-diff-meter-block--add'
                    : kind === 'del'
                      ? 'acf-w58-diff-meter-block acf-w58-diff-meter-block--del'
                      : 'acf-w58-diff-meter-block'
                }
              />
            ))}
          </span>
        </div>

        <div className="acf-w58-diff-toolbar-group">
          <div className="acf-w58-segmented" role="group" aria-label={copy.viewModeAria}>
            <button
              ref={unifiedBtnRef}
              type="button"
              className="acf-w58-segmented-btn"
              data-testid="diff-mode-unified"
              aria-pressed={viewMode === 'unified'}
              onClick={() => setViewMode('unified')}
              onKeyDown={handleSegmentKeyDown}
            >
              <MenuOutlined aria-hidden="true" />
              <span>{copy.unified}</span>
            </button>
            <button
              ref={splitBtnRef}
              type="button"
              className="acf-w58-segmented-btn"
              data-testid="diff-mode-split"
              aria-pressed={viewMode === 'split'}
              onClick={() => setViewMode('split')}
              onKeyDown={handleSegmentKeyDown}
            >
              <ColumnWidthOutlined aria-hidden="true" />
              <span>{copy.split}</span>
            </button>
          </div>

          <button
            type="button"
            className="acf-w58-action-btn"
            data-testid="diff-wrap-toggle"
            aria-pressed={wrapped}
            aria-label={copy.wrapAria(wrapped)}
            data-active={wrapped ? 'true' : 'false'}
            onClick={() => setWrapped((v) => !v)}
          >
            <MenuUnfoldOutlined aria-hidden="true" />
            <span>{copy.wrap}</span>
          </button>

          <button
            type="button"
            className="acf-w58-action-btn"
            data-testid="diff-copy-patch-btn"
            data-copied={copiedState === 'patch' ? 'true' : 'false'}
            onClick={() => void handleCopyPatch()}
          >
            {copiedState === 'patch' ? (
              <CheckOutlined aria-hidden="true" />
            ) : (
              <CopyOutlined aria-hidden="true" />
            )}
            <span>{copiedState === 'patch' ? copy.copiedPatch : copy.copyPatch}</span>
          </button>

          <button
            type="button"
            className="acf-w58-action-btn"
            data-testid="diff-copy-patched-btn"
            data-copied={copiedState === 'patched' ? 'true' : 'false'}
            disabled={!patchedCode}
            onClick={() => void handleCopyPatched()}
          >
            {copiedState === 'patched' ? (
              <CheckOutlined aria-hidden="true" />
            ) : (
              <SnippetsOutlined aria-hidden="true" />
            )}
            <span>{copiedState === 'patched' ? copy.copiedPatched : copy.copyPatched}</span>
          </button>
        </div>
      </div>

      <div className="acf-w58-diff-scroll" style={{ maxHeight }}>
        {parsed.files.map((file, fileIdx) => {
          const showFileHeader =
            parsed.files.length > 1 ||
            Boolean(file.displayPath) ||
            file.changeType !== 'modified';

          const pathDisplay =
            file.changeType === 'renamed' && file.oldPath && file.newPath && file.oldPath !== file.newPath
              ? `${file.oldPath} -> ${file.newPath}`
              : file.displayPath || copy.filesBadge(fileIdx + 1);

          return (
            <div key={file.id} className="acf-w58-diff-file" data-testid={`diff-file-${fileIdx}`}>
              {showFileHeader ? (
                <div className="acf-w58-diff-file-header">
                  <span className="acf-w58-diff-file-path">
                    <FileTextOutlined aria-hidden="true" />
                    <span className={`acf-w58-diff-file-tag acf-w58-diff-file-tag--${file.changeType}`}>
                      {copy.fileStatus[file.changeType]}
                    </span>
                    <span>{pathDisplay}</span>
                  </span>
                  <span className="acf-w58-diff-toolbar-group">
                    <span className="acf-w58-diff-stat-pill acf-w58-diff-stat-pill--add">
                      +{groupDigits(file.additions)}
                    </span>
                    <span className="acf-w58-diff-stat-pill acf-w58-diff-stat-pill--del">
                      -{groupDigits(file.deletions)}
                    </span>
                  </span>
                </div>
              ) : null}

              {file.isBinary ? (
                <div className="acf-w58-diff-binary-note" data-testid="diff-binary-note">
                  {copy.binaryNotice}
                </div>
              ) : (
                file.hunks.map((hunk) => {
                  const isCollapsed = collapsedHunks.has(hunk.id);
                  const panelId = `${uid}-${hunk.id}`;
                  const rangeMatch = hunk.header.match(/^(@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@)/);
                  const rangeLabel = rangeMatch ? rangeMatch[1] : hunk.header;

                  return (
                    <div
                      key={hunk.id}
                      className="acf-w58-diff-hunk"
                      data-testid={`diff-hunk-${hunk.id}`}
                      data-collapsed={isCollapsed ? 'true' : 'false'}
                    >
                      <button
                        type="button"
                        className="acf-w58-diff-hunk-bar"
                        data-testid={`diff-hunk-toggle-${hunk.id}`}
                        aria-expanded={!isCollapsed}
                        aria-controls={panelId}
                        aria-label={copy.hunkToggleAria(!isCollapsed, rangeLabel)}
                        onClick={() => handleToggleHunk(hunk.id)}
                      >
                        <span className="acf-w58-diff-hunk-left">
                          <span className="acf-w58-diff-hunk-chevron" aria-hidden="true">
                            <DownOutlined />
                          </span>
                          <span className="acf-w58-diff-hunk-range">{rangeLabel}</span>
                          {hunk.sectionHeading ? (
                            <span className="acf-w58-diff-hunk-heading">{hunk.sectionHeading}</span>
                          ) : null}
                        </span>
                        {isCollapsed ? (
                          <span
                            className="acf-w58-diff-hunk-summary"
                            data-testid={`diff-hunk-summary-${hunk.id}`}
                          >
                            {copy.hunkHiddenSummary(hunk.lines.length, hunk.additions, hunk.deletions)}
                          </span>
                        ) : null}
                      </button>

                      {!isCollapsed ? (
                        <div id={panelId}>
                          {viewMode === 'unified' ? (
                            <table
                              className="acf-w58-diff-table"
                              data-testid="diff-unified-table"
                              aria-label={file.displayPath || copy.toolbarAria}
                            >
                              <tbody>
                                {hunk.lines.map((line, lineIdx) => {
                                  if (line.kind === 'meta') {
                                    return (
                                      <tr
                                        key={lineIdx}
                                        className="acf-w58-diff-row--meta"
                                        data-diff-line="meta"
                                      >
                                        <td className="acf-w58-diff-gutter" colSpan={2} aria-hidden="true" />
                                        <td className="acf-w58-diff-code" colSpan={2}>
                                          {line.content}
                                        </td>
                                      </tr>
                                    );
                                  }

                                  const rowClass =
                                    line.kind === 'add'
                                      ? 'acf-w58-diff-row--add'
                                      : line.kind === 'remove'
                                        ? 'acf-w58-diff-row--remove'
                                        : '';

                                  return (
                                    <tr
                                      key={lineIdx}
                                      className={rowClass}
                                      data-diff-line={line.kind}
                                    >
                                      <td
                                        className="acf-w58-diff-gutter"
                                        data-gutter="old"
                                        aria-label={
                                          line.oldLine !== null
                                            ? `${copy.oldLineHeader} ${line.oldLine}`
                                            : undefined
                                        }
                                      >
                                        {line.oldLine ?? ''}
                                      </td>
                                      <td
                                        className="acf-w58-diff-gutter"
                                        data-gutter="new"
                                        aria-label={
                                          line.newLine !== null
                                            ? `${copy.newLineHeader} ${line.newLine}`
                                            : undefined
                                        }
                                      >
                                        {line.newLine ?? ''}
                                      </td>
                                      <td className="acf-w58-diff-sign" aria-hidden="true">
                                        {line.prefix}
                                      </td>
                                      <td className={`acf-w58-diff-code ${codeWrapClass}`}>
                                        {line.content}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          ) : (
                            <table
                              className="acf-w58-diff-table acf-w58-diff-table--split"
                              data-testid="diff-split-table"
                              aria-label={file.displayPath || copy.toolbarAria}
                            >
                              <colgroup>
                                <col style={{ width: '42px' }} />
                                <col style={{ width: '18px' }} />
                                <col />
                                <col style={{ width: '42px' }} />
                                <col style={{ width: '18px' }} />
                                <col />
                              </colgroup>
                              <tbody>
                                {hunk.splitRows.map((row, rowIdx) => {
                                  if (row.type === 'meta') {
                                    return (
                                      <tr
                                        key={rowIdx}
                                        className="acf-w58-diff-row--meta"
                                        data-diff-line="meta"
                                      >
                                        <td className="acf-w58-diff-code" colSpan={6}>
                                          {row.metaText}
                                        </td>
                                      </tr>
                                    );
                                  }

                                  const left = row.left!;
                                  const right = row.right!;
                                  const inline =
                                    left.kind === 'remove' && right.kind === 'add'
                                      ? computeInlineHighlight(left.content, right.content)
                                      : null;

                                  const leftKindClass =
                                    left.kind === 'remove'
                                      ? 'acf-w58-diff-cell--remove'
                                      : left.kind === 'empty'
                                        ? 'acf-w58-diff-cell--empty'
                                        : '';
                                  const rightKindClass =
                                    right.kind === 'add'
                                      ? 'acf-w58-diff-cell--add'
                                      : right.kind === 'empty'
                                        ? 'acf-w58-diff-cell--empty'
                                        : '';

                                  return (
                                    <tr key={rowIdx} data-diff-split-row="true">
                                      <td
                                        className={`acf-w58-diff-gutter ${leftKindClass}`}
                                        data-gutter="old"
                                      >
                                        {left.lineNumber ?? ''}
                                      </td>
                                      <td
                                        className={`acf-w58-diff-sign ${leftKindClass}`}
                                        aria-hidden="true"
                                      >
                                        {left.kind === 'remove' ? '-' : ''}
                                      </td>
                                      <td
                                        className={`acf-w58-diff-code acf-w58-diff-split-divider ${codeWrapClass} ${leftKindClass}`}
                                        data-diff-cell={left.kind}
                                      >
                                        {inline
                                          ? renderHighlightedLine(
                                              left.content,
                                              inline.oldStart,
                                              inline.oldEnd,
                                              'acf-w58-diff-inline-del',
                                            )
                                          : left.content}
                                      </td>

                                      <td
                                        className={`acf-w58-diff-gutter ${rightKindClass}`}
                                        data-gutter="new"
                                      >
                                        {right.lineNumber ?? ''}
                                      </td>
                                      <td
                                        className={`acf-w58-diff-sign ${rightKindClass}`}
                                        aria-hidden="true"
                                      >
                                        {right.kind === 'add' ? '+' : ''}
                                      </td>
                                      <td
                                        className={`acf-w58-diff-code ${codeWrapClass} ${rightKindClass}`}
                                        data-diff-cell={right.kind}
                                      >
                                        {inline
                                          ? renderHighlightedLine(
                                              right.content,
                                              inline.newStart,
                                              inline.newEnd,
                                              'acf-w58-diff-inline-add',
                                            )
                                          : right.content}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default SideBySideDiffCard;
