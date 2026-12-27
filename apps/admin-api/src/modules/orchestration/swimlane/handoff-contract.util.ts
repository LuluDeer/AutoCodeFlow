import type {
  HandoffContractValidationResult,
  HandoffContractViolation,
  HandoffExtractionStrategy,
  HandoffJsonSchema,
  HandoffSchemaPrimitiveType,
} from "./orchestration-swimlane.types";

/**
 * Pure, zero-DI typed handoff contract extractor & validator.
 *
 * Security & determinism guarantees:
 *  - Multi-pass safe JSON extraction:
 *      1. Direct plain object
 *      2. Direct JSON object string
 *      3. Markdown fenced ```json (or untagged ```) code block
 *      4. String-aware balanced `{...}` slice
 *  - Strips prototype-pollution keys (`__proto__`, `constructor`, `prototype`)
 *    at every depth during both JSON parsing and direct object normalization;
 *  - Evaluates a bounded, ReDoS-free JSON Schema subset (`required`, `properties`,
 *    `items`, `type`, `enum`, `minimum`, `maximum`, `minLength`, `maxLength`,
 *    `minItems`, `maxItems`, `additionalProperties`).
 */

export const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const MAX_RAW_PAYLOAD_CHARS = 512 * 1024;
const MAX_JSON_DEPTH = 32;
const MAX_BALANCED_ATTEMPTS = 64;
const MAX_VIOLATIONS = 200;

const VALID_SCHEMA_TYPES: ReadonlySet<string> =
  new Set<HandoffSchemaPrimitiveType>([
    "object",
    "array",
    "string",
    "number",
    "integer",
    "boolean",
    "null",
  ]);

export interface HandoffExtractionResult {
  ok: boolean;
  value: Record<string, unknown> | null;
  strategy: HandoffExtractionStrategy;
  error?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively clones a JSON-compatible value while stripping prototype-pollution
 * keys (`__proto__`, `constructor`, `prototype`), guarding against circular
 * references and excessive nesting depth.
 */
export function stripPrototypePollutionKeys<T>(value: T): T {
  const seen = new WeakSet<object>();

  const visit = (current: unknown, depth: number): unknown => {
    if (depth > MAX_JSON_DEPTH) {
      return null;
    }
    if (
      current === null ||
      current === undefined ||
      typeof current === "string" ||
      typeof current === "boolean"
    ) {
      return current;
    }
    if (typeof current === "number") {
      return Number.isFinite(current) ? current : null;
    }
    if (current instanceof Date) {
      return Number.isNaN(current.getTime()) ? null : current.toISOString();
    }
    if (Array.isArray(current)) {
      if (seen.has(current)) return [];
      seen.add(current);
      const out = current.map((item) => visit(item, depth + 1));
      seen.delete(current);
      return out;
    }
    if (typeof current === "object") {
      const obj = current as Record<string, unknown>;
      if (seen.has(obj)) return {};
      seen.add(obj);
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(obj)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) continue;
        const propVal = obj[key];
        if (propVal === undefined) continue;
        Object.defineProperty(out, key, {
          value: visit(propVal, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      seen.delete(obj);
      return out;
    }
    return null;
  };

  return visit(value, 0) as T;
}

function safeJsonParseObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (
    trimmed.length < 2 ||
    trimmed.length > MAX_RAW_PAYLOAD_CHARS ||
    !trimmed.startsWith("{") ||
    !trimmed.endsWith("}")
  ) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed, (key, val: unknown) => {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        return undefined;
      }
      return val;
    });
    if (!isPlainRecord(parsed)) {
      return null;
    }
    return stripPrototypePollutionKeys(parsed);
  } catch {
    return null;
  }
}

interface FencedBlockCandidate {
  lang: string;
  body: string;
}

/**
 * Linear-time Markdown fenced code block extractor (zero backtracking regex).
 */
