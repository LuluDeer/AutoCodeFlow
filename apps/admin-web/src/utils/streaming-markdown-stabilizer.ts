/**
 * Wave 57 FE-7 — Streaming Markdown Stabilizer (from `R8` + `R10`).
 *
 * O(n) linear pre-pass applied to live SSE Markdown deltas before feeding
 * `parseMarkdown()` / `MarkdownView`. Eliminates layout flicker and raw syntax
 * flashing mid-token without mutating already-completed Markdown syntax:
 *
 *   1. Closes unclosed fenced code blocks (`` ``` `` / `~~~`, honoring fence
 *      character and exact length >= 3) without altering code inside fences.
 *   2. Balances dangling inline code backticks (`` ` `` / `` `` ``) outside
 *      fenced blocks.
 *   3. Balances dangling inline emphasis (`**`, `__`, `*`, `_`, `~~`) across
 *      paragraph blocks (preserving completed multi-line bold/italic), honoring
 *      partial closing markers (`**bold*`), list markers (`* item`), horizontal
 *      rules (`***`), intraword snake_case identifiers, and trailing spaces.
 *   4. Masks trailing half-typed links / images (`[label](https://...`,
 *      `[label](`, `![alt](https://...`) down to readable plain label text so
 *      partial URLs never flash as raw brackets or broken auto-links, while
 *      leaving completed links `[label](url)` and citations `[1]` untouched.
 */

export interface StreamingMarkdownInspection {
  readonly stabilized: string;
  readonly hasUnclosedFence: boolean;
  readonly hasUnclosedInlineCode: boolean;
  readonly hasUnclosedEmphasis: boolean;
  readonly hasIncompleteLink: boolean;
}

interface OpenFence {
  readonly char: '`' | '~';
  readonly len: number;
}

type EmphasisMarker = '**' | '__' | '*' | '_' | '~~';

interface DelimiterEntry {
  readonly marker: EmphasisMarker;
  readonly outIndex: number;
}

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})([^\n]*)$/;
const HR_LINE_RE = /^[ \t]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const HEADING_RE = /^[ \t]{0,3}#{1,6}[ \t]+/;
const LIST_MARKER_RE = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+)/;
const BLOCKQUOTE_PREFIX_RE = /^([ \t]*>[ \t]?)/;
const BLANK_LINE_RE = /^[ \t]*$/;

function isWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) // a-z
  );
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isFenceClosingLine(line: string, fence: OpenFence): boolean {
  let i = 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
  if (i > 3) return false;
  let count = 0;
  while (i < line.length && line[i] === fence.char) {
    count++;
    i++;
  }
  if (count < fence.len) return false;
  while (i < line.length) {
    if (line[i] !== ' ' && line[i] !== '\t') return false;
    i++;
  }
  return true;
}

/** Finds an exact-length backtick run (not part of a longer run) starting at `from` within the same line. */
function findMatchingBacktickRun(
  text: string,
  from: number,
  len: number,
  stopAtNewline: boolean,
): number {
  let i = from;
  while (i < text.length) {
    const ch = text[i];
    if (stopAtNewline && ch === '\n') return -1;
    if (ch === '`') {
      let run = 1;
      while (i + run < text.length && text[i + run] === '`') run++;
      if (run === len) return i;
      i += run;
      continue;
    }
    i++;
  }
  return -1;
}

/**
 * Masks any incomplete trailing `[label](url...` or `![alt](url...` link
 * outside inline code spans on a single non-fenced line.
 *
 * Completed `[label](url)` links and `[1]` citations are never modified.
 */
