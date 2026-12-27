/**
 * OSC 133 Shell Command-Block Parser & Bounded Ring Index (Main Process).
 *
 * Parses FinalTerm / shell-integration OSC 133 semantic prompt markers across
 * arbitrary chunked PTY / child_process streams (supporting both BEL `\x07` and
 * ST `\x1b\\` terminators, as well as optional semicolon-delimited parameters):
 *  - `OSC 133 ; A` -> Prompt start
 *  - `OSC 133 ; B` -> Command input start (end of prompt)
 *  - `OSC 133 ; C` -> Command execution / output start
 *  - `OSC 133 ; D [; exitCode [; ...]]` -> Command completion with exit code
 *
 * Security & resource invariants:
 *  - Pure TypeScript, zero external / Electron / DOM dependencies.
 *  - Bounded ring buffer (max 100 blocks by default) with monotonic `seq`.
 *  - Live per-block rolling accumulator bounded in memory; stored `command`,
 *    `outputPreview`, and `formatBlockForAgentPrompt(block)` are locally
 *    redacted and strictly bounded `<= 4096` UTF-8 bytes.
 *  - Single-pass character-code state machine handles escape sequences split
 *    across arbitrary stream chunk boundaries without ReDoS or control-regex lint issues.
 */

export type TerminalCommandBlockStatus = 'running' | 'ok' | 'failed';
export type TerminalBlockLocale = 'zh' | 'en';

export interface TerminalCommandBlock {
  /** Stable unique block identifier (`<sessionId>:blk-<seq>` or `blk-<seq>`). */
  id: string;
  /** Monotonically increasing 1-based block sequence number (never resets on eviction). */
  seq: number;
  /** Locally redacted, ANSI-stripped command text captured between `B` and `C`. */
  command: string;
  /** Locally redacted, ANSI-stripped output preview strictly bounded `<= 4096` UTF-8 bytes. */
  outputPreview: string;
  /** Parsed shell exit code from `133;D;<exitCode>`, or `null` while running / omitted. */
  exitCode: number | null;
  /** Epoch milliseconds when execution (`133;C`) began. */
  startedAt: number;
  /** Epoch milliseconds when completion (`133;D`) arrived, or `null` while running. */
  finishedAt: number | null;
  /** Elapsed milliseconds (`finishedAt - startedAt`), or `null` while running. */
  durationMs: number | null;
  /** Execution lifecycle status. */
  status: TerminalCommandBlockStatus;
  /** Count of locally redacted credential matches across command and output preview. */
  redactionCount: number;
  /** Whether the stored output preview was truncated to fit the 4 KiB UTF-8 cap. */
  outputTruncated: boolean;
}

export interface TerminalBlockIndexOptions {
  /** Optional session identifier used as prefix in generated block IDs. */
  sessionId?: string;
  /** Maximum retained blocks in the ring buffer (default & upper bound: 100). */
  maxBlocks?: number;
  /** Maximum UTF-8 bytes stored in `outputPreview` per block (default & upper bound: 4096). */
  maxOutputBytes?: number;
  /** Optional clock provider (defaults to `Date.now`) for deterministic testing. */
  now?: () => number;
}

export interface TerminalBlockFeedResult {
  /** Blocks newly started during this chunk (`133;C`). */
  createdBlocks: TerminalCommandBlock[];
  /** Blocks completed during this chunk (`133;D` or implicit close). */
  completedBlocks: TerminalCommandBlock[];
  /** Currently running block after processing this chunk, or `null`. */
  activeBlock: TerminalCommandBlock | null;
}

export interface FormatTerminalBlockOptions {
  locale?: TerminalBlockLocale;
  /** Optional terminal tab label included in prompt header. */
  tabLabel?: string;
  /** Hard UTF-8 byte cap for returned prompt text (clamped to `[256, 4096]`, default 4096). */
  maxBytes?: number;
}

export interface TerminalBlockAgentPayload {
  kind: 'terminal-block';
  blockId: string;
  seq: number;
  exitCode: number | null;
  status: TerminalCommandBlockStatus;
  chipLabel: string;
  promptText: string;
  bytes: number;
  truncated: boolean;
  redactionCount: number;
}

export const TERMINAL_BLOCK_MAX_RING_SIZE = 100;
export const TERMINAL_BLOCK_MAX_OUTPUT_BYTES = 4 * 1024;
export const TERMINAL_BLOCK_PROMPT_MAX_BYTES = 4 * 1024;
export const TERMINAL_BLOCK_REDACTED_PLACEHOLDER = '[REDACTED]';