function extractFencedBlocks(raw: string): FencedBlockCandidate[] {
  const candidates: FencedBlockCandidate[] = [];
  let cursor = 0;

  while (cursor < raw.length) {
    const openIdx = raw.indexOf("```", cursor);
    if (openIdx === -1) break;

    const lineEnd = raw.indexOf("\n", openIdx + 3);
    if (lineEnd === -1) break;

    const lang = raw
      .slice(openIdx + 3, lineEnd)
      .trim()
      .toLowerCase();
    const closeIdx = raw.indexOf("```", lineEnd + 1);
    if (closeIdx === -1) break;

    candidates.push({
      lang,
      body: raw.slice(lineEnd + 1, closeIdx),
    });
    cursor = closeIdx + 3;
  }

  return candidates;
}

/**
 * Finds the matching closing `}` for an opening `{` at `startIdx`, honoring
 * JSON double-quoted string literals and backslash escapes.
 */
function findBalancedClosingBrace(raw: string, startIdx: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }

  return -1;
}

/**
 * Multi-pass safe JSON object extractor for agent handoff payloads.
 *
 * Passes:
 *  1. Direct object → strips prototype-pollution keys
 *  2. Direct JSON object string → reviver + recursive strip
 *  3. Fenced ```` ```json ```` (then untagged ```` ``` ````) block → reviver + strip
 *  4. Balanced `{...}` slice scan (bounded attempts across stray `{` prefixes)
 */
export function extractHandoffJson(raw: unknown): HandoffExtractionResult {
  if (isPlainRecord(raw)) {
    return {
      ok: true,
      value: stripPrototypePollutionKeys(raw),
      strategy: "direct_object",
    };
  }

  if (typeof raw !== "string") {
    return {
      ok: false,
      value: null,
      strategy: "none",
      error: `Expected JSON object or string payload, received ${describeValueType(raw)}.`,
    };
  }

  if (raw.length > MAX_RAW_PAYLOAD_CHARS) {
    return {
      ok: false,
      value: null,
      strategy: "none",
      error: `Payload exceeds maximum allowed length of ${MAX_RAW_PAYLOAD_CHARS} characters.`,
    };
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      value: null,
      strategy: "none",
      error: "Payload string is empty.",
    };
  }

  // Pass 2: Direct JSON string
  const directParsed = safeJsonParseObject(trimmed);
  if (directParsed !== null) {
    return {
      ok: true,
      value: directParsed,
      strategy: "direct_json_string",
    };
  }

  // Pass 3: Markdown fenced code blocks (prioritize explicit `json` blocks)
  const blocks = extractFencedBlocks(raw);
  const prioritizedBlocks = [
    ...blocks.filter((b) => b.lang === "json" || b.lang === "jsonc"),
    ...blocks.filter((b) => b.lang === ""),
  ];
  for (const block of prioritizedBlocks) {
    const parsedBlock = safeJsonParseObject(block.body);
    if (parsedBlock !== null) {
      return {
        ok: true,
        value: parsedBlock,
        strategy: "fenced_json_block",
      };
    }
  }

  // Pass 4: Balanced `{...}` slice scan
  let attempts = 0;
  let searchFrom = 0;
  while (searchFrom < raw.length && attempts < MAX_BALANCED_ATTEMPTS) {
    const openIdx = raw.indexOf("{", searchFrom);
    if (openIdx === -1) break;
    attempts += 1;

    const closeIdx = findBalancedClosingBrace(raw, openIdx);
    if (closeIdx !== -1) {
      const slice = raw.slice(openIdx, closeIdx + 1);
      const parsedSlice = safeJsonParseObject(slice);
      if (parsedSlice !== null) {
        return {
          ok: true,
          value: parsedSlice,
          strategy: "balanced_brace_slice",
        };
      }
    }
    searchFrom = openIdx + 1;
  }

  return {
    ok: false,
    value: null,
    strategy: "none",
    error: "No valid JSON object could be extracted from payload.",
  };
}

function describeValueType(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return String(value);
    return Number.isInteger(value) ? "integer" : "number";
  }
  return typeof value;
}

function formatCompactValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") {
    const clipped = value.length > 64 ? `${value.slice(0, 61)}...` : value;
    return JSON.stringify(clipped);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    const serialized = JSON.stringify(value);
    if (!serialized) return describeValueType(value);
    return serialized.length > 80
      ? `${serialized.slice(0, 77)}...`
      : serialized;
  } catch {
    return describeValueType(value);
  }
}