function maskIncompleteLinksOnLine(line: string): { text: string; masked: boolean } {
  if (!line.includes('](')) {
    return { text: line, masked: false };
  }

  const out: string[] = [];
  let i = 0;
  let masked = false;

  while (i < line.length) {
    const ch = line[i];

    // Preserve escaped characters verbatim.
    if (ch === '\\' && i + 1 < line.length) {
      out.push(line.slice(i, i + 2));
      i += 2;
      continue;
    }

    // Preserve inline code spans verbatim (do not mask link-like text inside code).
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < line.length && line[i + tickLen] === '`') {
        tickLen++;
      }
      const closeIdx = findMatchingBacktickRun(line, i + tickLen, tickLen, true);
      if (closeIdx !== -1) {
        out.push(line.slice(i, closeIdx + tickLen));
        i = closeIdx + tickLen;
        continue;
      }
      out.push(line.slice(i));
      break;
    }

    // Potential image `![alt](...` or link `[label](...`.
    const isImage = ch === '!' && line[i + 1] === '[';
    const isLink = ch === '[';
    if (isImage || isLink) {
      const openBracket = isImage ? i + 1 : i;
      let j = openBracket + 1;
      let bracketDepth = 1;
      while (j < line.length && bracketDepth > 0) {
        const inner = line[j];
        if (inner === '\\' && j + 1 < line.length) {
          j += 2;
          continue;
        }
        if (inner === '`') {
          let tLen = 1;
          while (j + tLen < line.length && line[j + tLen] === '`') tLen++;
          const tClose = findMatchingBacktickRun(line, j + tLen, tLen, true);
          if (tClose !== -1) {
            j = tClose + tLen;
            continue;
          }
          break;
        }
        if (inner === '[') bracketDepth++;
        else if (inner === ']') bracketDepth--;
        j++;
      }

      if (bracketDepth === 0 && j < line.length && line[j] === '(') {
        const label = line.slice(openBracket + 1, j - 1);
        let k = j + 1;
        let parenDepth = 1;
        while (k < line.length && parenDepth > 0) {
          const urlCh = line[k];
          if (urlCh === '\\' && k + 1 < line.length) {
            k += 2;
            continue;
          }
          if (urlCh === '(') parenDepth++;
          else if (urlCh === ')') parenDepth--;
          k++;
        }

        if (parenDepth === 0) {
          out.push(line.slice(i, k));
          i = k;
          continue;
        }

        // Unclosed `[label](...` reaching EOL: mask raw URL syntax down to readable label.
        masked = true;
        if (label.length > 0) {
          out.push(label);
        }
        i = k;
        continue;
      }
    }

    out.push(ch);
    i++;
  }

  return masked ? { text: out.join(''), masked: true } : { text: line, masked: false };
}

interface InlineStabilizeResult {
  readonly text: string;
  readonly closedCode: boolean;
  readonly closedEmphasis: boolean;
  readonly maskedLink: boolean;
}

function hasOpenMarker(stack: readonly DelimiterEntry[], marker: EmphasisMarker): boolean {
  for (let idx = stack.length - 1; idx >= 0; idx--) {
    if (stack[idx].marker === marker) return true;
  }
  return false;
}

function popMarker(stack: DelimiterEntry[], marker: EmphasisMarker): boolean {
  for (let idx = stack.length - 1; idx >= 0; idx--) {
    if (stack[idx].marker === marker) {
      stack.splice(idx, 1);
      return true;
    }
  }
  return false;
}

function hasNonWhitespaceAfter(out: readonly string[], startIndex: number): boolean {
  for (let idx = startIndex; idx < out.length; idx++) {
    const chunk = out[idx];
    if (chunk && !/^\s+$/.test(chunk)) return true;
  }
  return false;
}

function applyDelimiter(
  out: string[],
  stack: DelimiterEntry[],
  marker: EmphasisMarker,
  index: number,
  src: string,
  runLen: number,
): void {
  const prev = index > 0 ? src[index - 1] : undefined;
  const next = index + runLen < src.length ? src[index + runLen] : undefined;

  const canClose = !isWhitespace(prev) && (marker[0] !== '_' || !isWordChar(next));
  const canOpen =
    next !== undefined
      ? !isWhitespace(next) && (marker[0] !== '_' || !isWordChar(prev))
      : marker.length === 2;

  if (canClose && hasOpenMarker(stack, marker)) {
    popMarker(stack, marker);
    out.push(marker);
    return;
  }

  if (canOpen) {
    stack.push({ marker, outIndex: out.length });
    out.push(marker);
    return;
  }

  out.push(marker);
}

/**
 * Stabilizes an inline block (either a single block element like a heading/list
 * item or a contiguous multi-line paragraph):
 *  1) Masks trailing half-typed links per line
 *  2) Balances unclosed inline backtick spans per line
 *  3) Balances unclosed inline emphasis across the block without mutating
 *     completed multi-line emphasis.
 */