const MAX_COMMAND_CHARS = 1024;
const MAX_LIVE_OUTPUT_RAW_CHARS = 16 * 1024;
const MAX_OSC_PAYLOAD_CHARS = 2048;
const MAX_CSI_PAYLOAD_CHARS = 128;

// ASCII control character code constants (avoids control-char regex lint violations).
const CODE_BEL = 0x07;
const CODE_BS = 0x08;
const CODE_TAB = 0x09;
const CODE_LF = 0x0a;
const CODE_CR = 0x0d;
const CODE_ESC = 0x1b;
const CODE_DEL = 0x7f;
const CODE_LBRACKET = 0x5b; // '['
const CODE_RBRACKET = 0x5d; // ']'
const CODE_BACKSLASH = 0x5c; // '\\'

// ── UTF-8 Byte Length & Boundary-Safe Truncation ──────────────────────────────

/** Computes exact UTF-8 byte length without requiring Node `Buffer`. */
export function utf8ByteLength(text: string): number {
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

function clampByteBudget(raw: number | undefined, upper: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return upper;
  return Math.min(upper, Math.max(256, Math.floor(raw)));
}

/**
 * Truncates `text` from the end so `utf8ByteLength(out) <= maxBytes`,
 * never splitting UTF-16 surrogate pairs or `[REDACTED]` markers.
 */
function truncateUtf8Head(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean; bytes: number } {
  const initialBytes = utf8ByteLength(text);
  if (initialBytes <= maxBytes) {
    return { text, truncated: false, bytes: initialBytes };
  }
  const suffix = '\n…';
  const suffixBytes = utf8ByteLength(suffix);
  const budget = Math.max(0, maxBytes - suffixBytes);

  let used = 0;
  let cut = 0;
  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    let step = 1;
    let charBytes = 1;
    if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        step = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else {
      charBytes = 3;
    }
    if (used + charBytes > budget) break;
    used += charBytes;
    i += step;
    cut = i;
  }

  const markerStart = text.lastIndexOf(TERMINAL_BLOCK_REDACTED_PLACEHOLDER, cut);
  if (
    markerStart !== -1
    && markerStart + TERMINAL_BLOCK_REDACTED_PLACEHOLDER.length > cut
  ) {
    cut = markerStart;
  }

  const out = `${text.slice(0, cut).trimEnd()}${suffix}`;
  return { text: out, truncated: true, bytes: utf8ByteLength(out) };
}

/**
 * Truncates `text` from the start (keeping the newest tail where CLI errors usually sit)
 * so `utf8ByteLength(out) <= maxBytes`, never splitting surrogate pairs or `[REDACTED]`.
 */
