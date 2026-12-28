// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1132 > 900、validateNode@L494 函数体 600 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

/**
 * 严格 JSON Schema Draft 2020-12 子集结构化输出校验与确定性自动修复提示构造器。
 *
 * 特性：
 *  - 零外部依赖、零正则 ReDoS 风险、纯确定性执行；
 *  - 深度剔除原型污染键（`__proto__` / `constructor` / `prototype`）；
 *  - 严格拒绝 `NaN` / `Infinity` / `-Infinity` 及非 JSON 原语值；
 *  - 支持 Draft 2020-12 核心子集：`type`、`required`、`properties`、`additionalProperties`、
 *    `items`、`enum`、`const`、`minimum`、`maximum`、`exclusiveMinimum`、`exclusiveMaximum`、
 *    有理数精确 `multipleOf`（基于 BigInt 十进制展开，无浮点漂移）、
 *    `minLength`、`maxLength`（按 Unicode 码点计数）、`minItems`、`maxItems`、`oneOf`、`anyOf`；
 *  - 输出简洁 JSON-Pointer / JSONPath 错因列表（如 `$.services[1].port: expected integer <= 65535, got 99999`）
 *    及确定性有界自动修复提示 `repairPrompt`。
 */

export interface StructuredOutputValidationError {
  /** JSONPath 风格路径，例如 `$.services[1].port` */
  path: string;
  /** RFC 6901 JSON Pointer，例如 `/services/1/port`（根节点为空字符串 `""`） */
  jsonPointer: string;
  /** 违反的 JSON Schema 关键字 */
  keyword: string;
  /** 简洁错误详情，例如 `expected integer <= 65535, got 99999` */
  message: string;
  /** 单行完整格式：`$.services[1].port: expected integer <= 65535, got 99999` */
  formatted: string;
}

export interface StructuredOutputValidationResult {
  valid: boolean;
  errors: StructuredOutputValidationError[];
  /** 校验失败时生成的确定性自动修复提示；校验通过时为 `null` */
  repairPrompt: string | null;
  /** 剔除原型污染键并深拷贝后的规范化载荷；校验失败时为 `null` */
  normalizedPayload: unknown;
}

export interface RepairPromptOptions {
  /** 提示中最多展开的错误条数（默认 20） */
  maxErrors?: number;
  /** 提示中内嵌精简 Schema 的最大字符数（默认 2048） */
  maxSchemaChars?: number;
  /** 提示总长度上限（默认 4096） */
  maxTotalChars?: number;
}

export const STRUCTURED_OUTPUT_MAX_DEPTH = 32;
export const STRUCTURED_OUTPUT_MAX_ERRORS = 50;
export const STRUCTURED_OUTPUT_MAX_NODES = 4_000;

const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const ALLOWED_SCHEMA_TYPES: ReadonlySet<string> = new Set([
  "null",
  "boolean",
  "string",
  "number",
  "integer",
  "array",
  "object",
]);

const JS_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

interface ValidationContext {
  errors: StructuredOutputValidationError[];
  maxErrors: number;
  visitedNodes: number;
  truncated: boolean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function escapeJsonPointerSegment(segment: string): string {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function appendObjectPath(basePath: string, key: string): string {
  if (JS_IDENTIFIER_RE.test(key)) {
    return `${basePath}.${key}`;
  }
  return `${basePath}[${JSON.stringify(key)}]`;
}

function appendObjectPointer(basePointer: string, key: string): string {
  return `${basePointer}/${escapeJsonPointerSegment(key)}`;
}

function appendArrayPath(basePath: string, index: number): string {
  return `${basePath}[${index}]`;
}

function appendArrayPointer(basePointer: string, index: number): string {
  return `${basePointer}/${index}`;
}

function pushError(
  ctx: ValidationContext,
  path: string,
  jsonPointer: string,
  keyword: string,
  message: string,
): void {
  if (ctx.errors.length >= ctx.maxErrors) {
    ctx.truncated = true;
    return;
  }
  const safeMessage = sanitizeSecrets(message, {
    preserveDigests: true,
    maxLength: 320,
  });
  ctx.errors.push({
    path,
    jsonPointer,
    keyword,
    message: safeMessage,
    formatted: `${path}: ${safeMessage}`,
  });
}

function describeJsonValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "NaN";
    if (value === Infinity) return "Infinity";
    if (value === -Infinity) return "-Infinity";
    return String(value);
  }
  if (typeof value === "boolean") return String(value);
  if (typeof value === "string") {
    const scrubbed = sanitizeSecrets(value, {
      preserveDigests: true,
      maxLength: 64,
    });
    const suffix = value.length > 64 ? "..." : "";
    return JSON.stringify(scrubbed + suffix);
  }
  if (Array.isArray(value)) {
    return `array(length=${value.length})`;
  }
  if (typeof value === "object") {
    return "object";
  }
  return typeof value;
}