function stabilizeInlineBlock(blockText: string): InlineStabilizeResult {
  if (!blockText) {
    return { text: blockText, closedCode: false, closedEmphasis: false, maskedLink: false };
  }

  // Mask half-typed links line-by-line (Markdown URLs cannot span newlines).
  let maskedLink = false;
  let src: string;
  if (blockText.includes('](')) {
    const rawLines = blockText.split('\n');
    const maskedLines = rawLines.map((ln) => {
      const res = maskIncompleteLinksOnLine(ln);
      if (res.masked) maskedLink = true;
      return res.text;
    });
    src = maskedLink ? maskedLines.join('\n') : blockText;
  } else {
    src = blockText;
  }

  const out: string[] = [];
  const stack: DelimiterEntry[] = [];
  let closedCode = false;
  let closedEmphasis = false;
  let i = 0;

  while (i < src.length) {
    const ch = src[i];

    // Escaped character: emit verbatim.
    if (ch === '\\' && i + 1 < src.length) {
      out.push(src.slice(i, i + 2));
      i += 2;
      continue;
    }

    // Inline code backticks (cannot span newlines in parseInline).
    if (ch === '`') {
      let tickLen = 1;
      while (i + tickLen < src.length && src[i + tickLen] === '`') {
        tickLen++;
      }
      const closeIdx = findMatchingBacktickRun(src, i + tickLen, tickLen, true);
      if (closeIdx !== -1) {
        out.push(src.slice(i, closeIdx + tickLen));
        i = closeIdx + tickLen;
        continue;
      }

      // Unclosed inline backtick run extending to EOL (or end of block).
      let eol = src.indexOf('\n', i + tickLen);
      if (eol === -1) eol = src.length;
      const remainder = src.slice(i + tickLen, eol);
      closedCode = true;

      if (remainder.length === 0) {
        // Bare trailing opener (e.g. "Run `") — drop opener to avoid empty `` flash.
        i = eol;
        continue;
      }
      const trimmedTail = remainder.trimEnd();
      const trailingWs = remainder.slice(trimmedTail.length);
      if (trimmedTail.length === 0) {
        out.push(trailingWs);
        i = eol;
        continue;
      }
      const closer = '`'.repeat(tickLen);
      out.push(closer, trimmedTail, closer, trailingWs);
      i = eol;
      continue;
    }

    // Completed link `[label](url)` — skip past URL so underscores inside URLs don't disturb emphasis.
    if (ch === '[' || (ch === '!' && src[i + 1] === '[')) {
      const openBracket = ch === '!' ? i + 1 : i;
      let j = openBracket + 1;
      let bDepth = 1;
      while (j < src.length && bDepth > 0 && src[j] !== '\n') {
        if (src[j] === '\\' && j + 1 < src.length) {
          j += 2;
          continue;
        }
        if (src[j] === '[') bDepth++;
        else if (src[j] === ']') bDepth--;
        j++;
      }
      if (bDepth === 0 && src[j] === '(') {
        let k = j + 1;
        let pDepth = 1;
        while (k < src.length && pDepth > 0 && src[k] !== '\n') {
          if (src[k] === '\\' && k + 1 < src.length) {
            k += 2;
            continue;
          }
          if (src[k] === '(') pDepth++;
          else if (src[k] === ')') pDepth--;
          k++;
        }
        if (pDepth === 0) {
          out.push(src.slice(i, k));
          i = k;
          continue;
        }
      }
    }

    // Bare http(s) URL — skip past it so underscores inside URLs don't trigger emphasis.
    if ((ch === 'h' || ch === 'H') && /^https?:\/\//i.test(src.slice(i, i + 8))) {
      const prev = i > 0 ? src[i - 1] : undefined;
      if (!isWordChar(prev)) {
        let end = i;
        while (end < src.length && !isWhitespace(src[end])) end++;
        out.push(src.slice(i, end));
        i = end;
        continue;
      }
    }

    // Emphasis / strikethrough markers: `**`, `__`, `~~`, `*`, `_`.
    if (ch === '*' || ch === '_' || ch === '~') {
      let runLen = 1;
      while (i + runLen < src.length && src[i + runLen] === ch) {
        runLen++;
      }

      if (ch === '~') {
        if (runLen === 2) {
          applyDelimiter(out, stack, '~~', i, src, 2);
          i += 2;
          continue;
        }
        if (runLen === 1 && i + 1 === src.length && hasOpenMarker(stack, '~~')) {
          popMarker(stack, '~~');
          out.push('~~');
          closedEmphasis = true;
          i += 1;
          continue;
        }
        out.push(src.slice(i, i + runLen));
        i += runLen;
        continue;
      }

      // Intraword underscore protection: `foo_bar_baz` is never emphasis.
      const prev = i > 0 ? src[i - 1] : undefined;
      const next = i + runLen < src.length ? src[i + runLen] : undefined;
      if (ch === '_' && isWordChar(prev) && isWordChar(next)) {
        out.push(src.slice(i, i + runLen));
        i += runLen;
        continue;
      }

      // Partial closing double marker right at end of block: `**important*` -> `**important**`.
      if (runLen === 1 && i + 1 === src.length) {
        const dbl: EmphasisMarker = ch === '*' ? '**' : '__';
        const sgl: EmphasisMarker = ch === '*' ? '*' : '_';
        if (
          hasOpenMarker(stack, dbl) &&
          !hasOpenMarker(stack, sgl) &&
          !isWhitespace(prev)
        ) {
          popMarker(stack, dbl);
          out.push(dbl);
          closedEmphasis = true;
          i += 1;
          continue;
        }
      }

      if (runLen === 3) {
        const dbl: EmphasisMarker = ch === '*' ? '**' : '__';
        const sgl: EmphasisMarker = ch === '*' ? '*' : '_';
        if (hasOpenMarker(stack, sgl) && hasOpenMarker(stack, dbl)) {
          const top = stack[stack.length - 1]?.marker;
          if (top === sgl) {
            applyDelimiter(out, stack, sgl, i, src, 3);
            applyDelimiter(out, stack, dbl, i, src, 3);
          } else {
            applyDelimiter(out, stack, dbl, i, src, 3);
            applyDelimiter(out, stack, sgl, i, src, 3);
          }
        } else {
          applyDelimiter(out, stack, dbl, i, src, 3);
          applyDelimiter(out, stack, sgl, i, src, 3);
        }
        i += 3;
        continue;
      }

      if (runLen === 2) {
        const dbl: EmphasisMarker = ch === '*' ? '**' : '__';
        applyDelimiter(out, stack, dbl, i, src, 2);
        i += 2;
        continue;
      }

      if (runLen === 1) {
        const sgl: EmphasisMarker = ch === '*' ? '*' : '_';
        applyDelimiter(out, stack, sgl, i, src, 1);
        i += 1;
        continue;
      }

      out.push(src.slice(i, i + runLen));
      i += runLen;
      continue;
    }

    out.push(ch);
    i++;
  }

  if (stack.length > 0) {
    closedEmphasis = true;
    let trailingWhitespace = '';
    while (out.length > 0 && out[out.length - 1].length > 0 && /^\s+$/.test(out[out.length - 1])) {
      trailingWhitespace = out.pop()! + trailingWhitespace;
    }

    while (stack.length > 0) {
      const entry = stack.pop()!;
      if (!hasNonWhitespaceAfter(out, entry.outIndex + 1)) {
        out[entry.outIndex] = '';
      } else {
        out.push(entry.marker);
      }
    }

    if (trailingWhitespace.length > 0) {
      out.push(trailingWhitespace);
    }
  }

  return {
    text: closedCode || closedEmphasis || maskedLink ? out.join('') : blockText,
    closedCode,
    closedEmphasis,
    maskedLink,
  };
}