function matchesSchemaType(
  value: unknown,
  expectedType: HandoffSchemaPrimitiveType,
): boolean {
  switch (expectedType) {
    case "object":
      return isPlainRecord(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return false;
  }
}

function deepJsonEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (depth > MAX_JSON_DEPTH) return false;
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepJsonEqual(a[i], b[i], depth + 1)) return false;
    }
    return true;
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keysA = Object.keys(a).filter(
      (k) => !FORBIDDEN_PROTOTYPE_KEYS.has(k),
    );
    const keysB = Object.keys(b).filter(
      (k) => !FORBIDDEN_PROTOTYPE_KEYS.has(k),
    );
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepJsonEqual(a[key], b[key], depth + 1)) return false;
    }
    return true;
  }
  return false;
}

function formatPropertyPath(basePath: string, key: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) {
    return `${basePath}.${key}`;
  }
  return `${basePath}[${JSON.stringify(key)}]`;
}

function validateNodeAgainstSchema(
  value: unknown,
  schema: Record<string, unknown>,
  path: string,
  violations: HandoffContractViolation[],
  depth: number,
): void {
  if (depth > MAX_JSON_DEPTH || violations.length >= MAX_VIOLATIONS) {
    return;
  }

  const pushViolation = (violation: HandoffContractViolation): void => {
    if (violations.length < MAX_VIOLATIONS) {
      violations.push(violation);
    }
  };

  // 1. `type` constraint (single primitive type or union array)
  if (schema.type !== undefined) {
    const rawTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
    const allowedTypes = rawTypes.filter(
      (entry): entry is HandoffSchemaPrimitiveType =>
        typeof entry === "string" && VALID_SCHEMA_TYPES.has(entry),
    );
    if (allowedTypes.length > 0) {
      const matched = allowedTypes.some((t) => matchesSchemaType(value, t));
      if (!matched) {
        pushViolation({
          path,
          expected: allowedTypes.join(" | "),
          actual: describeValueType(value),
          code: "TYPE_MISMATCH",
        });
        // Type mismatch prevents noisy cascading keyword errors on wrong type.
        return;
      }
    }
  }

  // 2. `enum` constraint
  if (Array.isArray(schema.enum)) {
    const enumValues = schema.enum as unknown[];
    const matchesEnum = enumValues.some((candidate) =>
      deepJsonEqual(value, candidate),
    );
    if (!matchesEnum) {
      pushViolation({
        path,
        expected: `enum(${enumValues.map(formatCompactValue).join(", ")})`,
        actual: formatCompactValue(value),
        code: "ENUM_MISMATCH",
      });
    }
  }

  // 3. Numeric range constraints (`minimum` / `maximum`)
  if (typeof value === "number" && Number.isFinite(value)) {
    if (typeof schema.minimum === "number" && Number.isFinite(schema.minimum)) {
      if (value < schema.minimum) {
        pushViolation({
          path,
          expected: `>= ${schema.minimum}`,
          actual: String(value),
          code: "MINIMUM_VIOLATION",
        });
      }
    }
    if (typeof schema.maximum === "number" && Number.isFinite(schema.maximum)) {
      if (value > schema.maximum) {
        pushViolation({
          path,
          expected: `<= ${schema.maximum}`,
          actual: String(value),
          code: "MAXIMUM_VIOLATION",
        });
      }
    }
  }

  // 4. String length constraints (`minLength` / `maxLength`)
  if (typeof value === "string") {
    if (
      typeof schema.minLength === "number" &&
      Number.isFinite(schema.minLength) &&
      schema.minLength >= 0
    ) {
      if (value.length < schema.minLength) {
        pushViolation({
          path,
          expected: `minLength >= ${schema.minLength}`,
          actual: `length ${value.length}`,
          code: "MIN_LENGTH_VIOLATION",
        });
      }
    }
    if (
      typeof schema.maxLength === "number" &&
      Number.isFinite(schema.maxLength) &&
      schema.maxLength >= 0
    ) {
      if (value.length > schema.maxLength) {
        pushViolation({
          path,
          expected: `maxLength <= ${schema.maxLength}`,
          actual: `length ${value.length}`,
          code: "MAX_LENGTH_VIOLATION",
        });
      }
    }
  }

  // 5. Array length & item constraints (`minItems` / `maxItems` / `items`)
  if (Array.isArray(value)) {
    if (
      typeof schema.minItems === "number" &&
      Number.isFinite(schema.minItems) &&
      schema.minItems >= 0
    ) {
      if (value.length < schema.minItems) {
        pushViolation({
          path,
          expected: `minItems >= ${schema.minItems}`,
          actual: `${value.length} items`,
          code: "MIN_ITEMS_VIOLATION",
        });
      }
    }
    if (
      typeof schema.maxItems === "number" &&
      Number.isFinite(schema.maxItems) &&
      schema.maxItems >= 0
    ) {
      if (value.length > schema.maxItems) {
        pushViolation({
          path,
          expected: `maxItems <= ${schema.maxItems}`,
          actual: `${value.length} items`,
          code: "MAX_ITEMS_VIOLATION",
        });
      }
    }
    if (isPlainRecord(schema.items)) {
      for (let i = 0; i < value.length; i += 1) {
        validateNodeAgainstSchema(
          value[i],
          schema.items,
          `${path}[${i}]`,
          violations,
          depth + 1,
        );
      }
    }
  }

  // 6. Object constraints (`required` / `properties` / `additionalProperties`)
  if (isPlainRecord(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (
          typeof reqKey !== "string" ||
          FORBIDDEN_PROTOTYPE_KEYS.has(reqKey)
        ) {
          continue;
        }
        if (
          !Object.prototype.hasOwnProperty.call(value, reqKey) ||
          value[reqKey] === undefined
        ) {
          pushViolation({
            path: formatPropertyPath(path, reqKey),
            expected: "required",
            actual: "undefined",
            code: "REQUIRED_MISSING",
          });
        }
      }
    }

    const properties = isPlainRecord(schema.properties)
      ? schema.properties
      : null;
    if (properties) {
      for (const propKey of Object.keys(properties)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(propKey)) continue;
        const propSchema = properties[propKey];
        if (!isPlainRecord(propSchema)) continue;
        if (
          Object.prototype.hasOwnProperty.call(value, propKey) &&
          value[propKey] !== undefined
        ) {
          validateNodeAgainstSchema(
            value[propKey],
            propSchema,
            formatPropertyPath(path, propKey),
            violations,
            depth + 1,
          );
        }
      }
    }

    if (schema.additionalProperties === false) {
      const allowedProps = new Set(properties ? Object.keys(properties) : []);
      for (const propKey of Object.keys(value)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(propKey)) continue;
        if (!allowedProps.has(propKey)) {
          pushViolation({
            path: formatPropertyPath(path, propKey),
            expected: "no additional properties",
            actual: formatCompactValue(value[propKey]),
            code: "ADDITIONAL_PROPERTY_NOT_ALLOWED",
          });
        }
      }
    }
  }
}

