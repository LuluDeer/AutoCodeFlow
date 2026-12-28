/**
 * Streaming, chunk-boundary-safe secret-value redaction filter for task output
 * and callback error messages.
 *
 * Design invariants:
 *  - Every secret value with length >= MIN_SECRET_REDACT_LENGTH (6) is scrubbed,
 *    together with its URL-encoded forms (RFC 3986, encodeURIComponent, '+' form
 *    encoding, and lowercase percent-hex), plus AUTOFLOW_CALLBACK_TOKEN.
 *  - Short values (< 6 chars) and whitespace-only strings are skipped to avoid
 *    corrupting ordinary log output.
 *  - Streaming writes hold back an overlap carry buffer of `maxSecretLen - 1`
 *    characters so secrets split across arbitrary chunk boundaries (including
 *    1-byte chunks) are never emitted unredacted before `flush()` drains the
 *    stream tail on close/timeout/error.
 *  - Zero buffering overhead when no secrets are registered for an execution.
 */

export const MIN_SECRET_REDACT_LENGTH = 6;
export const REDACTED_PLACEHOLDER = '[REDACTED]';

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function addSecretVariants(target: Set<string>, raw: string): void {
  if (raw.length < MIN_SECRET_REDACT_LENGTH || raw.trim().length === 0) {
    return;
  }
  target.add(raw);

  try {
    const uriComp = encodeURIComponent(raw);
    const variants = [
      uriComp,
      rfc3986Encode(raw),
      uriComp.replace(/%20/g, '+'),
    ];
    for (const encoded of variants) {
      if (encoded.length >= MIN_SECRET_REDACT_LENGTH && encoded !== raw) {
        target.add(encoded);
        const lowerHex = encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
        if (lowerHex !== encoded) {
          target.add(lowerHex);
        }
      }
    }
  } catch {
    // Lone surrogates can throw URIError in encodeURIComponent; raw value is still tracked.
  }
}

function extractLeafValues(
  secrets: Record<string, unknown> | null | undefined,
  target: Set<string>,
): void {
  if (!secrets || typeof secrets !== 'object') return;
  for (const value of Object.values(secrets)) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'string') {
      addSecretVariants(target, value);
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      addSecretVariants(target, String(value));
    }
  }
}

/**
 * Collect deduplicated secret needles (raw + URL-encoded variants), sorted
 * longest-first so regex alternation always consumes the longest match first.
 */
export function collectSecretNeedles(
  secrets?: Record<string, unknown> | null,
  extraValues?: Iterable<string | null | undefined>,
): string[] {
  const unique = new Set<string>();
  extractLeafValues(secrets, unique);
  if (extraValues) {
    for (const value of extraValues) {
      if (typeof value === 'string') {
        addSecretVariants(unique, value);
      }
    }
  }
  return Array.from(unique).sort((a, b) => b.length - a.length);
}

/**
 * Streaming secret redactor with a `maxSecretLen - 1` overlap carry buffer.
 * Use one instance per independent stream (stdout and stderr separately).
 */
export class SecretStreamRedactor {
  private readonly pattern: RegExp | null;
  private readonly carryLen: number;
  private pending = '';

  constructor(needles: readonly string[]) {
    const normalized = Array.from(
      new Set(
        needles.filter(
          (n) =>
            typeof n === 'string' &&
            n.length >= MIN_SECRET_REDACT_LENGTH &&
            n.trim().length > 0,
        ),
      ),
    ).sort((a, b) => b.length - a.length);

    if (normalized.length === 0) {
      this.pattern = null;
      this.carryLen = 0;
    } else {
      this.carryLen = normalized[0].length - 1;
      this.pattern = new RegExp(normalized.map(escapeRegExp).join('|'), 'g');
    }
  }

  get hasSecrets(): boolean {
    return this.pattern !== null;
  }

  get overlapLength(): number {
    return this.carryLen;
  }