function describeJsonType(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return String(value);
    return Number.isInteger(value) ? "integer" : String(value);
  }
  return typeof value;
}

function formatCompactConstant(value: unknown): string {
  try {
    const raw = JSON.stringify(value);
    if (raw === undefined) return String(value);
    const scrubbed = sanitizeSecrets(raw, {
      preserveDigests: true,
      maxLength: 80,
    });
    return raw.length > 80 ? `${scrubbed}...` : scrubbed;
  } catch {
    return String(value);
  }
}

/**
 * 剔除对象图中的原型污染键（`__proto__` / `constructor` / `prototype`），
 * 同时检测循环引用与深度越界。
 */
function stripPrototypeKeysDeep(
  value: unknown,
  depth: number,
  ancestors: WeakSet<object>,
):
  | { ok: true; value: unknown }
  | { ok: false; keyword: string; message: string } {
  if (depth > STRUCTURED_OUTPUT_MAX_DEPTH) {
    return {
      ok: false,
      keyword: "depth",
      message: `exceeded maximum nesting depth (${STRUCTURED_OUTPUT_MAX_DEPTH})`,
    };
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    value === undefined
  ) {
    return { ok: true, value };
  }
  if (typeof value !== "object") {
    return { ok: true, value };
  }
  if (ancestors.has(value)) {
    return {
      ok: false,
      keyword: "circular",
      message: "circular object reference is not valid JSON",
    };
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        const child = stripPrototypeKeysDeep(value[i], depth + 1, ancestors);
        if (!child.ok) return child;
        out[i] = child.value;
      }
      return { ok: true, value: out };
    }

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
        continue;
      }
      const rawChild = (value as Record<string, unknown>)[key];
      const child = stripPrototypeKeysDeep(rawChild, depth + 1, ancestors);
      if (!child.ok) return child;
      Object.defineProperty(out, key, {
        value: child.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return { ok: true, value: out };
  } finally {
    ancestors.delete(value);
  }
}

/**
 * JSON Schema 严格深比较（键序无关；`+0 === -0`；原型键已预先剔除）。
 */
function deepJsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== typeof b) return false;
  if (typeof a === "number" && typeof b === "number") {
    return Number.isFinite(a) && Number.isFinite(b) && a === b;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepJsonEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keysA = Object.keys(a).filter(
      (k) => !PROTOTYPE_POLLUTION_KEYS.has(k),
    );
    const keysB = Object.keys(b).filter(
      (k) => !PROTOTYPE_POLLUTION_KEYS.has(k),
    );
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepJsonEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

/**
 * 将有限 JS 数字精确解析为十进制有理数：`value = mantissa * 10^exp`。
 */
function parseDecimalRational(n: number): { mantissa: bigint; exp: number } {
  if (n === 0) {
    return { mantissa: 0n, exp: 0 };
  }
  const str = n.toString().toLowerCase();
  const eIdx = str.indexOf("e");
  const coeffStr = eIdx >= 0 ? str.slice(0, eIdx) : str;
  const expPart = eIdx >= 0 ? Number.parseInt(str.slice(eIdx + 1), 10) : 0;

  let sign = 1n;
  let body = coeffStr;
  if (body.startsWith("-")) {
    sign = -1n;
    body = body.slice(1);
  } else if (body.startsWith("+")) {
    body = body.slice(1);
  }

  const dotIdx = body.indexOf(".");
  let digits: string;
  let fracLen = 0;
  if (dotIdx >= 0) {
    digits = body.slice(0, dotIdx) + body.slice(dotIdx + 1);
    fracLen = body.length - dotIdx - 1;
  } else {
    digits = body;
  }

  const mantissa = sign * BigInt(digits);
  return { mantissa, exp: expPart - fracLen };
}

/**
 * 有理数精确 `multipleOf` 判定（无 IEEE-754 浮点取模漂移，无大指数内存爆炸）。
 */
export function isRationalMultipleOf(value: number, divisor: number): boolean {
  if (!Number.isFinite(value) || !Number.isFinite(divisor) || divisor <= 0) {
    return false;
  }
  if (value === 0) return true;

  const v = parseDecimalRational(value);
  const d = parseDecimalRational(divisor);
  const vAbs = v.mantissa < 0n ? -v.mantissa : v.mantissa;
  const dAbs = d.mantissa < 0n ? -d.mantissa : d.mantissa;
  if (dAbs === 0n) return false;

  const diff = v.exp - d.exp;
  // 常见指数差范围：直接 BigInt 对齐求余
  if (diff >= -120 && diff <= 120) {
    if (diff >= 0) {
      const scaledV = vAbs * 10n ** BigInt(diff);
      return scaledV % dAbs === 0n;
    }
    const scaledD = dAbs * 10n ** BigInt(-diff);
    return vAbs % scaledD === 0n;
  }

  // 极端大指数差防 OOM 精确分支：
  // 有限 IEEE-754 mantissa < 10^21 < 2^70；当 diff > 120 时 10^diff 必包含 dAbs 的全部 2 与 5 因子
  if (diff > 120) {
    let rem = dAbs;
    while (rem % 2n === 0n) rem /= 2n;
    while (rem % 5n === 0n) rem /= 5n;
    return vAbs % rem === 0n;
  }

  // diff < -120 时 dAbs * 10^(-diff) >= 10^121 >> vAbs > 0，绝无整除可能
  return false;
}

function matchesSingleJsonType(value: unknown, expectedType: string): boolean {
  switch (expectedType) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        Number.isInteger(value)
      );
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainRecord(value);
    default:
      return false;
  }
}

/**
 * 递归扫描载荷中的非 JSON 合法值（`NaN` / `Infinity` / `undefined` / `bigint` / `function` / `symbol`）。
 * 即使外层 Schema 为 `{}` 或允许 `additionalProperties`，也必须拦截非法数值。
 */
function scanForNonJsonValues(
  value: unknown,
  path: string,
  jsonPointer: string,
  depth: number,
  ctx: ValidationContext,
): void {
  if (ctx.errors.length >= ctx.maxErrors) {
    ctx.truncated = true;
    return;
  }
  ctx.visitedNodes += 1;
  if (ctx.visitedNodes > STRUCTURED_OUTPUT_MAX_NODES) {
    pushError(
      ctx,
      path,
      jsonPointer,
      "limit",
      `validation node budget exceeded (${STRUCTURED_OUTPUT_MAX_NODES})`,
    );
    return;
  }
  if (depth > STRUCTURED_OUTPUT_MAX_DEPTH) {
    pushError(
      ctx,
      path,
      jsonPointer,
      "depth",
      `exceeded maximum nesting depth (${STRUCTURED_OUTPUT_MAX_DEPTH})`,
    );
    return;
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    pushError(
      ctx,
      path,
      jsonPointer,
      "type",
      `expected finite number, got ${describeJsonValue(value)}`,
    );
    return;
  }
  if (
    value === undefined ||
    typeof value === "bigint" ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    pushError(
      ctx,
      path,
      jsonPointer,
      "type",
      `expected JSON value, got ${typeof value}`,
    );
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      scanForNonJsonValues(
        value[i],
        appendArrayPath(path, i),
        appendArrayPointer(jsonPointer, i),
        depth + 1,
        ctx,
      );
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const key of Object.keys(value)) {
      if (PROTOTYPE_POLLUTION_KEYS.has(key)) continue;
      scanForNonJsonValues(
        value[key],
        appendObjectPath(path, key),
        appendObjectPointer(jsonPointer, key),
        depth + 1,
        ctx,
      );
    }
  }
}