function stabilizeSingleStructuredLine(line: string): InlineStabilizeResult {
  if (!line || HR_LINE_RE.test(line)) {
    return { text: line, closedCode: false, closedEmphasis: false, maskedLink: false };
  }

  let prefix = '';
  let rest = line;
  while (true) {
    const bq = BLOCKQUOTE_PREFIX_RE.exec(rest);
    if (bq) {
      prefix += bq[1];
      rest = rest.slice(bq[1].length);
      continue;
    }
    break;
  }

  if (HR_LINE_RE.test(rest)) {
    return { text: line, closedCode: false, closedEmphasis: false, maskedLink: false };
  }

  const headingMatch = HEADING_RE.exec(rest);
  if (headingMatch) {
    prefix += headingMatch[0];
    rest = rest.slice(headingMatch[0].length);
  } else {
    const listMatch = LIST_MARKER_RE.exec(rest);
    if (listMatch) {
      prefix += listMatch[1];
      rest = rest.slice(listMatch[1].length);
    }
  }

  const stabilized = stabilizeInlineBlock(rest);
  return {
    text:
      stabilized.closedCode || stabilized.closedEmphasis || stabilized.maskedLink
        ? prefix + stabilized.text
        : line,
    closedCode: stabilized.closedCode,
    closedEmphasis: stabilized.closedEmphasis,
    maskedLink: stabilized.maskedLink,
  };
}

