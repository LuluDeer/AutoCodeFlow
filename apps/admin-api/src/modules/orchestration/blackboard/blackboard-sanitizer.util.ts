import { BadRequestException } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error";
import { RuntimeSecretScrubber } from "../../../common/utils/runtime-secret-scrubber.util";

/** Maximum UTF-8 byte size permitted for a blackboard entry `valueJson`. */
export const BLACKBOARD_VALUE_MAX_BYTES = 32 * 1024;
export const BLACKBOARD_KEY_MAX_LENGTH = 120;
export const BLACKBOARD_SUMMARY_MAX_LENGTH = 500;
export const BLACKBOARD_NODE_KEY_MAX_LENGTH = 120;

const MAX_SCRUB_DEPTH = 24;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Keys whose values are pure token-count telemetry rather than credentials.
 * Excluded from sensitive-key masking so metrics like `tokenCount` or
 * `total_tokens` stay readable.
 */
const BENIGN_TOKEN_COUNT_KEY_RE =
  /^(?:[a-z0-9]+[_-])*(?:tokens|token[_-]?count|prompt[_-]?tokens|completion[_-]?tokens|total[_-]?tokens|max[_-]?tokens)$|^(?:tokenCount|promptTokens|completionTokens|totalTokens|maxTokens)$/i;

/**
 * Keys whose string values should always be redacted and registered with the
 * runtime secret scrubber so duplicate occurrences in `summary` or sibling
 * fields are also scrubbed.
 */
const SENSITIVE_FIELD_KEY_RE =
  /(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|access[_-]?token|refresh[_-]?token|bearer[_-]?token|session[_-]?token|authorization|credential|cookie|^token$)/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSensitiveFieldKey(key: string): boolean {
  if (BENIGN_TOKEN_COUNT_KEY_RE.test(key)) {
    return false;
  }
  return SENSITIVE_FIELD_KEY_RE.test(key);
}

function collectDynamicSecrets(
  value: unknown,
  scrubber: RuntimeSecretScrubber,
  depth = 0,
): void {
  if (depth > MAX_SCRUB_DEPTH || value === null || value === undefined) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectDynamicSecrets(item, scrubber, depth + 1);
    }
    return;
  }
  if (typeof value !== "object") {
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") {
      if (isSensitiveFieldKey(key)) {
        scrubber.remember(entry);
      }
    } else if (entry !== null && typeof entry === "object") {
      collectDynamicSecrets(entry, scrubber, depth + 1);
    }
  }
}

function scrubJsonRecursive(
  value: unknown,
  scrubber: RuntimeSecretScrubber,
  depth = 0,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (depth > MAX_SCRUB_DEPTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `valueJson exceeds maximum nesting depth of ${MAX_SCRUB_DEPTH}.`,
    });
  }
  if (typeof value === "string") {
    return scrubber.scrub(value, { preserveDigests: false });
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "valueJson must not contain non-finite numeric values.",
      });
    }
    return value;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      const scrubbed = scrubJsonRecursive(item, scrubber, depth + 1);
      return scrubbed === undefined ? null : scrubbed;
    });
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (entry === undefined) continue;
      if (isSensitiveFieldKey(key) && typeof entry === "string") {
        out[key] = entry.length > 0 ? "[REDACTED]" : "";
        continue;
      }
      out[key] = scrubJsonRecursive(entry, scrubber, depth + 1);
    }
    return out;
  }
  return null;
}

function serializeForSizeCheck(value: Record<string, unknown>): string {
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "valueJson must be a valid JSON object.",
      });
    }
    return serialized;
  } catch (err) {
    if (err instanceof BadRequestException) throw err;
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "valueJson must be JSON-serializable.",
    });
  }
}

function assertUtf8WithinCap(
  serialized: string,
  maxBytes = BLACKBOARD_VALUE_MAX_BYTES,
): void {
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > maxBytes) {
    throw new AppError("STATUS_PAYLOAD_TOO_LARGE", {
      detail: `Blackboard valueJson exceeds the ${maxBytes}-byte (32 KiB) UTF-8 limit (got ${bytes} bytes).`,
    });
  }
}

/** Validate and normalize a blackboard `entryKey` path parameter. */
export function normalizeBlackboardKey(raw: string): string {
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "Blackboard entry key must be a string.",
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "Blackboard entry key must not be empty.",
    });
  }
  if (trimmed.length > BLACKBOARD_KEY_MAX_LENGTH) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `Blackboard entry key must not exceed ${BLACKBOARD_KEY_MAX_LENGTH} characters.`,
    });
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "Blackboard entry key must not contain control characters.",
    });
  }
  return trimmed;
}

export interface SanitizedBlackboardPayload {
  valueJson: Record<string, unknown>;
  summary: string | null;
  producerNodeKey: string | null;
}

/**
 * Enforce the 32 KiB UTF-8 payload cap on `valueJson` and scrub secrets from
 * `valueJson`, `summary`, and `producerNodeKey` using the shared
 * `RuntimeSecretScrubber` (backed by `sanitizeSecrets`).
 */
export function sanitizeAndValidateBlackboardPayload(input: {
  valueJson: unknown;
  summary?: string | null;
  producerNodeKey?: string | null;
}): SanitizedBlackboardPayload {
  if (!isPlainRecord(input.valueJson)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "valueJson must be a plain JSON object.",
    });
  }

  // Reject oversized raw payloads before recursive traversal to prevent DoS.
  const rawSerialized = serializeForSizeCheck(input.valueJson);
  assertUtf8WithinCap(rawSerialized);

  const scrubber = new RuntimeSecretScrubber();
  collectDynamicSecrets(input.valueJson, scrubber);

  const scrubbedValueJson = scrubJsonRecursive(
    input.valueJson,
    scrubber,
  ) as Record<string, unknown>;

  // Re-verify post-scrub byte size in case redaction markers expanded short values.
  const scrubbedSerialized = serializeForSizeCheck(scrubbedValueJson);
  assertUtf8WithinCap(scrubbedSerialized);

  let summary: string | null = null;
  if (input.summary !== undefined && input.summary !== null) {
    const trimmed = input.summary.trim();
    if (trimmed.length > 0) {
      summary = scrubber.scrub(trimmed, {
        preserveDigests: false,
        maxLength: BLACKBOARD_SUMMARY_MAX_LENGTH,
      });
    }
  }

  let producerNodeKey: string | null = null;
  if (input.producerNodeKey !== undefined && input.producerNodeKey !== null) {
    const trimmed = input.producerNodeKey.trim();
    if (trimmed.length > BLACKBOARD_NODE_KEY_MAX_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `producerNodeKey must not exceed ${BLACKBOARD_NODE_KEY_MAX_LENGTH} characters.`,
      });
    }
    if (CONTROL_CHAR_RE.test(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "producerNodeKey must not contain control characters.",
      });
    }
    if (trimmed.length > 0) {
      producerNodeKey = scrubber.scrub(trimmed, {
        preserveDigests: false,
        maxLength: BLACKBOARD_NODE_KEY_MAX_LENGTH,
      });
    }
  }

  return {
    valueJson: scrubbedValueJson,
    summary,
    producerNodeKey,
  };
}