function resolveNumericKindLabel(
  schema: Record<string, unknown>,
): "integer" | "number" {
  if (schema.type === "integer") return "integer";
  if (
    Array.isArray(schema.type) &&
    schema.type.includes("integer") &&
    !schema.type.includes("number")
  ) {
    return "integer";
  }
  return "number";
}

function validateNode(
  value: unknown,
  schema: unknown,
  path: string,
  jsonPointer: string,
  depth: number,
  ctx: ValidationContext,
): void {
  if (ctx.errors.length >= ctx.maxErrors) {
    ctx.truncated = true;
    return;
  }
  ctx.visitedNodes += 1;
  if (ctx.visitedNodes > STRUCTURED_OUTPUT_MAX_NODES) {
    pushError(
      ctx,
      path,
      jsonPointer,
      "limit",
      `validation node budget exceeded (${STRUCTURED_OUTPUT_MAX_NODES})`,
    );
    return;
  }
  if (depth > STRUCTURED_OUTPUT_MAX_DEPTH) {
    pushError(
      ctx,
      path,
      jsonPointer,
      "depth",
      `exceeded maximum nesting depth (${STRUCTURED_OUTPUT_MAX_DEPTH})`,
    );
    return;
  }

  // 1. 任何非 JSON 值（NaN / Infinity / undefined / bigint / symbol / function）立即失败
  if (typeof value === "number" && !Number.isFinite(value)) {
    pushError(
      ctx,
      path,
      jsonPointer,
      "type",
      `expected finite number, got ${describeJsonValue(value)}`,
    );
    return;
  }
  if (
    value === undefined ||
    typeof value === "bigint" ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    pushError(
      ctx,
      path,
      jsonPointer,
      "type",
      `expected JSON value, got ${typeof value}`,
    );
    return;
  }

  // 2. Draft 2020-12 布尔 Schema 支持
  if (typeof schema === "boolean") {
    if (!schema) {
      pushError(
        ctx,
        path,
        jsonPointer,
        "false",
        "value is disallowed by schema",
      );
    } else {
      scanForNonJsonValues(value, path, jsonPointer, depth, ctx);
    }
    return;
  }

  if (!isPlainRecord(schema)) {
    pushError(
      ctx,
      path,
      jsonPointer,
      "schema",
      "invalid schema node (expected object or boolean)",
    );
    return;
  }

  // 3. `type` 校验
  let typeMatched = true;
  if (schema.type !== undefined) {
    const allowedTypes =
      typeof schema.type === "string"
        ? [schema.type]
        : Array.isArray(schema.type)
          ? schema.type
          : null;

    if (
      !allowedTypes ||
      allowedTypes.length === 0 ||
      !allowedTypes.every(
        (t): t is string =>
          typeof t === "string" && ALLOWED_SCHEMA_TYPES.has(t),
      )
    ) {
      pushError(
        ctx,
        path,
        jsonPointer,
        "schema",
        "invalid 'type' constraint in schema",
      );
      return;
    }

    const matched = allowedTypes.some((t) => matchesSingleJsonType(value, t));
    if (!matched) {
      typeMatched = false;
      const expectedDesc =
        allowedTypes.length === 1 ? allowedTypes[0] : allowedTypes.join(" | ");
      const actualDesc =
        typeof value === "number" && allowedTypes.includes("integer")
          ? String(value)
          : describeJsonType(value);
      pushError(
        ctx,
        path,
        jsonPointer,
        "type",
        `expected ${expectedDesc}, got ${actualDesc}`,
      );
    }
  }

  // 4. `const` 校验
  if (Object.prototype.hasOwnProperty.call(schema, "const")) {
    if (!deepJsonEqual(value, schema.const)) {
      pushError(
        ctx,
        path,
        jsonPointer,
        "const",
        `expected constant ${formatCompactConstant(schema.const)}, got ${describeJsonValue(value)}`,
      );
    }
  }

  // 5. `enum` 校验
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum)) {
      pushError(
        ctx,
        path,
        jsonPointer,
        "schema",
        "invalid 'enum' constraint in schema",
      );
    } else if (
      !schema.enum.some((candidate) => deepJsonEqual(value, candidate))
    ) {
      const previewList = schema.enum
        .slice(0, 8)
        .map((c) => formatCompactConstant(c))
        .join(", ");
      const ellipsis = schema.enum.length > 8 ? ", ..." : "";
      pushError(
        ctx,
        path,
        jsonPointer,
        "enum",
        `expected one of [${previewList}${ellipsis}], got ${describeJsonValue(value)}`,
      );
    }
  }

  // 6. 数值约束（仅在值为有限数字时生效）
  if (typeof value === "number" && Number.isFinite(value)) {
    const numKind = resolveNumericKindLabel(schema);

    if (schema.minimum !== undefined) {
      if (
        typeof schema.minimum !== "number" ||
        !Number.isFinite(schema.minimum)
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'minimum' in schema",
        );
      } else if (value < schema.minimum) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "minimum",
          `expected ${numKind} >= ${schema.minimum}, got ${value}`,
        );
      }
    }

    if (schema.maximum !== undefined) {
      if (
        typeof schema.maximum !== "number" ||
        !Number.isFinite(schema.maximum)
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'maximum' in schema",
        );
      } else if (value > schema.maximum) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "maximum",
          `expected ${numKind} <= ${schema.maximum}, got ${value}`,
        );
      }
    }

    if (schema.exclusiveMinimum !== undefined) {
      if (
        typeof schema.exclusiveMinimum !== "number" ||
        !Number.isFinite(schema.exclusiveMinimum)
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'exclusiveMinimum' in schema",
        );
      } else if (value <= schema.exclusiveMinimum) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "exclusiveMinimum",
          `expected ${numKind} > ${schema.exclusiveMinimum}, got ${value}`,
        );
      }
    }

    if (schema.exclusiveMaximum !== undefined) {
      if (
        typeof schema.exclusiveMaximum !== "number" ||
        !Number.isFinite(schema.exclusiveMaximum)
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'exclusiveMaximum' in schema",
        );
      } else if (value >= schema.exclusiveMaximum) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "exclusiveMaximum",
          `expected ${numKind} < ${schema.exclusiveMaximum}, got ${value}`,
        );
      }
    }

    if (schema.multipleOf !== undefined) {
      if (
        typeof schema.multipleOf !== "number" ||
        !Number.isFinite(schema.multipleOf) ||
        schema.multipleOf <= 0
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'multipleOf' in schema (must be a finite number > 0)",
        );
      } else if (!isRationalMultipleOf(value, schema.multipleOf)) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "multipleOf",
          `expected ${numKind} to be a multiple of ${schema.multipleOf}, got ${value}`,
        );
      }
    }
  }

  // 7. 字符串长度约束（Draft 2020-12 规范：按 Unicode 码点计数）
  if (typeof value === "string") {
    const codePointLen =
      schema.minLength !== undefined || schema.maxLength !== undefined
        ? Array.from(value).length
        : 0;

    if (schema.minLength !== undefined) {
      if (
        typeof schema.minLength !== "number" ||
        !Number.isInteger(schema.minLength) ||
        schema.minLength < 0
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'minLength' in schema",
        );
      } else if (codePointLen < schema.minLength) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "minLength",
          `expected string length >= ${schema.minLength}, got ${codePointLen}`,
        );
      }
    }

    if (schema.maxLength !== undefined) {
      if (
        typeof schema.maxLength !== "number" ||
        !Number.isInteger(schema.maxLength) ||
        schema.maxLength < 0
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'maxLength' in schema",
        );
      } else if (codePointLen > schema.maxLength) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "maxLength",
          `expected string length <= ${schema.maxLength}, got ${codePointLen}`,
        );
      }
    }
  }

  // 8. 数组约束（`minItems`、`maxItems`、`items`）
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined) {
      if (
        typeof schema.minItems !== "number" ||
        !Number.isInteger(schema.minItems) ||
        schema.minItems < 0
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'minItems' in schema",
        );
      } else if (value.length < schema.minItems) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "minItems",
          `expected array length >= ${schema.minItems}, got ${value.length}`,
        );
      }
    }

    if (schema.maxItems !== undefined) {
      if (
        typeof schema.maxItems !== "number" ||
        !Number.isInteger(schema.maxItems) ||
        schema.maxItems < 0
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'maxItems' in schema",
        );
      } else if (value.length > schema.maxItems) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "maxItems",
          `expected array length <= ${schema.maxItems}, got ${value.length}`,
        );
      }
    }

    if (schema.items !== undefined) {
      for (let i = 0; i < value.length; i += 1) {
        validateNode(
          value[i],
          schema.items,
          appendArrayPath(path, i),
          appendArrayPointer(jsonPointer, i),
          depth + 1,
          ctx,
        );
      }
    } else if (typeMatched) {
      // 无 `items` 约束时仍需扫描子元素防止 NaN/Infinity 透传
      for (let i = 0; i < value.length; i += 1) {
        scanForNonJsonValues(
          value[i],
          appendArrayPath(path, i),
          appendArrayPointer(jsonPointer, i),
          depth + 1,
          ctx,
        );
      }
    }
  }

  // 9. 对象约束（`required`、`properties`、`additionalProperties`）
  if (isPlainRecord(value)) {
    const propsMap = isPlainRecord(schema.properties)
      ? schema.properties
      : null;

    if (schema.required !== undefined) {
      if (
        !Array.isArray(schema.required) ||
        !schema.required.every((k): k is string => typeof k === "string")
      ) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "schema",
          "invalid 'required' in schema",
        );
      } else {
        for (const reqKey of schema.required) {
          if (PROTOTYPE_POLLUTION_KEYS.has(reqKey)) continue;
          if (
            !Object.prototype.hasOwnProperty.call(value, reqKey) ||
            value[reqKey] === undefined
          ) {
            pushError(
              ctx,
              path,
              jsonPointer,
              "required",
              `missing required property "${reqKey}"`,
            );
          }
        }
      }
    }

    const ownKeys = Object.keys(value).filter(
      (k) => !PROTOTYPE_POLLUTION_KEYS.has(k),
    );
    for (const key of ownKeys) {
      const childPath = appendObjectPath(path, key);
      const childPointer = appendObjectPointer(jsonPointer, key);
      const childVal = value[key];

      if (propsMap && Object.prototype.hasOwnProperty.call(propsMap, key)) {
        validateNode(
          childVal,
          propsMap[key],
          childPath,
          childPointer,
          depth + 1,
          ctx,
        );
        continue;
      }

      if (schema.additionalProperties === false) {
        pushError(
          ctx,
          childPath,
          childPointer,
          "additionalProperties",
          `additional property "${key}" is not allowed`,
        );
      } else if (
        schema.additionalProperties !== undefined &&
        schema.additionalProperties !== true
      ) {
        validateNode(
          childVal,
          schema.additionalProperties,
          childPath,
          childPointer,
          depth + 1,
          ctx,
        );
      } else if (typeMatched) {
        scanForNonJsonValues(childVal, childPath, childPointer, depth + 1, ctx);
      }
    }
  }

  // 10. 组合器：`anyOf`
  if (schema.anyOf !== undefined) {
    if (!Array.isArray(schema.anyOf) || schema.anyOf.length === 0) {
      pushError(ctx, path, jsonPointer, "schema", "invalid 'anyOf' in schema");
    } else {
      let matched = 0;
      const branchHints: string[] = [];
      for (let i = 0; i < schema.anyOf.length; i += 1) {
        const subCtx: ValidationContext = {
          errors: [],
          maxErrors: 4,
          visitedNodes: ctx.visitedNodes,
          truncated: false,
        };
        validateNode(
          value,
          schema.anyOf[i],
          path,
          jsonPointer,
          depth + 1,
          subCtx,
        );
        ctx.visitedNodes = subCtx.visitedNodes;
        if (subCtx.errors.length === 0) {
          matched += 1;
          break;
        }
        if (branchHints.length < 3 && subCtx.errors[0]) {
          branchHints.push(`option[${i}]: ${subCtx.errors[0].message}`);
        }
      }
      if (matched === 0) {
        const hintSuffix =
          branchHints.length > 0 ? ` (${branchHints.join("; ")})` : "";
        pushError(
          ctx,
          path,
          jsonPointer,
          "anyOf",
          `expected value to match at least 1 schema in anyOf${hintSuffix}`,
        );
      }
    }
  }

  // 11. 组合器：`oneOf`
  if (schema.oneOf !== undefined) {
    if (!Array.isArray(schema.oneOf) || schema.oneOf.length === 0) {
      pushError(ctx, path, jsonPointer, "schema", "invalid 'oneOf' in schema");
    } else {
      const matchedIndices: number[] = [];
      const branchHints: string[] = [];
      for (let i = 0; i < schema.oneOf.length; i += 1) {
        const subCtx: ValidationContext = {
          errors: [],
          maxErrors: 4,
          visitedNodes: ctx.visitedNodes,
          truncated: false,
        };
        validateNode(
          value,
          schema.oneOf[i],
          path,
          jsonPointer,
          depth + 1,
          subCtx,
        );
        ctx.visitedNodes = subCtx.visitedNodes;
        if (subCtx.errors.length === 0) {
          matchedIndices.push(i);
        } else if (branchHints.length < 3 && subCtx.errors[0]) {
          branchHints.push(`option[${i}]: ${subCtx.errors[0].message}`);
        }
      }
      if (matchedIndices.length === 0) {
        const hintSuffix =
          branchHints.length > 0 ? ` (${branchHints.join("; ")})` : "";
        pushError(
          ctx,
          path,
          jsonPointer,
          "oneOf",
          `expected value to match exactly 1 schema in oneOf, matched 0${hintSuffix}`,
        );
      } else if (matchedIndices.length > 1) {
        pushError(
          ctx,
          path,
          jsonPointer,
          "oneOf",
          `expected value to match exactly 1 schema in oneOf, matched ${matchedIndices.length} (options: ${matchedIndices.join(", ")})`,
        );
      }
    }
  }
}

