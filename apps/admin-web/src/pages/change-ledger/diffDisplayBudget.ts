/**
 * Display-only budget for change-ledger diff values.
 *
 * Long values are bounded before reaching the table so a single huge field
 * cannot blow up the page. Backend diff generation is untouched; this is
 * purely presentational and keeps unchanged values byte-identical.
 */

export const DIFF_DISPLAY_BUDGET = Object.freeze({
  maxLines: 4000,
  maxBytes: 2 * 1024 * 1024,
  longLineCodePoints: 400,
  headCodePoints: 280,
  tailCodePoints: 120,
});

export type DiffDisplayReason = 'none' | 'line' | 'bytes' | 'line+bytes';

export interface DiffDisplayBudget {
  maxLines: number;
  maxBytes: number;
  longLineCodePoints: number;
  headCodePoints: number;
  tailCodePoints: number;
}


export interface DiffDisplayResult {
  text: string;
  truncated: boolean;
  reason: DiffDisplayReason;
  omittedLines: number;
  omittedChars: number;
  omittedBytes: number;
}

const ELLIPSIS = '…';
const TAIL_MARKER = '\n…';
const encoder = new TextEncoder();

function byteLength(value: string): number {
  return encoder.encode(value).length;
}

/** Normalize CRLF line endings to LF; leave LF-only text untouched. */
export function normalizeDiffNewlines(value: string): string {
  return value.includes('\r\n') ? value.replace(/\r\n/g, '\n') : value;
}

/**
 * Keep head + tail of an over-long line, slicing on Unicode code points
 * so CJK glyphs and surrogate pairs are never split in half.
 */
export function truncateLongDiffLine(
 line: string,
 budget: Pick<
    DiffDisplayBudget,
   'longLineCodePoints' | 'headCodePoints' | 'tailCodePoints'
 > = DIFF_DISPLAY_BUDGET,
): { text: string; omitted: number } {
  const chars = Array.from(line);
  if (chars.length <= budget.longLineCodePoints) {
    return { text: line, omitted: 0 };
  }
  const head = chars.slice(0, budget.headCodePoints).join('');
  const tail = chars.slice(-budget.tailCodePoints).join('');
  return {
    text: `${head}${ELLIPSIS}${tail}`,
    omitted: chars.length - budget.longLineCodePoints,
  };
}

/**
 * Apply line count, total UTF-8 byte and per-line character budgets.
 * Both budgets can trigger independently; a compact trailing marker is
 * included inside the byte budget when anything is cut.
 */
export function applyDiffDisplayBudget(
 value: string,
  budget: DiffDisplayBudget = DIFF_DISPLAY_BUDGET,
): DiffDisplayResult {
  const normalized = normalizeDiffNewlines(value);
  const originalBytes = byteLength(normalized);
  const allLines = normalized.split('\n');
  const lineBudgetTriggered = allLines.length > budget.maxLines;
  const truncatedLines = lineBudgetTriggered
    ? allLines.slice(0, budget.maxLines)
    : allLines;
  const omittedLines = allLines.length - truncatedLines.length;

  let omittedChars = 0;
  const boundedLines = truncatedLines.map((line) => {
    const result = truncateLongDiffLine(line, budget);
    omittedChars += result.omitted;
    return result.text;
  });

  const fullBodyBytes = byteLength(boundedLines.join('\n'));
  const willCutTail = omittedLines > 0 || fullBodyBytes > budget.maxBytes;
  const markerBytes = willCutTail ? byteLength(TAIL_MARKER) : 0;
  const keptLines = boundedLines;
  let omittedByBytes = 0;
  let body = keptLines.join('\n');
  while (byteLength(body) + markerBytes > budget.maxBytes && keptLines.length > 0) {
    keptLines.pop();
    omittedByBytes += 1;
    body = keptLines.join('\n');
  }
  const bytesTriggered = omittedByBytes > 0;
  const truncated = lineBudgetTriggered || bytesTriggered || omittedChars > 0;

  const output = willCutTail ? `${body}${TAIL_MARKER}` : body;
  const reason: DiffDisplayReason =
    lineBudgetTriggered && bytesTriggered
      ? 'line+bytes'
      : lineBudgetTriggered
        ? 'line'
        : bytesTriggered
          ? 'bytes'
          : 'none';

  return {
    text: output,
    truncated,
    reason,
    omittedLines: omittedLines + omittedByBytes,
    omittedChars,
    omittedBytes: Math.max(0, originalBytes - byteLength(output)),
  };
}