function isStandaloneLineBoundary(line: string): boolean {
  return (
    BLANK_LINE_RE.test(line) ||
    HR_LINE_RE.test(line) ||
    HEADING_RE.test(line) ||
    LIST_MARKER_RE.test(line) ||
    BLOCKQUOTE_PREFIX_RE.test(line)
  );
}

/**
 * Inspects and stabilizes a live streaming Markdown string in O(n) time.
 * Safe for completed Markdown: completed syntax is returned byte-for-byte unchanged.
 */
export function inspectStreamingMarkdownState(raw: string): StreamingMarkdownInspection {
  if (!raw) {
    return {
      stabilized: '',
      hasUnclosedFence: false,
      hasUnclosedInlineCode: false,
      hasUnclosedEmphasis: false,
      hasIncompleteLink: false,
    };
  }

  const normalized = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw;
  const lines = normalized.split('\n');
  const outSegments: string[] = [];

  let openFence: OpenFence | null = null;
  let hasUnclosedInlineCode = false;
  let hasUnclosedEmphasis = false;
  let hasIncompleteLink = false;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (openFence !== null) {
      outSegments.push(line);
      if (isFenceClosingLine(line, openFence)) {
        openFence = null;
      }
      i++;
      continue;
    }

    const fenceOpen = FENCE_OPEN_RE.exec(line);
    if (fenceOpen) {
      const marker = fenceOpen[1];
      const info = fenceOpen[2];
      // Backtick info strings cannot contain backticks in CommonMark (prevents inline ```code``` misdetection).
      if (!(marker[0] === '`' && info.includes('`'))) {
        openFence = {
          char: marker[0] as '`' | '~',
          len: marker.length,
        };
        outSegments.push(line);
        i++;
        continue;
      }
    }

    if (isStandaloneLineBoundary(line)) {
      if (BLANK_LINE_RE.test(line) || HR_LINE_RE.test(line)) {
        outSegments.push(line);
      } else {
        const res = stabilizeSingleStructuredLine(line);
        outSegments.push(res.text);
        if (res.closedCode) hasUnclosedInlineCode = true;
        if (res.closedEmphasis) hasUnclosedEmphasis = true;
        if (res.maskedLink) hasIncompleteLink = true;
      }
      i++;
      continue;
    }

    // Group contiguous plain paragraph lines so multi-line completed emphasis stays intact.
    const paraStart = i;
    while (i < lines.length) {
      const candidate = lines[i];
      if (isStandaloneLineBoundary(candidate)) break;
      const candFence = FENCE_OPEN_RE.exec(candidate);
      if (candFence && !(candFence[1][0] === '`' && candFence[2].includes('`'))) break;
      i++;
    }

    const paraText = lines.slice(paraStart, i).join('\n');
    const res = stabilizeInlineBlock(paraText);
    outSegments.push(res.text);
    if (res.closedCode) hasUnclosedInlineCode = true;
    if (res.closedEmphasis) hasUnclosedEmphasis = true;
    if (res.maskedLink) hasIncompleteLink = true;
  }

  const hasUnclosedFence = openFence !== null;
  let stabilized = outSegments.join('\n');

  if (openFence !== null) {
    const closer = openFence.char.repeat(openFence.len);
    stabilized = stabilized.endsWith('\n')
      ? `${stabilized}${closer}`
      : `${stabilized}\n${closer}`;
  }

  return {
    stabilized,
    hasUnclosedFence,
    hasUnclosedInlineCode,
    hasUnclosedEmphasis,
    hasIncompleteLink,
  };
}

/**
 * O(n) linear pre-pass stabilizer for live SSE Markdown rendering.
 *
 * Returns a flicker-free Markdown string suitable for passing directly into
 * `parseMarkdown()` / `<MarkdownView />` during streaming.
 */
export function stabilizeStreamingMarkdown(raw: string): string {
  return inspectStreamingMarkdownState(raw).stabilized;
}