/**
 * Extracts and validates an agent handoff payload against a safe JSON Schema
 * subset contract.
 */
export function validateHandoffContract(
  payload: unknown,
  contract: HandoffJsonSchema | Record<string, unknown>,
): HandoffContractValidationResult {
  if (!isPlainRecord(contract)) {
    return {
      valid: false,
      normalizedPayload: null,
      violations: [
        {
          path: "$",
          expected: "object schema",
          actual: describeValueType(contract),
          code: "INVALID_CONTRACT",
        },
      ],
      extractionStrategy: "none",
    };
  }

  const safeContract = stripPrototypePollutionKeys(
    contract as Record<string, unknown>,
  );
  const extracted = extractHandoffJson(payload);

  if (!extracted.ok || extracted.value === null) {
    return {
      valid: false,
      normalizedPayload: null,
      violations: [
        {
          path: "$",
          expected: "JSON object",
          actual:
            typeof payload === "string"
              ? "unparseable string"
              : describeValueType(payload),
          code: "EXTRACTION_FAILED",
        },
      ],
      extractionStrategy: extracted.strategy,
    };
  }

  const violations: HandoffContractViolation[] = [];
  validateNodeAgainstSchema(extracted.value, safeContract, "$", violations, 0);

  return {
    valid: violations.length === 0,
    normalizedPayload: extracted.value,
    violations,
    extractionStrategy: extracted.strategy,
  };
}