function truncateUtf8Tail(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean; bytes: number } {
  const initialBytes = utf8ByteLength(text);
  if (initialBytes <= maxBytes) {
    return { text, truncated: false, bytes: initialBytes };
  }
  const prefix = '…\n';
  const prefixBytes = utf8ByteLength(prefix);
  const budget = Math.max(0, maxBytes - prefixBytes);

  let used = 0;
  let start = text.length;
  for (let i = text.length - 1; i >= 0; ) {
    const code = text.charCodeAt(i);
    let step = 1;
    let charBytes = 1;
    if (code >= 0xdc00 && code <= 0xdfff && i - 1 >= 0) {
      const prev = text.charCodeAt(i - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) {
        step = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else {
      charBytes = 3;
    }
    if (used + charBytes > budget) break;
    used += charBytes;
    i -= step;
    start = i + 1;
  }

  const nextNewline = text.indexOf('\n', start);
  if (nextNewline !== -1 && nextNewline - start < (text.length - start) * 0.35) {
    start = nextNewline + 1;
  }

  const markerStart = text.lastIndexOf(TERMINAL_BLOCK_REDACTED_PLACEHOLDER, start);
  if (
    markerStart !== -1
    && markerStart < start
    && markerStart + TERMINAL_BLOCK_REDACTED_PLACEHOLDER.length > start
  ) {
    start = markerStart + TERMINAL_BLOCK_REDACTED_PLACEHOLDER.length;
  }

  const out = `${prefix}${text.slice(start).trimStart()}`;
  return { text: out, truncated: true, bytes: utf8ByteLength(out) };
}

// ── Local Secret Redaction (Zero-Dep, Idempotent) ─────────────────────────────

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const URL_USERINFO_RE =
  /(\b(?:https?|postgres(?:ql)?|mysql|mariadb|redis(?:s)?|mongodb(?:\+srv)?|amqp(?:s)?|sftp|ftp|mssql|ldap(?:s)?):\/\/)([^\s:@/"'`<>]+:[^\s@/"'`<>]+)(@)/gi;

const BEARER_TOKEN_RE = /(\bBearer[ \t]+)([A-Za-z0-9._~+/=-]{8,})/gi;

const JWT_TOKEN_RE =
  /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;

const ACF_TOKEN_RE = /\bacf_[A-Za-z0-9_-]{6,}\b/g;

const SK_TOKEN_RE =
  /\bsk(?:-[A-Za-z0-9_-]{8,}|_(?:live|test)_[A-Za-z0-9_-]{8,})\b/g;

const VENDOR_TOKEN_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,})\b/g;

const SECRET_KEY_NAMES =
  '(?:x[_-]?api[_-]?key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|session[_-]?token|csrf[_-]?token|bearer[_-]?token|executor[_-]?token|client[_-]?secret|signing[_-]?secret|jwt[_-]?secret|private[_-]?key|pgpassword|db[_-]?pass(?:word)?|redis[_-]?pass(?:word)?|mysql[_-]?pass(?:word)?|password|passwd|pwd|secret[_-]?key|secret|token)';

const QUOTED_KV_SECRET_RE = new RegExp(
  `(["']?\\b${SECRET_KEY_NAMES}\\b["']?\\s*(?:(?<![=!<>])=(?!=)|:)\\s*)(["'])((?:\\\\.|(?!\\2)[^\\\\\\n]){1,256})\\2`,
  'gi',
);

const UNQUOTED_KV_SECRET_RE = new RegExp(
  `(\\b${SECRET_KEY_NAMES}\\b\\s*)((?<![=!<>])=(?!=)|:)(\\s*)(?!\\[REDACTED\\])([^\\s"',;&)}\\]\\n]{3,256})`,
  'gi',
);

const NON_SECRET_LITERALS = new Set([
  'null',
  'undefined',
  'true',
  'false',
  'none',
  'empty',
  'redacted',
  '[redacted]',
]);

const COLON_PROSE_WORDS = new Set([
  ...NON_SECRET_LITERALS,
  'required',
  'missing',
  'invalid',
  'expired',
  'failed',
  'mismatch',
  'rejected',
  'denied',
  'unexpected',
  'revoked',
  'malformed',
  'error',
  'ok',
  'enabled',
  'disabled',
  'string',
  'number',
  'boolean',
  'object',
  'unknown',
]);

function isPlaceholderLike(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (
    trimmed === TERMINAL_BLOCK_REDACTED_PLACEHOLDER
    || trimmed.startsWith(TERMINAL_BLOCK_REDACTED_PLACEHOLDER)
  ) {
    return true;
  }
  if (/^\*+$/.test(trimmed) || /^\.{3,}$/.test(trimmed)) return true;
  if (/^<[^>\s]{1,40}>$/.test(trimmed)) return true;
  if (/^\$\{[A-Za-z0-9_.-]{1,64}\}$/.test(trimmed)) return true;
  return false;
}

/** Locally redacts credentials & tokens from terminal text; idempotent. */
export function redactTerminalText(input: string): { text: string; redactionCount: number } {
  if (typeof input !== 'string' || input.length === 0) {
    return { text: '', redactionCount: 0 };
  }

  let redactionCount = 0;
  let text = input;

  text = text.replace(PEM_PRIVATE_KEY_RE, () => {
    redactionCount += 1;
    return TERMINAL_BLOCK_REDACTED_PLACEHOLDER;
  });

  text = text.replace(
    URL_USERINFO_RE,
    (match: string, scheme: string, creds: string, atSign: string) => {
      if (isPlaceholderLike(creds)) return match;
      redactionCount += 1;
      return `${scheme}${TERMINAL_BLOCK_REDACTED_PLACEHOLDER}${atSign}`;
    },
  );

  text = text.replace(
    BEARER_TOKEN_RE,
    (match: string, prefix: string, token: string) => {
      if (isPlaceholderLike(token)) return match;
      redactionCount += 1;
      return `${prefix}${TERMINAL_BLOCK_REDACTED_PLACEHOLDER}`;
    },
  );

  text = text.replace(JWT_TOKEN_RE, () => {
    redactionCount += 1;
    return TERMINAL_BLOCK_REDACTED_PLACEHOLDER;
  });

  text = text.replace(ACF_TOKEN_RE, () => {
    redactionCount += 1;
    return TERMINAL_BLOCK_REDACTED_PLACEHOLDER;
  });

  text = text.replace(SK_TOKEN_RE, () => {
    redactionCount += 1;
    return TERMINAL_BLOCK_REDACTED_PLACEHOLDER;
  });

  text = text.replace(VENDOR_TOKEN_RE, () => {
    redactionCount += 1;
    return TERMINAL_BLOCK_REDACTED_PLACEHOLDER;
  });

  text = text.replace(
    QUOTED_KV_SECRET_RE,
    (match: string, prefix: string, quote: string, value: string) => {
      if (isPlaceholderLike(value) || NON_SECRET_LITERALS.has(value.trim().toLowerCase())) {
        return match;
      }
      redactionCount += 1;
      return `${prefix}${quote}${TERMINAL_BLOCK_REDACTED_PLACEHOLDER}${quote}`;
    },
  );

  text = text.replace(
    UNQUOTED_KV_SECRET_RE,
    (match: string, keyPart: string, sep: string, space: string, value: string) => {
      const lower = value.toLowerCase();
      if (isPlaceholderLike(value)) return match;
      if (sep === ':' && COLON_PROSE_WORDS.has(lower)) return match;
      if (NON_SECRET_LITERALS.has(lower)) return match;
      redactionCount += 1;
      return `${keyPart}${sep}${space}${TERMINAL_BLOCK_REDACTED_PLACEHOLDER}`;
    },
  );

  return { text, redactionCount };
}

/** Strips ANSI OSC / CSI / single-ESC sequences and NUL/control bytes via single-pass scan. */
export function stripAnsiSequences(input: string): string {
  if (typeof input !== 'string' || input.length === 0) return '';
  let out = '';
  let i = 0;
  while (i < input.length) {
    const code = input.charCodeAt(i);
    if (code === CODE_ESC) {
      if (i + 1 >= input.length) break;
      const next = input.charCodeAt(i + 1);
      if (next === CODE_RBRACKET) {
        // OSC: skip until BEL or ST (\x1b\\)
        i += 2;
        while (i < input.length) {
          const c = input.charCodeAt(i);
          if (c === CODE_BEL) {
            i += 1;
            break;
          }
          if (c === CODE_ESC && i + 1 < input.length && input.charCodeAt(i + 1) === CODE_BACKSLASH) {
            i += 2;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (next === CODE_LBRACKET) {
        // CSI: skip until final byte 0x40..0x7e
        i += 2;
        while (i < input.length) {
          const c = input.charCodeAt(i);
          i += 1;
          if (c >= 0x40 && c <= 0x7e) break;
        }
        continue;
      }
      // Single-byte ESC sequence
      i += 2;
      continue;
    }
    if (code === CODE_CR) {
      if (i + 1 < input.length && input.charCodeAt(i + 1) === CODE_LF) {
        i += 2;
      } else {
        i += 1;
      }
      out += '\n';
      continue;
    }
    if (code === CODE_LF || code === CODE_TAB || code >= 0x20) {
      if (code !== CODE_DEL) {
        out += input[i];
      }
    }
    i += 1;
  }
  return out;
}

// ── OSC 133 Stream Parser & Bounded Ring Index ───────────────────────────────

type EscapeState = 'text' | 'esc' | 'osc' | 'osc_esc' | 'csi';
type SemanticPhase = 'idle' | 'prompt' | 'command' | 'output';

interface InternalBlockRecord {
  id: string;
  seq: number;
  command: string;
  commandRedactions: number;
  rawOutputTail: string;
  rawOutputDropped: boolean;
  outputPreview: string;
  outputRedactions: number;
  outputTruncated: boolean;
  exitCode: number | null;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  status: TerminalCommandBlockStatus;
}

function toPublicBlock(rec: InternalBlockRecord): TerminalCommandBlock {
  return {
    id: rec.id,
    seq: rec.seq,
    command: rec.command,
    outputPreview: rec.outputPreview,
    exitCode: rec.exitCode,
    startedAt: rec.startedAt,
    finishedAt: rec.finishedAt,
    durationMs: rec.durationMs,
    status: rec.status,
    redactionCount: rec.commandRedactions + rec.outputRedactions,
    outputTruncated: rec.outputTruncated,
  };
}

function parseOsc133ExitCode(parts: readonly string[]): number | null {
  if (parts.length < 3) return null;
  const raw = parts[2].trim();
  if (/^-?\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return null;
}

export class TerminalBlockIndex {
  private readonly sessionId: string;
  private readonly maxBlocks: number;
  private readonly maxOutputBytes: number;
  private readonly now: () => number;

  private seqCounter = 0;
  private blocks: InternalBlockRecord[] = [];
  private activeRecord: InternalBlockRecord | null = null;

  // Incremental escape & semantic parser state (survives arbitrary chunk boundaries).
  private escapeState: EscapeState = 'text';
  private oscBuffer = '';
  private oscOverflow = false;
  private csiLen = 0;
  private pendingCr = false;

  private phase: SemanticPhase = 'idle';
  private commandBuffer = '';

  constructor(options: TerminalBlockIndexOptions = {}) {
    this.sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
    const requestedMax = typeof options.maxBlocks === 'number' && Number.isFinite(options.maxBlocks)
      ? Math.floor(options.maxBlocks)
      : TERMINAL_BLOCK_MAX_RING_SIZE;
    this.maxBlocks = Math.min(TERMINAL_BLOCK_MAX_RING_SIZE, Math.max(1, requestedMax));
    this.maxOutputBytes = clampByteBudget(options.maxOutputBytes, TERMINAL_BLOCK_MAX_OUTPUT_BYTES);
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
  }

  /** Number of retained blocks currently stored in the ring buffer. */
  get size(): number {
    return this.blocks.length;
  }

  /** Resets all stored blocks and incremental parser state (monotonic `seq` keeps advancing if desired, or resets on clear). */
  clear(): void {
    this.blocks = [];
    this.activeRecord = null;
    this.escapeState = 'text';
    this.oscBuffer = '';
    this.oscOverflow = false;
    this.csiLen = 0;
    this.pendingCr = false;
    this.phase = 'idle';
    this.commandBuffer = '';
  }

  /** Feeds a raw terminal output chunk (may split OSC/CSI sequences at any byte/char boundary). */
  feed(chunk: string): TerminalBlockFeedResult {
    const created: InternalBlockRecord[] = [];
    const completed: InternalBlockRecord[] = [];

    if (typeof chunk !== 'string' || chunk.length === 0) {
      return {
        createdBlocks: [],
        completedBlocks: [],
        activeBlock: this.activeRecord ? toPublicBlock(this.activeRecord) : null,
      };
    }

    let textRun = '';
    const flushTextRun = (): void => {
      if (!textRun) return;
      this.consumeVisibleText(textRun);
      textRun = '';
    };

    for (let i = 0; i < chunk.length; i += 1) {
      const ch = chunk[i];
      const code = chunk.charCodeAt(i);

      if (this.escapeState === 'text') {
        if (this.pendingCr) {
          this.pendingCr = false;
          if (code === CODE_LF) {
            // Already emitted '\n' for the preceding '\r'.
            continue;
          }
        }
        if (code === CODE_ESC) {
          flushTextRun();
          this.escapeState = 'esc';
          continue;
        }
        if (code === CODE_CR) {
          textRun += '\n';
          this.pendingCr = true;
          continue;
        }
        if (code === CODE_BS || code === CODE_DEL) {
          if (this.phase === 'command') {
            flushTextRun();
            if (this.commandBuffer.length > 0) {
              this.commandBuffer = this.commandBuffer.slice(0, -1);
            }
          }
          continue;
        }
        if (code === CODE_LF || code === CODE_TAB || code >= 0x20) {
          textRun += ch;
        }
        continue;
      }

      if (this.escapeState === 'esc') {
        if (code === CODE_RBRACKET) {
          this.escapeState = 'osc';
          this.oscBuffer = '';
          this.oscOverflow = false;
          continue;
        }
        if (code === CODE_LBRACKET) {
          this.escapeState = 'csi';
          this.csiLen = 0;
          continue;
        }
        // Single-character ESC sequence (e.g., ESC =, ESC >, ESC c, ESC M)
        if (code >= 0x30 && code <= 0x7e) {
          this.escapeState = 'text';
          continue;
        }
        // Unrecognized/interrupted ESC -> return to text and reprocess current char
        this.escapeState = 'text';
        i -= 1;
        continue;
      }

      if (this.escapeState === 'osc') {
        if (code === CODE_BEL) {
          const payload = this.oscOverflow ? '' : this.oscBuffer;
          this.oscBuffer = '';
          this.oscOverflow = false;
          this.escapeState = 'text';
          if (payload) {
            this.handleOscPayload(payload, created, completed);
          }
          continue;
        }
        if (code === CODE_ESC) {
          this.escapeState = 'osc_esc';
          continue;
        }
        if (!this.oscOverflow) {
          if (this.oscBuffer.length < MAX_OSC_PAYLOAD_CHARS) {
            this.oscBuffer += ch;
          } else {
            this.oscOverflow = true;
            this.oscBuffer = '';
          }
        }
        continue;
      }

      if (this.escapeState === 'osc_esc') {
        if (code === CODE_BACKSLASH) {
          // ST (\x1b\\) terminator
          const payload = this.oscOverflow ? '' : this.oscBuffer;
          this.oscBuffer = '';
          this.oscOverflow = false;
          this.escapeState = 'text';
          if (payload) {
            this.handleOscPayload(payload, created, completed);
          }
          continue;
        }
        // Abandoned OSC followed by another ESC sequence
        this.oscBuffer = '';
        this.oscOverflow = false;
        if (code === CODE_RBRACKET) {
          this.escapeState = 'osc';
          continue;
        }
        if (code === CODE_LBRACKET) {
          this.escapeState = 'csi';
          this.csiLen = 0;
          continue;
        }
        this.escapeState = 'text';
        continue;
      }

      // CSI state: consume until final byte 0x40..0x7e (or bounded safety limit)
      this.csiLen += 1;
      if ((code >= 0x40 && code <= 0x7e) || this.csiLen >= MAX_CSI_PAYLOAD_CHARS) {
        this.escapeState = 'text';
        this.csiLen = 0;
      }
    }

    flushTextRun();
    if (this.activeRecord) {
      this.refreshOutputPreview(this.activeRecord);
    }

    return {
      createdBlocks: created.map(toPublicBlock),
      completedBlocks: completed.map(toPublicBlock),
      activeBlock: this.activeRecord ? toPublicBlock(this.activeRecord) : null,
    };
  }

  /** Returns immutable snapshots of all retained blocks (oldest to newest). */
  getBlocks(): readonly TerminalCommandBlock[] {
    return this.blocks.map(toPublicBlock);
  }

  /** Finds a retained block by ID. */
  getBlockById(id: string): TerminalCommandBlock | null {
    if (!id) return null;
    for (let i = this.blocks.length - 1; i >= 0; i -= 1) {
      if (this.blocks[i].id === id) return toPublicBlock(this.blocks[i]);
    }
    return null;
  }

  /** Returns the currently executing block, or `null`. */
  getActiveBlock(): TerminalCommandBlock | null {
    return this.activeRecord ? toPublicBlock(this.activeRecord) : null;
  }

  /** Returns the newest block in the ring buffer (running or finished), or `null`. */
  getLatestBlock(): TerminalCommandBlock | null {
    if (this.blocks.length === 0) return null;
    return toPublicBlock(this.blocks[this.blocks.length - 1]);
  }

  /** Returns the most recent block with `status === 'failed'`, or `null`. */
  getLastFailedBlock(): TerminalCommandBlock | null {
    for (let i = this.blocks.length - 1; i >= 0; i -= 1) {
      if (this.blocks[i].status === 'failed') {
        return toPublicBlock(this.blocks[i]);
      }
    }
    return null;
  }

  private consumeVisibleText(text: string): void {
    if (this.phase === 'command') {
      if (this.commandBuffer.length < MAX_COMMAND_CHARS) {
        const remaining = MAX_COMMAND_CHARS - this.commandBuffer.length;
        this.commandBuffer += text.slice(0, remaining);
      }
      return;
    }

    if (this.phase === 'output' && this.activeRecord) {
      const rec = this.activeRecord;
      const combined = rec.rawOutputTail + text;
      if (combined.length > MAX_LIVE_OUTPUT_RAW_CHARS) {
        rec.rawOutputTail = combined.slice(combined.length - MAX_LIVE_OUTPUT_RAW_CHARS);
        rec.rawOutputDropped = true;
      } else {
        rec.rawOutputTail = combined;
      }
    }
  }

  private handleOscPayload(
    payload: string,
    created: InternalBlockRecord[],
    completed: InternalBlockRecord[],
  ): void {
    if (!payload.startsWith('133;')) return;
    const parts = payload.split(';');
    const marker = (parts[1] ?? '').trim().toUpperCase();

    if (marker === 'A') {
      this.phase = 'prompt';
      this.commandBuffer = '';
      return;
    }

    if (marker === 'B') {
      this.phase = 'command';
      this.commandBuffer = '';
      return;
    }

    if (marker === 'C') {
      if (this.activeRecord) {
        this.finalizeRecord(this.activeRecord, null, completed);
        this.activeRecord = null;
      }
      const rec = this.startNewBlock(this.commandBuffer);
      this.commandBuffer = '';
      this.activeRecord = rec;
      this.phase = 'output';
      created.push(rec);
      return;
    }

    if (marker === 'D') {
      const exitCode = parseOsc133ExitCode(parts);
      if (this.activeRecord) {
        this.finalizeRecord(this.activeRecord, exitCode, completed);
        this.activeRecord = null;
      } else if (this.phase === 'command' && this.commandBuffer.trim().length > 0) {
        // Handle shells that emit B -> <cmd> -> D without an intermediate C marker.
        const rec = this.startNewBlock(this.commandBuffer);
        this.commandBuffer = '';
        created.push(rec);
        this.finalizeRecord(rec, exitCode, completed);
      }
      this.phase = 'idle';
    }
  }

  private startNewBlock(rawCommand: string): InternalBlockRecord {
    this.seqCounter += 1;
    const seq = this.seqCounter;
    const id = this.sessionId ? `${this.sessionId}:blk-${seq}` : `blk-${seq}`;
    const cleanedCommand = rawCommand.replace(/\s+/g, ' ').trim();
    const redactedCommand = redactTerminalText(cleanedCommand);
    const boundedCommand = truncateUtf8Head(redactedCommand.text, 512).text;

    const rec: InternalBlockRecord = {
      id,
      seq,
      command: boundedCommand,
      commandRedactions: redactedCommand.redactionCount,
      rawOutputTail: '',
      rawOutputDropped: false,
      outputPreview: '',
      outputRedactions: 0,
      outputTruncated: false,
      exitCode: null,
      startedAt: this.now(),
      finishedAt: null,
      durationMs: null,
      status: 'running',
    };

    this.blocks.push(rec);
    if (this.blocks.length > this.maxBlocks) {
      this.blocks.splice(0, this.blocks.length - this.maxBlocks);
    }
    return rec;
  }

  private finalizeRecord(
    rec: InternalBlockRecord,
    exitCode: number | null,
    completed: InternalBlockRecord[],
  ): void {
    const finishedAt = this.now();
    rec.exitCode = exitCode;
    rec.finishedAt = finishedAt;
    rec.durationMs = Math.max(0, finishedAt - rec.startedAt);
    rec.status = exitCode === null || exitCode === 0 ? 'ok' : 'failed';
    this.refreshOutputPreview(rec);
    completed.push(rec);
  }

  private refreshOutputPreview(rec: InternalBlockRecord): void {
    const trimmed = rec.rawOutputTail.replace(/^\n+/, '').replace(/\n+$/, '');
    if (!trimmed) {
      rec.outputPreview = '';
      rec.outputRedactions = 0;
      rec.outputTruncated = rec.rawOutputDropped;
      return;
    }
    const redacted = redactTerminalText(trimmed);
    const capped = truncateUtf8Tail(redacted.text, this.maxOutputBytes);
    rec.outputPreview = capped.text;
    rec.outputRedactions = redacted.redactionCount;
    rec.outputTruncated = rec.rawOutputDropped || capped.truncated;
  }
}

/** Factory helper for creating a bounded OSC 133 command-block index. */
export function createTerminalBlockIndex(
  options?: TerminalBlockIndexOptions,
): TerminalBlockIndex {
  return new TerminalBlockIndex(options);
}

/**
 * Returns the most recent failed `TerminalCommandBlock` from either a
 * `TerminalBlockIndex` instance or a plain array of blocks.
 */
export function getLastFailedBlock(
  source: TerminalBlockIndex | readonly TerminalCommandBlock[] | null | undefined,
): TerminalCommandBlock | null {
  if (!source) return null;
  if (source instanceof TerminalBlockIndex) {
    return source.getLastFailedBlock();
  }
  if (!Array.isArray(source)) return null;
  for (let i = source.length - 1; i >= 0; i -= 1) {
    const block = source[i];
    if (block && block.status === 'failed') {
      return block;
    }
  }
  return null;
}

function formatDurationBadge(durationMs: number | null): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return '';
  }
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `${(durationMs / 1000).toFixed(2)}s`;
}

function sanitizeInlineLabel(raw: string | undefined, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return stripAnsiSequences(raw).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Builds a structured, locally-redacted Agent payload for a `TerminalCommandBlock`
 * with `promptText` strictly bounded `<= 4096` UTF-8 bytes.
 */
export function buildTerminalBlockAgentPayload(
  block: TerminalCommandBlock,
  options: FormatTerminalBlockOptions = {},
): TerminalBlockAgentPayload {
  const locale: TerminalBlockLocale = options.locale === 'en' ? 'en' : 'zh';
  const maxBytes = clampByteBudget(options.maxBytes, TERMINAL_BLOCK_PROMPT_MAX_BYTES);
  const cleanTab = sanitizeInlineLabel(options.tabLabel, 40);

  // Defense-in-depth: always strip ANSI and redact even if caller passed a synthetic block.
  const cleanedCmd = stripAnsiSequences(block.command ?? '').replace(/\s+/g, ' ').trim();
  const redactedCmd = redactTerminalText(cleanedCmd);
  const safeCmd = truncateUtf8Head(redactedCmd.text, 512).text;

  const cleanedOut = stripAnsiSequences(block.outputPreview ?? '').trim();
  const redactedOut = redactTerminalText(cleanedOut);

  const totalRedactions = Math.max(
    typeof block.redactionCount === 'number' && Number.isFinite(block.redactionCount)
      ? block.redactionCount
      : 0,
    redactedCmd.redactionCount + redactedOut.redactionCount,
  );

  const statusTag = block.status === 'failed'
    ? (block.exitCode !== null ? `exit ${block.exitCode}` : 'failed')
    : block.status === 'running'
      ? 'running'
      : (block.exitCode !== null ? `exit ${block.exitCode}` : 'ok');
  const durationStr = formatDurationBadge(block.durationMs);
  const tabSuffix = cleanTab ? ` (${cleanTab})` : '';
  const chipLabel = `block#${block.seq} · ${statusTag}${durationStr ? ` · ${durationStr}` : ''}`;

  const redactionNote = totalRedactions > 0
    ? (locale === 'en'
      ? ` (${totalRedactions} sensitive ${totalRedactions === 1 ? 'item' : 'items'} locally redacted)`
      : `（已本地脱敏 ${totalRedactions} 处敏感信息）`)
    : '';

  const headerLine = locale === 'en'
    ? (block.status === 'failed'
      ? `Please diagnose failed terminal command \`${chipLabel}\`${tabSuffix}${redactionNote}:`
      : `Terminal command block \`${chipLabel}\`${tabSuffix}${redactionNote}:`)
    : (block.status === 'failed'
      ? `请帮我排查失败的终端命令块 \`${chipLabel}\`${tabSuffix}${redactionNote}：`
      : `引用终端命令块 \`${chipLabel}\`${tabSuffix}${redactionNote}：`);

  const cmdSection = safeCmd ? `\n$ ${safeCmd}` : '';
  const fenceOpen = '\n```text\n';
  const fenceClose = '\n```';

  let promptText: string;
  let truncated = Boolean(block.outputTruncated);

  if (redactedOut.text.length > 0) {
    const overhead = utf8ByteLength(`${headerLine}${cmdSection}${fenceOpen}${fenceClose}`);
    const bodyBudget = Math.max(16, maxBytes - overhead);
    const boundedBody = truncateUtf8Tail(redactedOut.text, bodyBudget);
    truncated = truncated || boundedBody.truncated;
    const candidate = `${headerLine}${cmdSection}${fenceOpen}${boundedBody.text}${fenceClose}`;
    if (utf8ByteLength(candidate) <= maxBytes) {
      promptText = candidate;
    } else {
      const hardCapped = truncateUtf8Head(candidate, maxBytes);
      promptText = hardCapped.text;
      truncated = true;
    }
  } else {
    const emptyNote = locale === 'en' ? '\n(no captured output)' : '\n（无捕获输出）';
    const candidate = `${headerLine}${cmdSection}${emptyNote}`;
    if (utf8ByteLength(candidate) <= maxBytes) {
      promptText = candidate;
    } else {
      const hardCapped = truncateUtf8Head(candidate, maxBytes);
      promptText = hardCapped.text;
      truncated = true;
    }
  }

  return {
    kind: 'terminal-block',
    blockId: block.id,
    seq: block.seq,
    exitCode: block.exitCode,
    status: block.status,
    chipLabel,
    promptText,
    bytes: utf8ByteLength(promptText),
    truncated,
    redactionCount: totalRedactions,
  };
}

/**
 * Formats a `TerminalCommandBlock` into a locally redacted Markdown prompt
 * strictly bounded `<= 4096` UTF-8 bytes for direct insertion into the Agent composer.
 */
export function formatBlockForAgentPrompt(
  block: TerminalCommandBlock,
  options: FormatTerminalBlockOptions = {},
): string {
  return buildTerminalBlockAgentPayload(block, options).promptText;
}