/**
 * 确定性键序 JSON 序列化（递归按字典序排序对象键并跳过原型污染键）。
 */
function canonicalJsonStringify(value: unknown, depth = 0): string {
  if (depth > STRUCTURED_OUTPUT_MAX_DEPTH) {
    return '"<max-depth>"';
  }
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item, depth + 1)).join(",")}]`;
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value)
      .filter((k) => !PROTOTYPE_POLLUTION_KEYS.has(k))
      .sort();
    const pairs = keys.map(
      (k) =>
        `${JSON.stringify(k)}:${canonicalJsonStringify(value[k], depth + 1)}`,
    );
    return `{${pairs.join(",")}}`;
  }
  return "null";
}

/**
 * 构造确定性、有界、可直接喂给下一轮 LLM 自动修复的 `repairPrompt`。
 */
export function buildStructuredOutputRepairPrompt(
  errors: readonly StructuredOutputValidationError[],
  schema: Record<string, unknown>,
  options: RepairPromptOptions = {},
): string {
  const maxErrors = Math.max(1, Math.min(options.maxErrors ?? 20, 50));
  const maxSchemaChars = Math.max(
    128,
    Math.min(options.maxSchemaChars ?? 2048, 8192),
  );
  const maxTotalChars = Math.max(
    512,
    Math.min(options.maxTotalChars ?? 4096, 16384),
  );

  const shownErrors = errors.slice(0, maxErrors);
  const errorLines = shownErrors.map(
    (err, idx) => `${idx + 1}. ${err.formatted}`,
  );
  if (errors.length > shownErrors.length) {
    errorLines.push(
      `... and ${errors.length - shownErrors.length} additional error(s) omitted.`,
    );
  }

  let canonicalSchema = canonicalJsonStringify(schema);
  canonicalSchema = sanitizeSecrets(canonicalSchema, { preserveDigests: true });
  if (canonicalSchema.length > maxSchemaChars) {
    canonicalSchema = `${canonicalSchema.slice(0, maxSchemaChars - 15)}...<truncated>`;
  }

  const prompt = [
    "Your previous structured output failed strict JSON Schema validation.",
    "Fix ONLY the validation errors listed below and respond with a single valid JSON value conforming strictly to the schema (no markdown code fences, no commentary, no NaN/Infinity).",
    "",
    `Validation errors (${errors.length}):`,
    ...errorLines,
    "",
    "Target JSON Schema:",
    canonicalSchema,
  ].join("\n");

  if (prompt.length > maxTotalChars) {
    return `${prompt.slice(0, maxTotalChars - 15)}...<truncated>`;
  }
  return prompt;
}

/**
 * 严格 Draft 2020-12 子集结构化输出校验入口。
 *
 * - 先对 `payload` 与 `schema` 剥离原型污染键（`__proto__` / `constructor` / `prototype`）；
 * - 校验所有受支持关键字并拒绝 `NaN`/`Infinity`；
 * - 通过时返回 `{ valid: true, errors: [], repairPrompt: null, normalizedPayload }`；
 * - 失败时返回 `{ valid: false, errors, repairPrompt, normalizedPayload: null }`。
 */
export function validateStructuredOutput(
  payload: unknown,
  schema: Record<string, unknown>,
): StructuredOutputValidationResult {
  const ctx: ValidationContext = {
    errors: [],
    maxErrors: STRUCTURED_OUTPUT_MAX_ERRORS,
    visitedNodes: 0,
    truncated: false,
  };

  if (!isPlainRecord(schema)) {
    pushError(
      ctx,
      "$",
      "",
      "schema",
      "root schema must be a plain JSON object",
    );
    return {
      valid: false,
      errors: ctx.errors,
      repairPrompt: buildStructuredOutputRepairPrompt(ctx.errors, {}),
      normalizedPayload: null,
    };
  }

  const cleanSchemaResult = stripPrototypeKeysDeep(schema, 0, new WeakSet());
  if (cleanSchemaResult.ok === false) {
    pushError(
      ctx,
      "$",
      "",
      cleanSchemaResult.keyword,
      cleanSchemaResult.message,
    );
    return {
      valid: false,
      errors: ctx.errors,
      repairPrompt: buildStructuredOutputRepairPrompt(ctx.errors, {}),
      normalizedPayload: null,
    };
  }
  if (!isPlainRecord(cleanSchemaResult.value)) {
    pushError(
      ctx,
      "$",
      "",
      "schema",
      "root schema must be a plain JSON object",
    );
    return {
      valid: false,
      errors: ctx.errors,
      repairPrompt: buildStructuredOutputRepairPrompt(ctx.errors, {}),
      normalizedPayload: null,
    };
  }
  const cleanSchema = cleanSchemaResult.value;

  const cleanPayloadResult = stripPrototypeKeysDeep(payload, 0, new WeakSet());
  if (cleanPayloadResult.ok === false) {
    pushError(
      ctx,
      "$",
      "",
      cleanPayloadResult.keyword,
      cleanPayloadResult.message,
    );
    return {
      valid: false,
      errors: ctx.errors,
      repairPrompt: buildStructuredOutputRepairPrompt(ctx.errors, cleanSchema),
      normalizedPayload: null,
    };
  }
  const normalized = cleanPayloadResult.value;

  validateNode(normalized, cleanSchema, "$", "", 0, ctx);

  if (ctx.errors.length === 0) {
    return {
      valid: true,
      errors: [],
      repairPrompt: null,
      normalizedPayload: normalized,
    };
  }

  return {
    valid: false,
    errors: ctx.errors,
    repairPrompt: buildStructuredOutputRepairPrompt(ctx.errors, cleanSchema),
    normalizedPayload: null,
  };
}