  /**
   * Feed a decoded text chunk and return the safely-scrubbed prefix ready to
   * emit downstream. Up to `maxSecretLen - 1` trailing characters are held in
   * the overlap carry buffer until subsequent chunks or `flush()`.
   */
  write(chunk: string): string {
    if (!chunk) return '';
    if (!this.pattern) return chunk;

    const data = this.pending + chunk;
    if (data.length <= this.carryLen) {
      this.pending = data;
      return '';
    }

    // Any match starting strictly before `safeStart` satisfies
    // `index + maxSecretLen <= data.length`, so future chunks cannot alter
    // whether a needle (or a longer overlapping needle) matches at `index`.
    const safeStart = data.length - this.carryLen;
    let out = '';
    let pos = 0;

    this.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = this.pattern.exec(data)) !== null) {
      if (match.index >= safeStart) {
        break;
      }
      out += data.slice(pos, match.index) + REDACTED_PLACEHOLDER;
      pos = match.index + match[0].length;
    }
    this.pattern.lastIndex = 0;

    if (pos < safeStart) {
      out += data.slice(pos, safeStart);
      this.pending = data.slice(safeStart);
    } else {
      this.pending = data.slice(pos);
    }
    return out;
  }

  /**
   * Flush and scrub any characters remaining in the overlap carry buffer at
   * stream end (close, timeout, memory kill, or spawn error).
   */
  flush(): string {
    if (!this.pending) return '';
    const remaining = this.pending;
    this.pending = '';
    if (!this.pattern) return remaining;
    this.pattern.lastIndex = 0;
    const scrubbed = remaining.replace(this.pattern, () => REDACTED_PLACEHOLDER);
    this.pattern.lastIndex = 0;
    return scrubbed;
  }

  /** One-shot scrubbing for discrete strings such as callback errorMessage. */
  scrub(text: string): string {
    if (!text || !this.pattern) return text;
    this.pattern.lastIndex = 0;
    const scrubbed = text.replace(this.pattern, () => REDACTED_PLACEHOLDER);
    this.pattern.lastIndex = 0;
    return scrubbed;
  }
}

// ---------------------------------------------------------------------------
// Execution-scoped secret registry: bridges accept/prepare (which sees
// req.secrets and AUTOFLOW_CALLBACK_TOKEN) to runProcess and callback emission
// without changing TaskRunContext or introducing import cycles.
// ---------------------------------------------------------------------------

const executionSecretRegistry = new Map<string, string[]>();

export function registerExecutionSecrets(
  executionId: string,
  secrets?: Record<string, unknown> | null,
  extraValues?: string | null | Iterable<string | null | undefined>,
): void {
  if (!executionId) return;
  const normalizedExtra =
    typeof extraValues === 'string'
      ? [extraValues]
      : extraValues ?? undefined;
  const existing = executionSecretRegistry.get(executionId);
  const merged = new Set<string>(existing ?? []);
  for (const needle of collectSecretNeedles(secrets, normalizedExtra)) {
    merged.add(needle);
  }
  if (merged.size > 0) {
    executionSecretRegistry.set(
      executionId,
      Array.from(merged).sort((a, b) => b.length - a.length),
    );
  }
}

export function getExecutionSecretNeedles(executionId: string | undefined): readonly string[] {
  if (!executionId) return [];
  return executionSecretRegistry.get(executionId) ?? [];
}

export function clearExecutionSecrets(executionId: string): void {
  executionSecretRegistry.delete(executionId);
}

/**
 * Assemble all secret needles applicable to a running task process:
 *  1. Secrets registered for this executionId (req.secrets + callback token),
 *  2. AUTOFLOW_CALLBACK_TOKEN present in the child process env,
 *  3. Any explicit extra secret values supplied by the caller.
 */
export function collectExecutionSecretNeedles(
  executionId: string | undefined,
  env?: NodeJS.ProcessEnv,
  extraValues?: Iterable<string | null | undefined>,
): string[] {
  const unique = new Set<string>(getExecutionSecretNeedles(executionId));
  const extras: Array<string | null | undefined> = [];
  if (env && typeof env['AUTOFLOW_CALLBACK_TOKEN'] === 'string') {
    extras.push(env['AUTOFLOW_CALLBACK_TOKEN']);
  }
  if (extraValues) {
    for (const v of extraValues) {
      extras.push(v);
    }
  }
  for (const needle of collectSecretNeedles(undefined, extras)) {
    unique.add(needle);
  }
  return Array.from(unique).sort((a, b) => b.length - a.length);
}

/** Scrub any registered secrets for `executionId` out of a discrete string. */
export function scrubExecutionText(
  executionId: string | undefined,
  text: string | undefined,
): string | undefined {
  if (typeof text !== 'string' || !text || !executionId) return text;
  const needles = getExecutionSecretNeedles(executionId);
  if (needles.length === 0) return text;
  return new SecretStreamRedactor(needles).scrub(text);
}

/** Scrub any registered secrets for `executionId` out of a non-optional message string. */
export function scrubExecutionMessage(
  executionId: string | undefined,
  message: string,
): string {
  return scrubExecutionText(executionId, message) ?? message;
}
