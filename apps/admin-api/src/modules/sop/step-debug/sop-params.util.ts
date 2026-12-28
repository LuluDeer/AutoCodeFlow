// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2688 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { dump as yamlDump } from "js-yaml";

import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { scanSopBody } from "../sop-body-scan";
import {
  parseFrontMatterYaml,
  SopFrontMatterError,
  stableStringify,
  validateFrontMatter,
} from "../sop-frontmatter";
import {
  SOP_APPROVER_POLICIES,
  SOP_PARAM_TYPES,
  SOP_SCHEMA_ENFORCEMENTS,
  type SopApproverPolicy,
  type SopCandidateCategory,
  type SopCandidateParamDto,
  type SopOutputSchemaResultDto,
  type SopParameterDto,
  type SopParamType,
  type SopParsedStepDto,
  type SopSchemaEnforcement,
  type SopStaticDiagnosticDto,
  type SopStepGateDto,
  type ValidateSopMarkdownResponseDto,
} from "./dto/sop-step-debug.dto";

const FRONT_MATTER_FENCE_RE = /^---\s*$/;
const FRONT_MATTER_END_RE = /^(?:---|\.\.\.)\s*$/;
const CODE_FENCE_RE = /^\s*(```|~~~)(.*)$/;
const META_FENCE_LANG_RE =
  /^\s*(?:ya?ml)\s+(?:sop:meta|sop-params|sop-gates)\s*$/i;
const META_HTML_START_RE = /^\s*<!--\s*sop:(?:meta|params|gates)\b/i;
const META_HTML_END_RE = /-->\s*$/;

const PARAM_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;
const ENV_REF_NAME_RE = /^[A-Z_][A-Z0-9_]{1,127}$/;
const STEP_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const PLACEHOLDER_RE = /\{\{([^{}]*)\}\}/g;

const SENSITIVE_OBJECT_KEY_RE =
  /(?:^|[_-])(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization|auth[_-]?header)s?$/i;

const FORBIDDEN_PATH_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const NON_STEP_HEADING_SLUGS = new Set([
  "overview",
  "background",
  "summary",
  "introduction",
  "prerequisites",
  "parameters",
  "params",
  "inputs",
  "outputs",
  "acceptance",
  "constraints",
  "notes",
  "references",
  "metadata",
  "概览",
  "背景",
  "前提条件",
  "参数",
  "输入参数",
  "验收标准",
  "约束",
  "备注",
]);

const CORE_FRONTMATTER_KEYS = new Set([
  "target",
  "capabilities",
  "acceptance",
  "constraints",
  "clarification",
]);

const STEP_DEBUG_EXTENSION_KEYS = new Set([
  "parameters",
  "params",
  "stepGates",
  "step_gates",
]);

const VALID_JSON_SCHEMA_TYPES = new Set([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
]);

const RECOGNIZED_JSON_SCHEMA_KEYWORDS = new Set([
  "$schema",
  "$id",
  "$ref",
  "$defs",
  "definitions",
  "title",
  "description",
  "default",
  "type",
  "properties",
  "required",
  "additionalProperties",
  "patternProperties",
  "minProperties",
  "maxProperties",
  "items",
  "prefixItems",
  "minItems",
  "maxItems",
  "uniqueItems",
  "enum",
  "const",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "nullable",
]);

const MAX_SCHEMA_DEPTH = 16;
const MAX_REGEX_LENGTH = 256;
const MAX_REGEX_TEST_VALUE_LENGTH = 4096;
const BRACE_QUANTIFIER_PREFIX_RE = /^\{\d+(?:,\d*)?\}/;

/**
 * 线性时间单遍正则安全检查（防 ReDoS 事件循环阻塞）：
 * - 拒绝反向引用（`\1`–`\9` 及命名 `\k<...>`）；
 * - 拒绝任何量化分组内含分支选择（`|`）、内部量词（`+`、`*`、`?`、`{...}`）或嵌套分组；
 * - 拒绝直接连续叠加的量词。
 */
export function getUnsafeRegexReason(pattern: string): string | null {
  interface GroupFrame {
    hasAlternation: boolean;
    hasQuantifier: boolean;
    hasNestedGroup: boolean;
  }

  const stack: GroupFrame[] = [];
  let inCharClass = false;
  let lastAtomWasGroup = false;
  let lastPoppedGroup: GroupFrame | null = null;
  let lastAtomQuantified = false;

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];

    if (ch === "\\") {
      if (i + 1 >= pattern.length) break;
      const next = pattern[i + 1];
      if (!inCharClass) {
        if (next >= "1" && next <= "9") {
          return "包含反向引用（\\1–\\9），存在正则回溯风险";
        }
        if (next === "k" && pattern[i + 2] === "<") {
          return "包含命名反向引用（\\k<...>），存在正则回溯风险";
        }
      }
      i += 1;
      if (!inCharClass) {
        lastAtomWasGroup = false;
        lastPoppedGroup = null;
        lastAtomQuantified = false;
      }
      continue;
    }

    if (inCharClass) {
      if (ch === "]") {
        inCharClass = false;
        lastAtomWasGroup = false;
        lastPoppedGroup = null;
        lastAtomQuantified = false;
      }
      continue;
    }

    if (ch === "[") {
      inCharClass = true;
      lastAtomWasGroup = false;
      lastPoppedGroup = null;
      lastAtomQuantified = false;
      continue;
    }

    if (ch === "(") {
      if (stack.length > 0) {
        stack[stack.length - 1].hasNestedGroup = true;
      }
      // 跳过非捕获/前后瞻/命名分组前缀，避免把 `(?` 中的 `?` 误判为内部量词
      if (pattern[i + 1] === "?") {
        if (
          pattern.startsWith("?<=", i + 1) ||
          pattern.startsWith("?<!", i + 1)
        ) {
          i += 3;
        } else if (
          pattern.startsWith("?:", i + 1) ||
          pattern.startsWith("?=", i + 1) ||
          pattern.startsWith("?!", i + 1)
        ) {
          i += 2;
        } else if (pattern.startsWith("?<", i + 1)) {
          const closeAngle = pattern.indexOf(">", i + 3);
          if (closeAngle > i + 2) {
            i = closeAngle;
          } else {
            i += 2;
          }
        } else {
          i += 1;
        }
      }
      stack.push({
        hasAlternation: false,
        hasQuantifier: false,
        hasNestedGroup: false,
      });
      lastAtomWasGroup = false;
      lastPoppedGroup = null;
      lastAtomQuantified = false;
      continue;
    }

    if (ch === ")") {
      const frame = stack.pop() ?? null;
      if (frame && stack.length > 0) {
        const parent = stack[stack.length - 1];
        parent.hasNestedGroup = true;
        if (frame.hasQuantifier) parent.hasQuantifier = true;
        if (frame.hasAlternation) parent.hasAlternation = true;
      }
      lastAtomWasGroup = frame !== null;
      lastPoppedGroup = frame;
      lastAtomQuantified = false;
      continue;
    }

    if (ch === "|") {
      if (stack.length > 0) {
        stack[stack.length - 1].hasAlternation = true;
      }
      lastAtomWasGroup = false;
      lastPoppedGroup = null;
      lastAtomQuantified = false;
      continue;
    }

    let isQuantifier = false;
    if (ch === "+" || ch === "*" || ch === "?") {
      isQuantifier = true;
    } else if (ch === "{") {
      const braceMatch = BRACE_QUANTIFIER_PREFIX_RE.exec(pattern.slice(i));
      if (braceMatch) {
        isQuantifier = true;
        i += braceMatch[0].length - 1;
      }
    }

    if (isQuantifier) {
      if (pattern[i + 1] === "?") {
        i += 1;
      }
      if (lastAtomQuantified) {
        return "包含连续叠加量词，存在正则回溯风险";
      }
      if (lastAtomWasGroup && lastPoppedGroup) {
        if (lastPoppedGroup.hasAlternation) {
          return "量化分组内包含分支选择（|），存在正则回溯风险";
        }
        if (lastPoppedGroup.hasQuantifier) {
          return "量化分组内包含嵌套量词，存在正则回溯风险";
        }
        if (lastPoppedGroup.hasNestedGroup) {
          return "量化分组内包含嵌套分组，存在正则回溯风险";
        }
      }
      if (stack.length > 0) {
        stack[stack.length - 1].hasQuantifier = true;
      }
      lastAtomWasGroup = false;
      lastPoppedGroup = null;
      lastAtomQuantified = true;
      continue;
    }

    lastAtomWasGroup = false;
    lastPoppedGroup = null;
    lastAtomQuantified = false;
  }

  return null;
}

const CHINESE_NUMERALS: Readonly<Record<string, number>> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

export interface SplitSopMarkdownResult {
  hasFrontMatter: boolean;
  unclosedFrontMatter: boolean;
  frontMatterYaml: string;
  bodyMarkdown: string;
  bodyStartLine: number;
}

export interface ParsedPlaceholderToken {
  raw: string;
  expression: string;
  kind: "param" | "upstream" | "invalid";
  paramName?: string;
  upstreamStepKey?: string;
  upstreamPath?: string[];
  line: number;
}

export interface ParsedSopStructure {
  frontMatter: Record<string, unknown>;
  bodyMarkdown: string;
  bodyStartLine: number;
  parameters: SopParameterDto[];
  steps: SopParsedStepDto[];
  stepGates: SopStepGateDto[];
  placeholders: ParsedPlaceholderToken[];
  errors: SopStaticDiagnosticDto[];
  warnings: SopStaticDiagnosticDto[];
}

export interface ValidateSopParamsOptions {
  params?: Record<string, unknown>;
  strictDefaults?: boolean;
}

export interface RenderDebugStepInput {
  step: SopParsedStepDto;
  parameters: readonly SopParameterDto[];
  submittedParams?: Record<string, unknown>;
  mockUpstreamOutputs?: Record<string, unknown>;
}

export interface RenderDebugStepResult {
  resolvedPrompt: string;
  missingParams: string[];
  warnings: string[];
  secretsRedacted: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function isEmptyRequiredValue(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string" && value.trim().length === 0) return true;
  return false;
}

function extractYamlErrorLine(message: string): number | undefined {
  const match = /at line (\d+)/i.exec(message) ?? /\((\d+):\d+\)/.exec(message);
  if (!match) return undefined;
  const line = Number(match[1]);
  return Number.isInteger(line) && line >= 1 ? line : undefined;
}

/**
 * 将完整 SOP Markdown 拆分为 YAML front-matter 与正文（保留 1-based 行号映射）。
 */
export function splitSopMarkdownForDebug(raw: string): SplitSopMarkdownResult {
  const normalized = normalizeNewlines(raw);
  const lines = normalized.length === 0 ? [] : normalized.split("\n");

  if (lines.length === 0 || !FRONT_MATTER_FENCE_RE.test(lines[0])) {
    return {
      hasFrontMatter: false,
      unclosedFrontMatter: false,
      frontMatterYaml: "",
      bodyMarkdown: normalized,
      bodyStartLine: 1,
    };
  }

  let closingIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (FRONT_MATTER_END_RE.test(lines[i])) {
      closingIdx = i;
      break;
    }
  }

  if (closingIdx === -1) {
    return {
      hasFrontMatter: true,
      unclosedFrontMatter: true,
      frontMatterYaml: lines.slice(1).join("\n"),
      bodyMarkdown: "",
      bodyStartLine: lines.length + 1,
    };
  }

  return {
    hasFrontMatter: true,
    unclosedFrontMatter: false,
    frontMatterYaml: lines.slice(1, closingIdx).join("\n"),
    bodyMarkdown: lines.slice(closingIdx + 1).join("\n"),
    bodyStartLine: closingIdx + 2,
  };
}

/**
 * 解包可选 `sop:` 顶层包裹层，兼容平铺与嵌套两种 front-matter 写法。
 */
export function unwrapFrontMatterObject(
  raw: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!isPlainObject(raw)) return {};
  if (isPlainObject(raw.sop)) {
    const merged: Record<string, unknown> = {
      ...(raw.sop as Record<string, unknown>),
    };
    for (const [key, value] of Object.entries(raw)) {
      if (key !== "sop" && merged[key] === undefined) {
        merged[key] = value;
      }
    }
    return merged;
  }
  return { ...raw };
}

/**
 * 将数据库中分离保存的 frontMatterJson + bodyMarkdown 确定性组装为完整 SOP Markdown。
 */
export function assembleCanonicalSopMarkdown(
  frontMatterJson: Record<string, unknown> | null | undefined,
  bodyMarkdown: string | null | undefined,
): string {
  const fm = unwrapFrontMatterObject(frontMatterJson);
  const body = normalizeNewlines(bodyMarkdown ?? "");
  if (Object.keys(fm).length === 0) return body;

  const yaml = yamlDump(fm, {
    sortKeys: false,
    lineWidth: -1,
    noRefs: true,
  }).trimEnd();

  return body.length > 0 ? `---\n${yaml}\n---\n${body}` : `---\n${yaml}\n---`;
}

interface InlineMetaExtraction {
  metaObjects: Record<string, unknown>[];
  excludedBodyLineIndices: Set<number>;
  errors: SopStaticDiagnosticDto[];
}

/**
 * 提取正文中可选的内联元信息块（`<!-- sop:meta ... -->` 或 ````yaml sop:meta` / `sop-params` / `sop-gates`），
 * 使严格核心 front-matter 校验不受影响的同时支持零迁移携带参数与步骤闸门定义。
 */
function extractInlineMetaBlocks(
  bodyLines: readonly string[],
  bodyStartLine: number,
): InlineMetaExtraction {
  const metaObjects: Record<string, unknown>[] = [];
  const excludedBodyLineIndices = new Set<number>();
  const errors: SopStaticDiagnosticDto[] = [];

  let i = 0;
  while (i < bodyLines.length) {
    const line = bodyLines[i];

    // 1. HTML comment block: <!-- sop:meta ... -->
    if (META_HTML_START_RE.test(line)) {
      const startIdx = i;
      const contentLines: string[] = [];
      let endIdx = -1;
      const afterStart = line.replace(META_HTML_START_RE, "");
      if (META_HTML_END_RE.test(afterStart)) {
        endIdx = i;
        contentLines.push(afterStart.replace(META_HTML_END_RE, ""));
      } else {
        if (afterStart.trim().length > 0) contentLines.push(afterStart);
        for (let j = i + 1; j < bodyLines.length; j += 1) {
          if (META_HTML_END_RE.test(bodyLines[j])) {
            endIdx = j;
            const beforeEnd = bodyLines[j].replace(META_HTML_END_RE, "");
            if (beforeEnd.trim().length > 0) contentLines.push(beforeEnd);
            break;
          }
          contentLines.push(bodyLines[j]);
        }
      }

      const blockEnd = endIdx === -1 ? bodyLines.length - 1 : endIdx;
      for (let k = startIdx; k <= blockEnd; k += 1) {
        excludedBodyLineIndices.add(k);
      }

      const yamlText = contentLines.join("\n").trim();
      if (yamlText.length > 0) {
        try {
          metaObjects.push(
            unwrapFrontMatterObject(parseFrontMatterYaml(yamlText)),
          );
        } catch (err) {
          errors.push({
            code: "SOP_META_BLOCK_YAML_INVALID",
            severity: "error",
            line: bodyStartLine + startIdx,
            message: `内联 sop:meta 块 YAML 无效：${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
      i = blockEnd + 1;
      continue;
    }

    // 2. Fenced meta block: ```yaml sop:meta / sop-params / sop-gates
    const fenceMatch = CODE_FENCE_RE.exec(line);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const info = fenceMatch[2] ?? "";
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (META_FENCE_LANG_RE.test(info)) {
        const startIdx = i;
        let endIdx = bodyLines.length - 1;
        const inner: string[] = [];
        for (let j = i + 1; j < bodyLines.length; j += 1) {
          if (closeRe.test(bodyLines[j])) {
            endIdx = j;
            break;
          }
          inner.push(bodyLines[j]);
        }
        for (let k = startIdx; k <= endIdx; k += 1) {
          excludedBodyLineIndices.add(k);
        }
        const yamlText = inner.join("\n").trim();
        if (yamlText.length > 0) {
          try {
            const parsed = parseFrontMatterYaml(yamlText);
            metaObjects.push(unwrapFrontMatterObject(parsed));
          } catch (err) {
            errors.push({
              code: "SOP_META_BLOCK_YAML_INVALID",
              severity: "error",
              line: bodyStartLine + startIdx,
              message: `内联元数据代码块 YAML 无效：${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
        i = endIdx + 1;
        continue;
      }

      // Skip normal fenced code block so comments inside aren't treated as meta blocks
      let endIdx = bodyLines.length - 1;
      for (let j = i + 1; j < bodyLines.length; j += 1) {
        if (closeRe.test(bodyLines[j])) {
          endIdx = j;
          break;
        }
      }
      i = endIdx + 1;
      continue;
    }

    i += 1;
  }

  return { metaObjects, excludedBodyLineIndices, errors };
}

/**
 * 校验 JSON Schema 定义本身是否合法（支持 Draft-07 / 2020-12 常用子集，带深度与 ReDoS 防护）。
 */
export function validateJsonSchemaDefinition(
  schema: unknown,
  path = "outputSchema",
  depth = 0,
): string[] {
  const issues: string[] = [];

  if (depth > MAX_SCHEMA_DEPTH) {
    issues.push(`${path} 嵌套层级超过上限（最大 ${MAX_SCHEMA_DEPTH} 层）`);
    return issues;
  }

  if (!isPlainObject(schema)) {
    issues.push(`${path} 必须是 JSON Schema 对象`);
    return issues;
  }

  const keys = Object.keys(schema);
  if (
    keys.length > 0 &&
    !keys.some((k) => RECOGNIZED_JSON_SCHEMA_KEYWORDS.has(k))
  ) {
    issues.push(
      `${path} 不包含任何有效 JSON Schema 关键字（收到字段：${keys.slice(0, 5).join(", ")}）`,
    );
    return issues;
  }

  if (schema.type !== undefined) {
    if (typeof schema.type === "string") {
      if (!VALID_JSON_SCHEMA_TYPES.has(schema.type)) {
        issues.push(
          `${path}.type 值 "${schema.type}" 不合法（允许：${Array.from(VALID_JSON_SCHEMA_TYPES).join(" | ")}）`,
        );
      }
    } else if (Array.isArray(schema.type)) {
      if (schema.type.length === 0) {
        issues.push(`${path}.type 数组不能为空`);
      } else {
        const seen = new Set<string>();
        for (const t of schema.type) {
          if (typeof t !== "string" || !VALID_JSON_SCHEMA_TYPES.has(t)) {
            issues.push(`${path}.type 包含非法类型 "${String(t)}"`);
          } else if (seen.has(t)) {
            issues.push(`${path}.type 包含重复类型 "${t}"`);
          } else {
            seen.add(t);
          }
        }
      }
    } else {
      issues.push(`${path}.type 必须是合法类型字符串或类型字符串数组`);
    }
  }

  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) {
      issues.push(`${path}.properties 必须是对象映射`);
    } else {
      for (const [propName, propSchema] of Object.entries(schema.properties)) {
        issues.push(
          ...validateJsonSchemaDefinition(
            propSchema,
            `${path}.properties.${propName}`,
            depth + 1,
          ),
        );
      }
    }
  }

  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) {
      issues.push(`${path}.required 必须是字符串数组`);
    } else {
      const seen = new Set<string>();
      for (const reqKey of schema.required) {
        if (typeof reqKey !== "string" || reqKey.trim().length === 0) {
          issues.push(`${path}.required 元素必须是非空字符串`);
        } else if (seen.has(reqKey)) {
          issues.push(`${path}.required 包含重复字段 "${reqKey}"`);
        } else {
          seen.add(reqKey);
        }
      }
    }
  }

  if (schema.additionalProperties !== undefined) {
    if (typeof schema.additionalProperties !== "boolean") {
      issues.push(
        ...validateJsonSchemaDefinition(
          schema.additionalProperties,
          `${path}.additionalProperties`,
          depth + 1,
        ),
      );
    }
  }

  if (schema.items !== undefined) {
    if (Array.isArray(schema.items)) {
      schema.items.forEach((itemSchema, idx) => {
        issues.push(
          ...validateJsonSchemaDefinition(
            itemSchema,
            `${path}.items[${idx}]`,
            depth + 1,
          ),
        );
      });
    } else {
      issues.push(
        ...validateJsonSchemaDefinition(
          schema.items,
          `${path}.items`,
          depth + 1,
        ),
      );
    }
  }

  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      issues.push(`${path}.enum 必须是非空数组`);
    }
  }

  for (const numKey of [
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
  ] as const) {
    const val = schema[numKey];
    if (val !== undefined) {
      if (typeof val !== "number" || !Number.isFinite(val)) {
        issues.push(`${path}.${numKey} 必须是有限数字`);
      } else if (numKey === "multipleOf" && val <= 0) {
        issues.push(`${path}.multipleOf 必须大于 0`);
      }
    }
  }

  if (
    typeof schema.minimum === "number" &&
    typeof schema.maximum === "number" &&
    schema.minimum > schema.maximum
  ) {
    issues.push(`${path}.minimum 不能大于 maximum`);
  }

  for (const intKey of [
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "minProperties",
    "maxProperties",
  ] as const) {
    const val = schema[intKey];
    if (val !== undefined) {
      if (typeof val !== "number" || !Number.isInteger(val) || val < 0) {
        issues.push(`${path}.${intKey} 必须是非负整数`);
      }
    }
  }

  if (
    typeof schema.minLength === "number" &&
    typeof schema.maxLength === "number" &&
    schema.minLength > schema.maxLength
  ) {
    issues.push(`${path}.minLength 不能大于 maxLength`);
  }

  if (
    typeof schema.minItems === "number" &&
    typeof schema.maxItems === "number" &&
    schema.minItems > schema.maxItems
  ) {
    issues.push(`${path}.minItems 不能大于 maxItems`);
  }

  if (
    typeof schema.minProperties === "number" &&
    typeof schema.maxProperties === "number" &&
    schema.minProperties > schema.maxProperties
  ) {
    issues.push(`${path}.minProperties 不能大于 maxProperties`);
  }

  if (
    schema.uniqueItems !== undefined &&
    typeof schema.uniqueItems !== "boolean"
  ) {
    issues.push(`${path}.uniqueItems 必须是布尔值`);
  }

  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string") {
      issues.push(`${path}.pattern 必须是正则表达式字符串`);
    } else if (schema.pattern.length > MAX_REGEX_LENGTH) {
      issues.push(
        `${path}.pattern 长度超过上限（最大 ${MAX_REGEX_LENGTH} 字符）`,
      );
    } else {
      const unsafeReason = getUnsafeRegexReason(schema.pattern);
      if (unsafeReason) {
        issues.push(`${path}.pattern ${unsafeReason}`);
      } else {
        try {
          new RegExp(schema.pattern);
        } catch (err) {
          issues.push(
            `${path}.pattern 正则表达式语法无效：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  for (const combKey of ["allOf", "anyOf", "oneOf"] as const) {
    const val = schema[combKey];
    if (val !== undefined) {
      if (!Array.isArray(val) || val.length === 0) {
        issues.push(`${path}.${combKey} 必须是非空 Schema 数组`);
      } else {
        val.forEach((sub, idx) => {
          issues.push(
            ...validateJsonSchemaDefinition(
              sub,
              `${path}.${combKey}[${idx}]`,
              depth + 1,
            ),
          );
        });
      }
    }
  }

  if (schema.not !== undefined) {
    issues.push(
      ...validateJsonSchemaDefinition(schema.not, `${path}.not`, depth + 1),
    );
  }

  return issues;
}

function matchesJsonType(value: unknown, typeName: string): boolean {
  switch (typeName) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    default:
      return false;
  }
}

function describeJsonValueType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function validateStringFormat(value: string, format: string): boolean {
  switch (format) {
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    case "uuid":
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        value,
      );
    case "uri":
    case "url":
      try {
        const parsed = new URL(value);
        return parsed.protocol.length > 0;
      } catch {
        return false;
      }
    case "date":
      return (
        /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
      );
    case "date-time":
      return (
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value) &&
        !Number.isNaN(Date.parse(value))
      );
    case "ipv4":
      return /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(
        value,
      );
    default:
      return true;
  }
}

function collectValueSchemaViolations(
  value: unknown,
  schema: Record<string, unknown>,
  path = "$",
  depth = 0,
): string[] {
  const violations: string[] = [];
  if (depth > MAX_SCHEMA_DEPTH) return violations;

  if (schema.nullable === true && value === null) {
    return violations;
  }

  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type)
      ? (schema.type as string[])
      : [schema.type as string];
    if (!allowed.some((t) => matchesJsonType(value, t))) {
      violations.push(
        `${path}: 期望类型 ${allowed.join(" | ")}，实际为 ${describeJsonValueType(value)}`,
      );
      return violations;
    }
  }

  if (schema.const !== undefined) {
    if (stableStringify(value) !== stableStringify(schema.const)) {
      violations.push(
        `${path}: 期望常量值 ${JSON.stringify(schema.const)}，实际为 ${JSON.stringify(value)}`,
      );
    }
  }

  if (Array.isArray(schema.enum)) {
    const serialized = stableStringify(value);
    const matched = schema.enum.some(
      (opt) => stableStringify(opt) === serialized,
    );
    if (!matched) {
      violations.push(
        `${path}: 值不在枚举集合 [${schema.enum.map((x) => JSON.stringify(x)).join(", ")}] 内`,
      );
    }
  }

  if (typeof value === "string") {
    if (
      typeof schema.minLength === "number" &&
      value.length < schema.minLength
    ) {
      violations.push(
        `${path}: 字符串长度 ${value.length} 小于 minLength=${schema.minLength}`,
      );
    }
    if (
      typeof schema.maxLength === "number" &&
      value.length > schema.maxLength
    ) {
      violations.push(
        `${path}: 字符串长度 ${value.length} 超过 maxLength=${schema.maxLength}`,
      );
    }
    if (
      typeof schema.pattern === "string" &&
      schema.pattern.length <= MAX_REGEX_LENGTH &&
      getUnsafeRegexReason(schema.pattern) === null
    ) {
      if (value.length > MAX_REGEX_TEST_VALUE_LENGTH) {
        violations.push(
          `${path}: 字符串长度 ${value.length} 超过正则校验上限（最大 ${MAX_REGEX_TEST_VALUE_LENGTH} 字符）`,
        );
      } else {
        try {
          const re = new RegExp(schema.pattern);
          if (!re.test(value)) {
            violations.push(`${path}: 字符串不匹配正则 /${schema.pattern}/`);
          }
        } catch {
          // Invalid regex is caught by validateJsonSchemaDefinition
        }
      }
    }
    if (
      typeof schema.format === "string" &&
      !validateStringFormat(value, schema.format)
    ) {
      violations.push(`${path}: 字符串不符合 format="${schema.format}" 格式`);
    }
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      violations.push(`${path}: 数值 ${value} 小于 minimum=${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      violations.push(`${path}: 数值 ${value} 大于 maximum=${schema.maximum}`);
    }
    if (
      typeof schema.exclusiveMinimum === "number" &&
      value <= schema.exclusiveMinimum
    ) {
      violations.push(
        `${path}: 数值 ${value} 必须严格大于 exclusiveMinimum=${schema.exclusiveMinimum}`,
      );
    }
    if (
      typeof schema.exclusiveMaximum === "number" &&
      value >= schema.exclusiveMaximum
    ) {
      violations.push(
        `${path}: 数值 ${value} 必须严格小于 exclusiveMaximum=${schema.exclusiveMaximum}`,
      );
    }
    if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
      const ratio = value / schema.multipleOf;
      if (Math.abs(ratio - Math.round(ratio)) > 1e-9) {
        violations.push(
          `${path}: 数值 ${value} 不是 ${schema.multipleOf} 的倍数`,
        );
      }
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      violations.push(
        `${path}: 数组长度 ${value.length} 小于 minItems=${schema.minItems}`,
      );
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      violations.push(
        `${path}: 数组长度 ${value.length} 大于 maxItems=${schema.maxItems}`,
      );
    }
    if (schema.uniqueItems === true) {
      const seen = new Set<string>();
      for (let i = 0; i < value.length; i += 1) {
        const key = stableStringify(value[i]);
        if (seen.has(key)) {
          violations.push(
            `${path}[${i}]: 数组存在重复元素（uniqueItems=true）`,
          );
          break;
        }
        seen.add(key);
      }
    }
    if (isPlainObject(schema.items)) {
      value.forEach((item, idx) => {
        violations.push(
          ...collectValueSchemaViolations(
            item,
            schema.items as Record<string, unknown>,
            `${path}[${idx}]`,
            depth + 1,
          ),
        );
      });
    } else if (Array.isArray(schema.items)) {
      schema.items.forEach((tupleSchema, idx) => {
        if (idx < value.length && isPlainObject(tupleSchema)) {
          violations.push(
            ...collectValueSchemaViolations(
              value[idx],
              tupleSchema,
              `${path}[${idx}]`,
              depth + 1,
            ),
          );
        }
      });
    }
  }

  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (
      typeof schema.minProperties === "number" &&
      keys.length < schema.minProperties
    ) {
      violations.push(
        `${path}: 字段数量 ${keys.length} 小于 minProperties=${schema.minProperties}`,
      );
    }
    if (
      typeof schema.maxProperties === "number" &&
      keys.length > schema.maxProperties
    ) {
      violations.push(
        `${path}: 字段数量 ${keys.length} 超过 maxProperties=${schema.maxProperties}`,
      );
    }

    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (
          typeof req === "string" &&
          (!Object.prototype.hasOwnProperty.call(value, req) ||
            value[req] === undefined)
        ) {
          violations.push(`${path}: 缺少必填字段 "${req}"`);
        }
      }
    }

    const props = isPlainObject(schema.properties)
      ? (schema.properties as Record<string, unknown>)
      : {};

    for (const [k, v] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        const propSchema = props[k];
        if (isPlainObject(propSchema)) {
          violations.push(
            ...collectValueSchemaViolations(
              v,
              propSchema,
              `${path}.${k}`,
              depth + 1,
            ),
          );
        }
      } else if (schema.additionalProperties === false) {
        violations.push(
          `${path}.${k}: 不允许未声明的额外字段（additionalProperties=false）`,
        );
      } else if (isPlainObject(schema.additionalProperties)) {
        violations.push(
          ...collectValueSchemaViolations(
            v,
            schema.additionalProperties,
            `${path}.${k}`,
            depth + 1,
          ),
        );
      }
    }
  }

  if (Array.isArray(schema.allOf)) {
    schema.allOf.forEach((sub, idx) => {
      if (isPlainObject(sub)) {
        violations.push(
          ...collectValueSchemaViolations(
            value,
            sub,
            `${path}(allOf[${idx}])`,
            depth + 1,
          ),
        );
      }
    });
  }

  if (Array.isArray(schema.anyOf)) {
    const anyPassed = schema.anyOf.some(
      (sub) =>
        isPlainObject(sub) &&
        collectValueSchemaViolations(value, sub, path, depth + 1).length === 0,
    );
    if (!anyPassed) {
      violations.push(`${path}: 未满足 anyOf 中任一分支契约`);
    }
  }

  if (Array.isArray(schema.oneOf)) {
    const matchCount = schema.oneOf.filter(
      (sub) =>
        isPlainObject(sub) &&
        collectValueSchemaViolations(value, sub, path, depth + 1).length === 0,
    ).length;
    if (matchCount !== 1) {
      violations.push(
        `${path}: 需恰好满足 oneOf 中 1 个分支，实际匹配 ${matchCount} 个`,
      );
    }
  }

  if (isPlainObject(schema.not)) {
    const notViolations = collectValueSchemaViolations(
      value,
      schema.not,
      path,
      depth + 1,
    );
    if (notViolations.length === 0) {
      violations.push(`${path}: 不得满足 not 禁止的契约`);
    }
  }

  return violations;
}

/**
 * 按步骤闸门的 `schemaEnforcement`（strict / warn / ignore）校验示例输出。
 */
export function validateValueAgainstJsonSchema(
  value: unknown,
  schema: Record<string, unknown>,
  enforcement: SopSchemaEnforcement,
): SopOutputSchemaResultDto {
  if (enforcement === "ignore") {
    return {
      checked: false,
      enforcement: "ignore",
      valid: true,
      blocked: false,
      errors: [],
      warnings: [],
    };
  }

  const schemaIssues = validateJsonSchemaDefinition(schema);
  if (schemaIssues.length > 0) {
    const msgs = schemaIssues.map((m) => `outputSchema 定义无效：${m}`);
    return {
      checked: true,
      enforcement,
      valid: false,
      blocked: enforcement === "strict",
      errors: enforcement === "strict" ? msgs : [],
      warnings: enforcement === "warn" ? msgs : [],
    };
  }

  const violations = collectValueSchemaViolations(value, schema);
  if (violations.length === 0) {
    return {
      checked: true,
      enforcement,
      valid: true,
      blocked: false,
      errors: [],
      warnings: [],
    };
  }

  if (enforcement === "strict") {
    return {
      checked: true,
      enforcement: "strict",
      valid: false,
      blocked: true,
      errors: violations,
      warnings: [],
    };
  }

  return {
    checked: true,
    enforcement: "warn",
    valid: false,
    blocked: false,
    errors: [],
    warnings: violations,
  };
}

/**
 * 解析并校验 `parameters[]` 定义（支持数组与以参数名为键的对象映射两种写法）。
 */
export function parseSopParameters(rawParameters: unknown): {
  parameters: SopParameterDto[];
  errors: SopStaticDiagnosticDto[];
  warnings: SopStaticDiagnosticDto[];
} {
  const parameters: SopParameterDto[] = [];
  const errors: SopStaticDiagnosticDto[] = [];
  const warnings: SopStaticDiagnosticDto[] = [];

  if (rawParameters === undefined || rawParameters === null) {
    return { parameters, errors, warnings };
  }

  const entries: Array<{ item: unknown; fallbackName?: string; idx: number }> =
    [];
  if (Array.isArray(rawParameters)) {
    rawParameters.forEach((item, idx) => entries.push({ item, idx }));
  } else if (isPlainObject(rawParameters)) {
    Object.entries(rawParameters).forEach(([k, item], idx) => {
      entries.push({ item, fallbackName: k, idx });
    });
  } else {
    errors.push({
      code: "SOP_PARAM_INVALID_ENTRY",
      severity: "error",
      message: "front-matter parameters 必须是参数定义数组或对象映射",
    });
    return { parameters, errors, warnings };
  }

  const seenNames = new Set<string>();

  for (const { item, fallbackName, idx } of entries) {
    if (!isPlainObject(item)) {
      errors.push({
        code: "SOP_PARAM_INVALID_ENTRY",
        severity: "error",
        message: `parameters[${idx}] 必须是对象`,
      });
      continue;
    }

    const rawName =
      typeof item.name === "string"
        ? item.name.trim()
        : (fallbackName?.trim() ?? "");

    if (!rawName || !PARAM_NAME_RE.test(rawName)) {
      errors.push({
        code: "SOP_PARAM_INVALID_NAME",
        severity: "error",
        paramName: rawName || undefined,
        message: `parameters[${idx}].name "${rawName}" 不合法（需字母或下划线开头，仅含字母/数字/下划线/连字符，最多 64 字符）`,
      });
      continue;
    }

    if (seenNames.has(rawName)) {
      errors.push({
        code: "SOP_PARAM_DUPLICATE_NAME",
        severity: "error",
        paramName: rawName,
        message: `参数 "${rawName}" 重复定义`,
      });
      continue;
    }
    seenNames.add(rawName);

    const rawType = item.type === undefined ? "text" : item.type;
    let paramType: SopParamType = "text";
    if (
      typeof rawType === "string" &&
      (SOP_PARAM_TYPES as readonly string[]).includes(rawType)
    ) {
      paramType = rawType as SopParamType;
    } else {
      errors.push({
        code: "SOP_PARAM_INVALID_TYPE",
        severity: "error",
        paramName: rawName,
        message: `参数 "${rawName}" 的类型 "${String(rawType)}" 不合法（允许：${SOP_PARAM_TYPES.join(" | ")}）`,
      });
    }

    const label =
      typeof item.label === "string" && item.label.trim().length > 0
        ? item.label.trim()
        : rawName;

    const required = Boolean(item.required);

    let options: string[] | undefined;
    if (item.options !== undefined) {
      if (Array.isArray(item.options)) {
        options = item.options
          .map((opt) => {
            if (typeof opt === "string") return opt;
            if (typeof opt === "number" || typeof opt === "boolean") {
              return String(opt);
            }
            if (isPlainObject(opt) && typeof opt.value === "string") {
              return opt.value;
            }
            return null;
          })
          .filter((v): v is string => v !== null && v.length > 0);
      } else {
        errors.push({
          code: "SOP_PARAM_SELECT_OPTIONS_REQUIRED",
          severity: "error",
          paramName: rawName,
          message: `参数 "${rawName}" 的 options 必须是字符串数组`,
        });
      }
    }

    if (paramType === "select" && (!options || options.length === 0)) {
      errors.push({
        code: "SOP_PARAM_SELECT_OPTIONS_REQUIRED",
        severity: "error",
        paramName: rawName,
        message: `select 类型参数 "${rawName}" 必须声明非空 options 选项列表`,
      });
    }

    let defaultVal: string | number | boolean | null | undefined = undefined;
    const rawDefault =
      item.default !== undefined ? item.default : item.defaultValue;
    if (rawDefault !== undefined) {
      if (rawDefault === null) {
        defaultVal = null;
      } else if (
        typeof rawDefault === "string" ||
        typeof rawDefault === "number" ||
        typeof rawDefault === "boolean"
      ) {
        defaultVal = rawDefault;
        const typeErr = checkParamValueType(
          rawName,
          paramType,
          rawDefault,
          options,
          true,
        );
        if (typeErr) {
          errors.push(typeErr);
        }
      } else {
        errors.push({
          code: "SOP_PARAM_DEFAULT_TYPE_MISMATCH",
          severity: "error",
          paramName: rawName,
          message: `参数 "${rawName}" 的默认值必须是标量（string / number / boolean / null）`,
        });
      }
    }

    const def: SopParameterDto = {
      name: rawName,
      label,
      type: paramType,
      required,
      ...(defaultVal !== undefined ? { default: defaultVal } : {}),
      ...(options !== undefined ? { options } : {}),
      ...(typeof item.description === "string" && item.description.trim()
        ? { description: item.description.trim() }
        : {}),
      ...(typeof item.placeholder === "string" && item.placeholder.trim()
        ? { placeholder: item.placeholder.trim() }
        : {}),
    };

    parameters.push(def);
  }

  return { parameters, errors, warnings };
}

function checkParamValueType(
  paramName: string,
  paramType: SopParamType,
  value: unknown,
  options: readonly string[] | undefined,
  isDefault: boolean,
): SopStaticDiagnosticDto | null {
  const codeMismatch = isDefault
    ? "SOP_PARAM_DEFAULT_TYPE_MISMATCH"
    : "SOP_PARAM_VALUE_INVALID";
  const label = isDefault ? "默认值" : "参数值";

  switch (paramType) {
    case "number": {
      const ok =
        (typeof value === "number" && Number.isFinite(value)) ||
        (!isDefault &&
          typeof value === "string" &&
          value.trim().length > 0 &&
          Number.isFinite(Number(value)));
      if (!ok) {
        return {
          code: codeMismatch,
          severity: "error",
          paramName,
          message: `number 类型参数 "${paramName}" 的${label}必须是有限数值`,
        };
      }
      return null;
    }
    case "boolean": {
      const ok =
        typeof value === "boolean" ||
        (!isDefault && (value === "true" || value === "false"));
      if (!ok) {
        return {
          code: codeMismatch,
          severity: "error",
          paramName,
          message: `boolean 类型参数 "${paramName}" 的${label}必须是布尔值`,
        };
      }
      return null;
    }
    case "select": {
      const strVal =
        typeof value === "string"
          ? value
          : typeof value === "number" || typeof value === "boolean"
            ? String(value)
            : null;
      if (strVal === null) {
        return {
          code: codeMismatch,
          severity: "error",
          paramName,
          message: `select 类型参数 "${paramName}" 的${label}必须是字符串`,
        };
      }
      if (options && options.length > 0 && !options.includes(strVal)) {
        return {
          code: isDefault
            ? "SOP_PARAM_DEFAULT_NOT_IN_OPTIONS"
            : "SOP_PARAM_VALUE_INVALID",
          severity: "error",
          paramName,
          message: `select 类型参数 "${paramName}" 的${label} "${strVal}" 不在允许选项 [${options.join(", ")}] 内`,
        };
      }
      return null;
    }
    case "env_ref":
    case "text":
    case "textarea": {
      if (typeof value !== "string") {
        return {
          code: codeMismatch,
          severity: "error",
          paramName,
          message: `${paramType} 类型参数 "${paramName}" 的${label}必须是字符串`,
        };
      }
      return null;
    }
  }
}

/**
 * 解析并校验 `stepGates[]` 定义。
 */
export function parseSopStepGates(rawStepGates: unknown): {
  stepGates: SopStepGateDto[];
  errors: SopStaticDiagnosticDto[];
  warnings: SopStaticDiagnosticDto[];
} {
  const stepGates: SopStepGateDto[] = [];
  const errors: SopStaticDiagnosticDto[] = [];
  const warnings: SopStaticDiagnosticDto[] = [];

  if (rawStepGates === undefined || rawStepGates === null) {
    return { stepGates, errors, warnings };
  }

  if (!Array.isArray(rawStepGates)) {
    errors.push({
      code: "SOP_STEP_GATE_INVALID_ENTRY",
      severity: "error",
      message: "front-matter stepGates 必须是步骤闸门定义数组",
    });
    return { stepGates, errors, warnings };
  }

  const seenKeys = new Set<string>();

  rawStepGates.forEach((entry, idx) => {
    if (!isPlainObject(entry)) {
      errors.push({
        code: "SOP_STEP_GATE_INVALID_ENTRY",
        severity: "error",
        message: `stepGates[${idx}] 必须是对象`,
      });
      return;
    }

    const rawStepKey = entry.stepKey ?? entry.step_key;
    const stepKey = typeof rawStepKey === "string" ? rawStepKey.trim() : "";

    if (!stepKey) {
      errors.push({
        code: "SOP_STEP_GATE_INVALID_ENTRY",
        severity: "error",
        message: `stepGates[${idx}].stepKey 必须是非空字符串`,
      });
      return;
    }

    if (seenKeys.has(stepKey)) {
      errors.push({
        code: "SOP_STEP_GATE_DUPLICATE",
        severity: "error",
        stepKey,
        message: `stepGates 中存在重复的 stepKey "${stepKey}"`,
      });
      return;
    }
    seenKeys.add(stepKey);

    const rawRequireApproval = entry.requireApproval ?? entry.require_approval;
    const requireApproval = Boolean(rawRequireApproval);

    const rawPolicy = entry.approverPolicy ?? entry.approver_policy ?? "owner";
    let approverPolicy: SopApproverPolicy = "owner";
    if (
      typeof rawPolicy === "string" &&
      (SOP_APPROVER_POLICIES as readonly string[]).includes(rawPolicy)
    ) {
      approverPolicy = rawPolicy as SopApproverPolicy;
    } else {
      errors.push({
        code: "SOP_STEP_GATE_INVALID_APPROVER_POLICY",
        severity: "error",
        stepKey,
        message: `stepGates["${stepKey}"].approverPolicy "${String(rawPolicy)}" 不合法（允许：${SOP_APPROVER_POLICIES.join(" | ")}）`,
      });
    }

    const rawTimeout = entry.timeoutMinutes ?? entry.timeout_minutes ?? 30;
    let timeoutMinutes = 30;
    if (
      typeof rawTimeout === "number" &&
      Number.isFinite(rawTimeout) &&
      rawTimeout >= 1 &&
      rawTimeout <= 10_080
    ) {
      timeoutMinutes = Math.round(rawTimeout);
    } else {
      errors.push({
        code: "SOP_STEP_GATE_INVALID_TIMEOUT",
        severity: "error",
        stepKey,
        message: `stepGates["${stepKey}"].timeoutMinutes 必须是 1..10080 范围内的数字`,
      });
    }

    const rawOutputSchema = entry.outputSchema ?? entry.output_schema;
    let outputSchema: Record<string, unknown> | undefined = undefined;
    if (rawOutputSchema !== undefined && rawOutputSchema !== null) {
      const schemaIssues = validateJsonSchemaDefinition(
        rawOutputSchema,
        `stepGates["${stepKey}"].outputSchema`,
      );
      if (schemaIssues.length > 0) {
        for (const issue of schemaIssues) {
          errors.push({
            code: "SOP_STEP_GATE_INVALID_OUTPUT_SCHEMA",
            severity: "error",
            stepKey,
            message: issue,
          });
        }
      }
      if (isPlainObject(rawOutputSchema)) {
        outputSchema = rawOutputSchema;
      }
    }

    const defaultEnforcement: SopSchemaEnforcement =
      rawOutputSchema !== undefined && rawOutputSchema !== null
        ? "warn"
        : "ignore";
    const rawEnforcement =
      entry.schemaEnforcement ?? entry.schema_enforcement ?? defaultEnforcement;
    let schemaEnforcement: SopSchemaEnforcement = defaultEnforcement;
    if (
      typeof rawEnforcement === "string" &&
      (SOP_SCHEMA_ENFORCEMENTS as readonly string[]).includes(rawEnforcement)
    ) {
      schemaEnforcement = rawEnforcement as SopSchemaEnforcement;
    } else {
      errors.push({
        code: "SOP_STEP_GATE_INVALID_ENFORCEMENT",
        severity: "error",
        stepKey,
        message: `stepGates["${stepKey}"].schemaEnforcement "${String(rawEnforcement)}" 不合法（允许：${SOP_SCHEMA_ENFORCEMENTS.join(" | ")}）`,
      });
    }

    stepGates.push({
      stepKey,
      requireApproval,
      approverPolicy,
      timeoutMinutes,
      ...(outputSchema !== undefined ? { outputSchema } : {}),
      schemaEnforcement,
    });
  });

  return { stepGates, errors, warnings };
}

function parseChineseOrArabicStepNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 1 ? n : null;
  }
  if (CHINESE_NUMERALS[trimmed] !== undefined) {
    return CHINESE_NUMERALS[trimmed];
  }
  if (trimmed.length === 2 && trimmed.startsWith("十")) {
    const ones = CHINESE_NUMERALS[trimmed[1]];
    return ones !== undefined ? 10 + ones : null;
  }
  return null;
}

function slugifyHeadingTitle(title: string, fallbackNumber: number): string {
  const ascii = title
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii.length >= 2 && STEP_KEY_RE.test(ascii)) {
    return ascii.slice(0, 64);
  }
  return `step-${fallbackNumber}`;
}

interface ExtractedKeyAndTitle {
  explicitKey: string | null;
  cleanedTitle: string;
}

function extractExplicitStepKey(text: string): ExtractedKeyAndTitle {
  let working = text.trim();
  let explicitKey: string | null = null;

  // 1. {#my_step}
  const braceMatch = /\s*\{#([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\}\s*$/.exec(
    working,
  );
  if (braceMatch) {
    explicitKey = braceMatch[1];
    working = working.slice(0, braceMatch.index).trim();
  }

  // 2. <!-- stepKey: my_step -->
  if (!explicitKey) {
    const commentMatch =
      /\s*<!--\s*(?:stepKey|step_key|step|key)\s*[:=]\s*([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\s*-->\s*$/i.exec(
        working,
      );
    if (commentMatch) {
      explicitKey = commentMatch[1];
      working = working.slice(0, commentMatch.index).trim();
    }
  }

  // 3. [stepKey: my_step] / [key: my_step] / [step: my_step]
  if (!explicitKey) {
    const tagMatch =
      /\s*\[\s*(?:stepKey|step_key|step|key)\s*[:=]\s*([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\s*\]\s*/i.exec(
        working,
      );
    if (tagMatch) {
      explicitKey = tagMatch[1];
      working = (
        working.slice(0, tagMatch.index) +
        " " +
        working.slice(tagMatch.index + tagMatch[0].length)
      )
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  // 4. Trailing (`my_step`)
  if (!explicitKey) {
    const parenCodeMatch = /\s*\(`([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})`\)\s*$/.exec(
      working,
    );
    if (parenCodeMatch) {
      explicitKey = parenCodeMatch[1];
      working = working.slice(0, parenCodeMatch.index).trim();
    }
  }

  // 5. Leading [my_step] Title
  if (!explicitKey) {
    const leadingBracket = /^\[([a-zA-Z][a-zA-Z0-9_-]{1,63})\]\s*(.*)$/.exec(
      working,
    );
    if (leadingBracket) {
      explicitKey = leadingBracket[1];
      working = leadingBracket[2].trim() || leadingBracket[1];
    }
  }

  return { explicitKey, cleanedTitle: working };
}

interface RawStepAnchor {
  lineIdx: number; // 0-based index in bodyLines
  kind: "step-heading" | "numbered-item" | "generic-heading";
  headingLevel: number;
  stepKey: string;
  explicitNumber: number | null;
  title: string;
  inlineBodyFirstLine?: string;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const NUMBERED_STEP_PREFIX_RE =
  /^(?:(?:step|stage|phase|步骤|阶段)\s*(\d+)(?:\s*\(([a-zA-Z][a-zA-Z0-9_-]{1,63})\))?[\s.:：\-—]*|第([一二三四五六七八九十\d]+)步(?:\s*[（(]([a-zA-Z][a-zA-Z0-9_-]{1,63})[)）])?[\s.:：\-—]*|(\d+)[.)、]\s*)(.*)$/i;
const SLUG_COLON_HEADING_RE =
  /^([a-zA-Z][a-zA-Z0-9_-]{1,63})\s*[:：—-]\s+(.+)$/;
const TOP_NUMBERED_LIST_RE = /^(\d+)[.)]\s+(.+)$/;
const NEXT_LINE_STEP_KEY_COMMENT_RE =
  /^\s*<!--\s*(?:stepKey|step_key|step|key)\s*[:=]\s*([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})\s*-->\s*$/i;

/**
 * 扫描正文内所有 `{{...}}` 占位符，区分参数引用、上游步骤输出引用与非法占位符。
 */
export function scanPlaceholdersInLines(
  lines: readonly string[],
  startLineNumber: number,
  excludedLineIndices?: ReadonlySet<number>,
): ParsedPlaceholderToken[] {
  const tokens: ParsedPlaceholderToken[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    if (excludedLineIndices?.has(i)) continue;
    const line = lines[i];
    const lineNo = startLineNumber + i;
    PLACEHOLDER_RE.lastIndex = 0;

    let match: RegExpExecArray | null;
    while ((match = PLACEHOLDER_RE.exec(line)) !== null) {
      const raw = match[0];
      const expr = match[1].trim();
      if (expr.length === 0) {
        tokens.push({ raw, expression: expr, kind: "invalid", line: lineNo });
        continue;
      }

      if (expr.startsWith("steps.") || expr.startsWith("upstream.")) {
        const parts = expr.split(".");
        const prefix = parts[0];
        const upstreamStepKey = parts[1] ?? "";
        if (!upstreamStepKey || !STEP_KEY_RE.test(upstreamStepKey)) {
          tokens.push({ raw, expression: expr, kind: "invalid", line: lineNo });
          continue;
        }
        let pathParts = parts.slice(2);
        if (prefix === "steps" && pathParts[0] === "output") {
          pathParts = pathParts.slice(1);
        }
        tokens.push({
          raw,
          expression: expr,
          kind: "upstream",
          upstreamStepKey,
          upstreamPath: pathParts,
          line: lineNo,
        });
        continue;
      }

      if (expr.startsWith("params.")) {
        const paramName = expr.slice("params.".length);
        if (PARAM_NAME_RE.test(paramName)) {
          tokens.push({
            raw,
            expression: expr,
            kind: "param",
            paramName,
            line: lineNo,
          });
        } else {
          tokens.push({ raw, expression: expr, kind: "invalid", line: lineNo });
        }
        continue;
      }

      if (PARAM_NAME_RE.test(expr)) {
        tokens.push({
          raw,
          expression: expr,
          kind: "param",
          paramName: expr,
          line: lineNo,
        });
      } else {
        tokens.push({ raw, expression: expr, kind: "invalid", line: lineNo });
      }
    }
  }

  return tokens;
}

/**
 * 从 SOP 正文提取结构化步骤列表（支持标题步骤、显式 stepKey 标记与顶层编号步骤，自动忽略代码块内的伪标题/列表）。
 */
export function parseSopSteps(
  bodyMarkdown: string,
  bodyStartLine = 1,
  excludedBodyLineIndices?: ReadonlySet<number>,
): SopParsedStepDto[] {
  const lines = bodyMarkdown.length === 0 ? [] : bodyMarkdown.split("\n");
  if (lines.length === 0) return [];

  const stepHeadingAnchors: RawStepAnchor[] = [];
  const numberedItemAnchors: RawStepAnchor[] = [];
  const genericHeadingAnchors: RawStepAnchor[] = [];

  let inCodeFence = false;
  let fenceCloseRe: RegExp | null = null;
  let genericCounter = 0;

  for (let i = 0; i < lines.length; i += 1) {
    if (excludedBodyLineIndices?.has(i)) continue;
    const line = lines[i];

    const fenceMatch = CODE_FENCE_RE.exec(line);
    if (fenceMatch) {
      if (!inCodeFence) {
        inCodeFence = true;
        const ch = fenceMatch[1][0];
        const len = fenceMatch[1].length;
        fenceCloseRe = new RegExp(`^\\s*${ch}{${len},}\\s*$`);
      } else if (fenceCloseRe?.test(line)) {
        inCodeFence = false;
        fenceCloseRe = null;
      }
      continue;
    }
    if (inCodeFence) continue;

    // Look-ahead comment <!-- stepKey: ... --> on immediate next line
    const nextLineKeyMatch =
      i + 1 < lines.length && !excludedBodyLineIndices?.has(i + 1)
        ? NEXT_LINE_STEP_KEY_COMMENT_RE.exec(lines[i + 1])
        : null;
    const nextLineKey = nextLineKeyMatch ? nextLineKeyMatch[1] : null;

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = headingMatch[2].trim();
      const { explicitKey: inlineKey, cleanedTitle } =
        extractExplicitStepKey(rawText);
      const explicitKey = inlineKey ?? nextLineKey;

      const numberedHeading = NUMBERED_STEP_PREFIX_RE.exec(cleanedTitle);
      if (numberedHeading) {
        const numToken =
          numberedHeading[1] ?? numberedHeading[3] ?? numberedHeading[5];
        const parenKey = numberedHeading[2] ?? numberedHeading[4] ?? null;
        const parsedNum = numToken
          ? parseChineseOrArabicStepNumber(numToken)
          : null;
        const restTitle = (numberedHeading[6] ?? "").trim();
        const key =
          explicitKey ??
          parenKey ??
          (parsedNum !== null
            ? `step-${parsedNum}`
            : slugifyHeadingTitle(
                restTitle || cleanedTitle,
                stepHeadingAnchors.length + 1,
              ));
        stepHeadingAnchors.push({
          lineIdx: i,
          kind: "step-heading",
          headingLevel: level,
          stepKey: key,
          explicitNumber: parsedNum,
          title: restTitle || key,
        });
        continue;
      }

      if (explicitKey) {
        stepHeadingAnchors.push({
          lineIdx: i,
          kind: "step-heading",
          headingLevel: level,
          stepKey: explicitKey,
          explicitNumber: null,
          title: cleanedTitle || explicitKey,
        });
        continue;
      }

      if (level >= 2 && level <= 4) {
        const slugColon = SLUG_COLON_HEADING_RE.exec(cleanedTitle);
        if (
          slugColon &&
          (slugColon[1].includes("_") || slugColon[1].includes("-")) &&
          !NON_STEP_HEADING_SLUGS.has(slugColon[1].toLowerCase())
        ) {
          stepHeadingAnchors.push({
            lineIdx: i,
            kind: "step-heading",
            headingLevel: level,
            stepKey: slugColon[1],
            explicitNumber: null,
            title: slugColon[2].trim() || slugColon[1],
          });
          continue;
        }

        const normalizedSection = cleanedTitle.toLowerCase().trim();
        if (!NON_STEP_HEADING_SLUGS.has(normalizedSection)) {
          genericCounter += 1;
          genericHeadingAnchors.push({
            lineIdx: i,
            kind: "generic-heading",
            headingLevel: level,
            stepKey: slugifyHeadingTitle(cleanedTitle, genericCounter),
            explicitNumber: null,
            title: cleanedTitle,
          });
        }
      }
      continue;
    }

    const listMatch = TOP_NUMBERED_LIST_RE.exec(line);
    if (listMatch) {
      const parsedNum = Number(listMatch[1]);
      const rawItem = listMatch[2].trim();
      const { explicitKey: inlineKey, cleanedTitle } =
        extractExplicitStepKey(rawItem);
      const explicitKey = inlineKey ?? nextLineKey;
      const stepKey = explicitKey ?? `step-${parsedNum}`;
      numberedItemAnchors.push({
        lineIdx: i,
        kind: "numbered-item",
        headingLevel: 0,
        stepKey,
        explicitNumber: parsedNum,
        title: cleanedTitle || stepKey,
        inlineBodyFirstLine: cleanedTitle || rawItem,
      });
    }
  }

  let chosenAnchors: RawStepAnchor[];
  if (stepHeadingAnchors.length > 0) {
    chosenAnchors = stepHeadingAnchors;
  } else if (numberedItemAnchors.length > 0) {
    chosenAnchors = numberedItemAnchors;
  } else {
    chosenAnchors = genericHeadingAnchors;
  }

  if (chosenAnchors.length === 0) return [];

  const steps: SopParsedStepDto[] = [];

  for (let idx = 0; idx < chosenAnchors.length; idx += 1) {
    const anchor = chosenAnchors[idx];
    const nextAnchorLine =
      idx + 1 < chosenAnchors.length
        ? chosenAnchors[idx + 1].lineIdx
        : lines.length;

    let endIdx = nextAnchorLine - 1;
    // Stop heading step before an unrelated higher-level heading (e.g. # / ## Notes)
    if (anchor.headingLevel > 0) {
      for (let j = anchor.lineIdx + 1; j < nextAnchorLine; j += 1) {
        if (excludedBodyLineIndices?.has(j)) continue;
        const h = HEADING_RE.exec(lines[j]);
        if (h && h[1].length <= anchor.headingLevel) {
          endIdx = j - 1;
          break;
        }
      }
    }

    // Trim trailing blank / excluded lines from step span
    while (
      endIdx > anchor.lineIdx &&
      (excludedBodyLineIndices?.has(endIdx) ||
        lines[endIdx].trim().length === 0)
    ) {
      endIdx -= 1;
    }

    const bodySlice: string[] = [];
    if (anchor.kind === "numbered-item") {
      if (anchor.inlineBodyFirstLine) {
        bodySlice.push(anchor.inlineBodyFirstLine);
      }
      for (let j = anchor.lineIdx + 1; j <= endIdx; j += 1) {
        if (excludedBodyLineIndices?.has(j)) continue;
        if (
          j === anchor.lineIdx + 1 &&
          NEXT_LINE_STEP_KEY_COMMENT_RE.test(lines[j])
        ) {
          continue;
        }
        bodySlice.push(lines[j]);
      }
    } else {
      for (let j = anchor.lineIdx + 1; j <= endIdx; j += 1) {
        if (excludedBodyLineIndices?.has(j)) continue;
        if (
          j === anchor.lineIdx + 1 &&
          NEXT_LINE_STEP_KEY_COMMENT_RE.test(lines[j])
        ) {
          continue;
        }
        bodySlice.push(lines[j]);
      }
    }

    const body = bodySlice.join("\n").trim();
    const scanTextLines = [anchor.title, ...bodySlice];
    const stepTokens = scanPlaceholdersInLines(
      scanTextLines,
      bodyStartLine + anchor.lineIdx,
    );

    const referencedParams = Array.from(
      new Set(
        stepTokens
          .filter((t) => t.kind === "param" && t.paramName)
          .map((t) => t.paramName as string),
      ),
    );
    const referencedUpstreamKeys = Array.from(
      new Set(
        stepTokens
          .filter((t) => t.kind === "upstream" && t.upstreamStepKey)
          .map((t) => t.upstreamStepKey as string),
      ),
    );

    steps.push({
      stepKey: anchor.stepKey,
      stepNumber: anchor.explicitNumber ?? idx + 1,
      title: anchor.title,
      body,
      lineStart: bodyStartLine + anchor.lineIdx,
      lineEnd: bodyStartLine + Math.max(anchor.lineIdx, endIdx),
      referencedParams,
      referencedUpstreamKeys,
    });
  }

  return steps;
}

/**
 * 解析 SOP Markdown 中的 front-matter、内联元信息、参数、步骤、闸门与占位符。
 */
export function parseSopStructure(markdown: string): ParsedSopStructure {
  const errors: SopStaticDiagnosticDto[] = [];
  const warnings: SopStaticDiagnosticDto[] = [];

  if (markdown.trim().length === 0) {
    return {
      frontMatter: {},
      bodyMarkdown: "",
      bodyStartLine: 1,
      parameters: [],
      steps: [],
      stepGates: [],
      placeholders: [],
      errors: [
        {
          code: "SOP_MARKDOWN_EMPTY",
          severity: "error",
          line: 1,
          message: "SOP Markdown 内容不能为空",
        },
      ],
      warnings: [],
    };
  }

  const split = splitSopMarkdownForDebug(markdown);
  let frontMatter: Record<string, unknown> = {};

  if (split.unclosedFrontMatter) {
    errors.push({
      code: "SOP_FRONTMATTER_UNCLOSED",
      severity: "error",
      line: 1,
      message: "YAML front-matter 缺少结束分隔符 ---",
    });
  } else if (split.hasFrontMatter && split.frontMatterYaml.trim().length > 0) {
    try {
      const parsedYaml = parseFrontMatterYaml(split.frontMatterYaml);
      frontMatter = unwrapFrontMatterObject(parsedYaml);

      // 仅剥离本模块扩展字段（parameters/stepGates）后，对既有核心 SOP front-matter 做宽松 schema 校验
      const coreCopy: Record<string, unknown> = {};
      let hasCoreField = false;
      for (const [k, v] of Object.entries(frontMatter)) {
        if (!STEP_DEBUG_EXTENSION_KEYS.has(k)) {
          coreCopy[k] = v;
          if (CORE_FRONTMATTER_KEYS.has(k)) hasCoreField = true;
        }
      }
      if (hasCoreField || Object.keys(coreCopy).length > 0) {
        try {
          validateFrontMatter(coreCopy, { strict: false });
        } catch (err) {
          const msg =
            err instanceof SopFrontMatterError || err instanceof Error
              ? err.message
              : String(err);
          errors.push({
            code: "SOP_FRONTMATTER_SCHEMA_INVALID",
            severity: "error",
            line: 2,
            message: msg,
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const yamlLine = extractYamlErrorLine(msg);
      errors.push({
        code: "SOP_FRONTMATTER_YAML_INVALID",
        severity: "error",
        line: yamlLine !== undefined ? 1 + yamlLine : 2,
        message: msg,
      });
    }
  }

  const bodyLines =
    split.bodyMarkdown.length === 0 ? [] : split.bodyMarkdown.split("\n");
  const inlineMeta = extractInlineMetaBlocks(bodyLines, split.bodyStartLine);
  errors.push(...inlineMeta.errors);

  // Merge inline meta (front-matter takes precedence if both declare parameters/stepGates)
  const mergedMeta: Record<string, unknown> = { ...frontMatter };
  for (const metaObj of inlineMeta.metaObjects) {
    if (
      mergedMeta.parameters === undefined &&
      mergedMeta.params === undefined &&
      (metaObj.parameters !== undefined || metaObj.params !== undefined)
    ) {
      mergedMeta.parameters = metaObj.parameters ?? metaObj.params;
    }
    if (
      mergedMeta.stepGates === undefined &&
      mergedMeta.step_gates === undefined &&
      (metaObj.stepGates !== undefined || metaObj.step_gates !== undefined)
    ) {
      mergedMeta.stepGates = metaObj.stepGates ?? metaObj.step_gates;
    }
  }

  const rawParams = mergedMeta.parameters ?? mergedMeta.params;
  const parsedParams = parseSopParameters(rawParams);
  errors.push(...parsedParams.errors);
  warnings.push(...parsedParams.warnings);

  const rawGates = mergedMeta.stepGates ?? mergedMeta.step_gates;
  const parsedGates = parseSopStepGates(rawGates);
  errors.push(...parsedGates.errors);
  warnings.push(...parsedGates.warnings);

  const steps = parseSopSteps(
    split.bodyMarkdown,
    split.bodyStartLine,
    inlineMeta.excludedBodyLineIndices,
  );

  const placeholders = scanPlaceholdersInLines(
    bodyLines,
    split.bodyStartLine,
    inlineMeta.excludedBodyLineIndices,
  );

  return {
    frontMatter: mergedMeta,
    bodyMarkdown: split.bodyMarkdown,
    bodyStartLine: split.bodyStartLine,
    parameters: parsedParams.parameters,
    steps,
    stepGates: parsedGates.stepGates,
    placeholders,
    errors,
    warnings,
  };
}

const ENV_LITERAL_RE =
  /\b(production|staging|preprod|sandbox|canary|uat|prod|dev|qa)\b/gi;
const SERVICE_CONTEXT_RE =
  /(?:--service(?:=|\s+)|deploy(?:ment)?\/|svc\/|service\s*[:=]\s*["']?)([a-z][a-z0-9]*(?:-[a-z0-9]+){1,4})\b/gi;
const SERVICE_SLUG_SUFFIX_RE =
  /\b([a-z][a-z0-9]*(?:-[a-z0-9]+)*-(?:service|api|worker|svc|app|gateway|web|job|engine|proxy|server))\b/g;
const LIMIT_CONTEXT_RE =
  /\b(limit|max_retries|retries|replicas|timeout|batch_size|batch|concurrency|threshold|quota|max|top)\s*(?:[:=]\s*|\s+)(\d+(?:\.\d+)?)\b/gi;
const HOST_LITERAL_RE =
  /\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?){2,})\b/gi;

const LIMIT_NAME_MAP: Readonly<Record<string, string>> = {
  limit: "maxLimit",
  max_retries: "maxRetries",
  retries: "maxRetries",
  replicas: "replicaCount",
  timeout: "timeoutSec",
  batch_size: "batchSize",
  batch: "batchSize",
  concurrency: "concurrencyLimit",
  threshold: "thresholdLimit",
  quota: "quotaLimit",
  max: "maxLimit",
  top: "topLimit",
};

interface CandidateAccumulator {
  literal: string;
  canonicalKey: string;
  category: SopCandidateCategory;
  suggestedType: SopParamType;
  baseName: string;
  lines: number[];
  reason: string;
}

/**
 * 扫描正文中重复出现的具体字面量（环境名、服务 slug、数量/超时上限、内网域名），
 * 建议可复用的 `{{param}}` 参数化替换，绝不修改原文。
 */
export function extractCandidateParams(
  markdown: string,
  declaredParameters: readonly SopParameterDto[] = [],
): SopCandidateParamDto[] {
  if (!markdown || markdown.trim().length === 0) return [];

  const split = splitSopMarkdownForDebug(markdown);
  const bodyLines =
    split.bodyMarkdown.length === 0 ? [] : split.bodyMarkdown.split("\n");
  if (bodyLines.length === 0) return [];

  const { excludedBodyLineIndices } = extractInlineMetaBlocks(
    bodyLines,
    split.bodyStartLine,
  );

  const buckets = new Map<string, CandidateAccumulator>();

  const recordHit = (
    category: SopCandidateCategory,
    literal: string,
    lineNo: number,
    suggestedType: SopParamType,
    baseName: string,
    reason: string,
  ): void => {
    const normalized = literal.toLowerCase();
    const bucketKey = `${category}:${normalized}`;
    const existing = buckets.get(bucketKey);
    if (existing) {
      existing.lines.push(lineNo);
    } else {
      buckets.set(bucketKey, {
        literal,
        canonicalKey: bucketKey,
        category,
        suggestedType,
        baseName,
        lines: [lineNo],
        reason,
      });
    }
  };

  for (let i = 0; i < bodyLines.length; i += 1) {
    if (excludedBodyLineIndices.has(i)) continue;
    const lineNo = split.bodyStartLine + i;
    // Mask existing {{...}} placeholders so we never suggest parameterizing already parameterized tokens
    const scrubbedLine = bodyLines[i].replace(PLACEHOLDER_RE, " ");

    // 1. Concrete environment names
    ENV_LITERAL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = ENV_LITERAL_RE.exec(scrubbedLine)) !== null) {
      const literal = m[1];
      recordHit(
        "env",
        literal,
        lineNo,
        "select",
        "targetEnv",
        `环境名 "${literal}" 在正文中重复出现，建议抽离为 select 参数以复用跨环境执行`,
      );
    }

    // 2. Service slugs (contextual first, then well-known service suffix)
    const serviceHitsOnLine = new Set<string>();
    SERVICE_CONTEXT_RE.lastIndex = 0;
    while ((m = SERVICE_CONTEXT_RE.exec(scrubbedLine)) !== null) {
      const slug = m[1];
      if (!slug.startsWith("--")) {
        serviceHitsOnLine.add(slug.toLowerCase());
        recordHit(
          "service_slug",
          slug,
          lineNo,
          "text",
          "serviceSlug",
          `服务标识 "${slug}" 在正文中重复出现，建议参数化为可复用服务名`,
        );
      }
    }

    SERVICE_SLUG_SUFFIX_RE.lastIndex = 0;
    while ((m = SERVICE_SLUG_SUFFIX_RE.exec(scrubbedLine)) !== null) {
      const slug = m[1];
      if (!serviceHitsOnLine.has(slug.toLowerCase())) {
        recordHit(
          "service_slug",
          slug,
          lineNo,
          "text",
          "serviceSlug",
          `服务标识 "${slug}" 在正文中重复出现，建议参数化为可复用服务名`,
        );
      }
    }

    // 3. Repeated numeric limits / thresholds
    LIMIT_CONTEXT_RE.lastIndex = 0;
    while ((m = LIMIT_CONTEXT_RE.exec(scrubbedLine)) !== null) {
      const cue = m[1].toLowerCase();
      const numLiteral = m[2];
      const baseName = LIMIT_NAME_MAP[cue] ?? "maxLimit";
      recordHit(
        "limit",
        numLiteral,
        lineNo,
        "number",
        baseName,
        `限额/阈值数值 "${numLiteral}"（上下文 ${cue}）在正文中重复出现，建议抽离为 number 参数`,
      );
    }

    // 4. Repeated multi-label hostnames (skip pure numeric IP-like versions)
    HOST_LITERAL_RE.lastIndex = 0;
    while ((m = HOST_LITERAL_RE.exec(scrubbedLine)) !== null) {
      const host = m[1];
      if (/^\d+(?:\.\d+)+$/.test(host)) continue;
      if (/\.(?:json|yaml|yml|md|ts|js|py|sh|txt|log)$/i.test(host)) continue;
      recordHit(
        "url_host",
        host,
        lineNo,
        "text",
        "targetHost",
        `主机域名 "${host}" 在正文中重复出现，建议参数化为目标主机名`,
      );
    }
  }

  // Only suggest literals occurring >= 2 times
  const repeated = Array.from(buckets.values())
    .filter((b) => b.lines.length >= 2)
    .sort((a, b) => {
      if (b.lines.length !== a.lines.length) {
        return b.lines.length - a.lines.length;
      }
      return a.lines[0] - b.lines[0];
    })
    .slice(0, 20);

  const usedSuggestedNames = new Set<string>();
  const suggestions: SopCandidateParamDto[] = [];

  for (const item of repeated) {
    // Reuse an already declared parameter name if its default/options match this literal
    const matchedDeclared = declaredParameters.find((p) => {
      if (p.default !== undefined && p.default !== null) {
        if (String(p.default).toLowerCase() === item.literal.toLowerCase()) {
          return true;
        }
      }
      if (
        p.options?.some((o) => o.toLowerCase() === item.literal.toLowerCase())
      ) {
        return true;
      }
      return false;
    });

    let suggestedName = matchedDeclared?.name ?? item.baseName;
    if (usedSuggestedNames.has(suggestedName)) {
      let suffix = 2;
      while (usedSuggestedNames.has(`${suggestedName}${suffix}`)) {
        suffix += 1;
      }
      suggestedName = `${suggestedName}${suffix}`;
    }
    usedSuggestedNames.add(suggestedName);

    const uniqueLines = Array.from(new Set(item.lines)).sort((a, b) => a - b);

    suggestions.push({
      suggestedName,
      suggestedType: matchedDeclared?.type ?? item.suggestedType,
      literal: item.literal,
      category: item.category,
      occurrences: item.lines.length,
      lines: uniqueLines,
      replacementToken: `{{${suggestedName}}}`,
      reason: item.reason,
    });
  }

  return suggestions;
}

/**
 * 完整发布前静态校验：参数声明/占位符一致性、必填默认值/传参检查、悬空步骤闸门、重复 stepKey、
 * outputSchema JSON Schema 合法性、正文安全扫描与候选参数提取。
 */
export function validateSopParamsStatic(
  markdown: string,
  options: ValidateSopParamsOptions = {},
): ValidateSopMarkdownResponseDto {
  const parsed = parseSopStructure(markdown);
  const errors: SopStaticDiagnosticDto[] = [...parsed.errors];
  const warnings: SopStaticDiagnosticDto[] = [...parsed.warnings];

  // Build step index and check (d) duplicate step keys
  const stepIndexByKey = new Map<string, number>();
  const firstLineByStepKey = new Map<string, number>();
  if (parsed.steps.length === 0 && markdown.trim().length > 0) {
    warnings.push({
      code: "SOP_STEPS_EMPTY",
      severity: "warning",
      line: parsed.bodyStartLine,
      message: "正文中未识别到结构化步骤（建议使用 ## Step 1: ... 或编号列表）",
    });
  }

  parsed.steps.forEach((step, idx) => {
    if (stepIndexByKey.has(step.stepKey)) {
      errors.push({
        code: "SOP_STEP_DUPLICATE_KEY",
        severity: "error",
        line: step.lineStart,
        stepKey: step.stepKey,
        message: `步骤标识 "${step.stepKey}" 重复定义（首次出现在第 ${firstLineByStepKey.get(step.stepKey)} 行）`,
      });
    } else {
      stepIndexByKey.set(step.stepKey, idx);
      firstLineByStepKey.set(step.stepKey, step.lineStart);
    }
  });

  // Helper to resolve which step contains a given 1-based file line
  const findStepForLine = (lineNo: number): SopParsedStepDto | undefined =>
    parsed.steps.find((s) => lineNo >= s.lineStart && lineNo <= s.lineEnd);

  // Check (a) undeclared {{param}} references & upstream step references
  const declaredParamMap = new Map<string, SopParameterDto>();
  for (const param of parsed.parameters) {
    declaredParamMap.set(param.name, param);
  }

  const referencedParamNames = new Set<string>();
  const seenUndeclared = new Set<string>();

  for (const token of parsed.placeholders) {
    const step = findStepForLine(token.line);

    if (token.kind === "invalid") {
      errors.push({
        code: "SOP_PLACEHOLDER_INVALID",
        severity: "error",
        line: token.line,
        ...(step ? { stepKey: step.stepKey } : {}),
        message: `占位符 "${token.raw}" 语法不合法`,
      });
      continue;
    }

    if (token.kind === "param" && token.paramName) {
      referencedParamNames.add(token.paramName);
      if (!declaredParamMap.has(token.paramName)) {
        const dedupKey = `${token.paramName}@${token.line}`;
        if (!seenUndeclared.has(dedupKey)) {
          seenUndeclared.add(dedupKey);
          errors.push({
            code: "SOP_PARAM_UNDECLARED",
            severity: "error",
            line: token.line,
            ...(step ? { stepKey: step.stepKey } : {}),
            paramName: token.paramName,
            message: `正文引用了未声明的参数占位符 "{{${token.paramName}}}"`,
          });
        }
      }
      continue;
    }

    if (token.kind === "upstream" && token.upstreamStepKey) {
      const upstreamIdx = stepIndexByKey.get(token.upstreamStepKey);
      if (upstreamIdx === undefined) {
        warnings.push({
          code: "SOP_UPSTREAM_STEP_UNKNOWN",
          severity: "warning",
          line: token.line,
          ...(step ? { stepKey: step.stepKey } : {}),
          message: `占位符 "${token.raw}" 引用了不存在的上游步骤 "${token.upstreamStepKey}"`,
        });
      } else if (step) {
        const currentIdx = stepIndexByKey.get(step.stepKey);
        if (currentIdx !== undefined && upstreamIdx >= currentIdx) {
          warnings.push({
            code: "SOP_UPSTREAM_STEP_ORDER",
            severity: "warning",
            line: token.line,
            stepKey: step.stepKey,
            message: `步骤 "${step.stepKey}" 引用了同级或后续步骤 "${token.upstreamStepKey}" 的输出，请检查步骤顺序`,
          });
        }
      }
    }
  }

  // Check (b) missing required param defaults / submitted values & unused declared params
  const hasSubmittedParams = options.params !== undefined;
  for (const param of parsed.parameters) {
    const hasDefault = !isEmptyRequiredValue(param.default);
    const submitted = hasSubmittedParams
      ? options.params?.[param.name]
      : undefined;
    const hasSubmitted = !isEmptyRequiredValue(submitted);

    if (hasSubmittedParams && hasSubmitted) {
      const valueErr = checkParamValueType(
        param.name,
        param.type,
        submitted,
        param.options,
        false,
      );
      if (valueErr) {
        errors.push(valueErr);
      }
    }

    if (param.required) {
      if (hasSubmittedParams) {
        if (!hasSubmitted && !hasDefault) {
          errors.push({
            code: "SOP_PARAM_REQUIRED_MISSING",
            severity: "error",
            paramName: param.name,
            message: `必填参数 "${param.name}" 既未提供提交值也未配置默认值`,
          });
        }
      } else if (!hasDefault) {
        if (options.strictDefaults) {
          errors.push({
            code: "SOP_PARAM_REQUIRED_MISSING",
            severity: "error",
            paramName: param.name,
            message: `必填参数 "${param.name}" 未声明默认值（strictDefaults=true）`,
          });
        } else {
          warnings.push({
            code: "SOP_PARAM_REQUIRED_NO_DEFAULT",
            severity: "warning",
            paramName: param.name,
            message: `必填参数 "${param.name}" 未配置默认值，调用或无人值守定时执行时必须显式传参`,
          });
        }
      }
    }

    if (!referencedParamNames.has(param.name)) {
      warnings.push({
        code: "SOP_PARAM_UNUSED",
        severity: "warning",
        paramName: param.name,
        message: `参数 "${param.name}" 已声明但未在正文中通过 {{${param.name}}} 引用`,
      });
    }
  }

  // Check (c) dangling stepGates.stepKey referencing non-existent steps
  const availableKeys = parsed.steps.map((s) => s.stepKey);
  for (const gate of parsed.stepGates) {
    if (!stepIndexByKey.has(gate.stepKey)) {
      errors.push({
        code: "SOP_STEP_GATE_DANGLING",
        severity: "error",
        stepKey: gate.stepKey,
        message: `stepGate 引用的步骤 "${gate.stepKey}" 不存在${
          availableKeys.length > 0
            ? `（当前可用步骤：${availableKeys.join(", ")}）`
            : "（正文尚未定义任何步骤）"
        }`,
      });
    }
  }

  // Reuse existing SOP body supply-chain & credential scanner
  const constraintsObj = isPlainObject(parsed.frontMatter.constraints)
    ? (parsed.frontMatter.constraints as Record<string, unknown>)
    : null;
  const allowedDomains = Array.isArray(constraintsObj?.allowedDomains)
    ? constraintsObj.allowedDomains.filter(
        (d): d is string => typeof d === "string",
      )
    : [];

  if (parsed.bodyMarkdown.trim().length > 0) {
    const scanResult = scanSopBody({
      body: parsed.bodyMarkdown,
      allowedDomains,
    });
    for (const finding of scanResult.findings) {
      const fileLine = parsed.bodyStartLine + finding.line - 1;
      const step = findStepForLine(fileLine);
      if (finding.severity === "CRITICAL") {
        errors.push({
          code: `SOP_SCAN_${finding.rule}`,
          severity: "error",
          line: fileLine,
          ...(step ? { stepKey: step.stepKey } : {}),
          message: finding.message,
        });
      } else if (finding.severity === "WARN") {
        warnings.push({
          code: `SOP_SCAN_${finding.rule}`,
          severity: "warning",
          line: fileLine,
          ...(step ? { stepKey: step.stepKey } : {}),
          message: finding.message,
        });
      }
    }
  }

  const suggestedParams = extractCandidateParams(markdown, parsed.parameters);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    parameters: parsed.parameters,
    steps: parsed.steps,
    stepGates: parsed.stepGates,
    suggestedParams,
  };
}

/**
 * 递归脱敏对象/数组中的敏感键与凭据字符串（用于 mockUpstreamOutputs 渲染前净化）。
 */
function deepScrubUnknown(
  value: unknown,
  state: { redacted: boolean },
  depth = 0,
): unknown {
  if (depth > MAX_SCHEMA_DEPTH) return "[MAX_DEPTH_TRUNCATED]";
  if (typeof value === "string") {
    const scrubbed = sanitizeSecrets(value);
    if (scrubbed !== value) state.redacted = true;
    return scrubbed;
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepScrubUnknown(item, state, depth + 1));
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_OBJECT_KEY_RE.test(key)) {
        if (val !== null && val !== undefined && val !== "") {
          state.redacted = true;
          out[key] = "[REDACTED]";
          continue;
        }
      }
      out[key] = deepScrubUnknown(val, state, depth + 1);
    }
    return out;
  }
  return sanitizeSecrets(String(value));
}

function resolveNestedPath(
  root: unknown,
  pathParts: readonly string[],
): unknown {
  let cursor: unknown = root;
  for (const segment of pathParts) {
    if (FORBIDDEN_PATH_SEGMENTS.has(segment)) return undefined;
    if (Array.isArray(cursor)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) {
        return undefined;
      }
      cursor = cursor[idx];
    } else if (isPlainObject(cursor)) {
      if (!Object.prototype.hasOwnProperty.call(cursor, segment)) {
        return undefined;
      }
      cursor = cursor[segment];
    } else {
      return undefined;
    }
  }
  return cursor;
}

function formatInterpolatedValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value === null) return "null";
  return JSON.stringify(value, null, 2);
}

/**
 * 渲染单步干跑 Prompt：合并参数值与默认值、注入脱敏后的模拟上游输出、记录缺失参数与告警，
 * 并通过 `sanitizeSecrets` 对最终输出全量脱敏。
 */
export function renderDebugStepPrompt(
  input: RenderDebugStepInput,
): RenderDebugStepResult {
  const warnings: string[] = [];
  const missingParamsSet = new Set<string>();
  const resolvedValues = new Map<string, string>();
  const scrubState = { redacted: false };

  const submitted = input.submittedParams ?? {};
  const declaredMap = new Map<string, SopParameterDto>();
  for (const param of input.parameters) {
    declaredMap.set(param.name, param);
  }

  // 1. Validate & resolve declared parameters
  for (const param of input.parameters) {
    const rawSubmitted = Object.prototype.hasOwnProperty.call(
      submitted,
      param.name,
    )
      ? submitted[param.name]
      : undefined;
    const effective = !isEmptyRequiredValue(rawSubmitted)
      ? rawSubmitted
      : param.default;

    if (isEmptyRequiredValue(effective)) {
      if (param.required) {
        missingParamsSet.add(param.name);
      } else if (input.step.referencedParams.includes(param.name)) {
        warnings.push(
          `可选参数 "${param.name}" 未提供值且无默认值，步骤内占位符将保持原样`,
        );
      }
      continue;
    }

    const typeIssue = checkParamValueType(
      param.name,
      param.type,
      effective,
      param.options,
      false,
    );
    if (typeIssue) {
      warnings.push(typeIssue.message);
    }

    const rawString = formatInterpolatedValue(effective);
    const scrubbedString = sanitizeSecrets(rawString);
    if (scrubbedString !== rawString) {
      scrubState.redacted = true;
    }

    if (param.type === "env_ref" && !ENV_REF_NAME_RE.test(rawString.trim())) {
      warnings.push(
        `env_ref 参数 "${param.name}" 应传入环境变量名（如 PROD_API_TOKEN），而非原始值；已执行安全脱敏`,
      );
      resolvedValues.set(
        param.name,
        scrubbedString !== rawString
          ? scrubbedString
          : `[ENV_REF:${scrubbedString}]`,
      );
    } else {
      resolvedValues.set(param.name, scrubbedString);
    }
  }

  // Warn about extra undeclared submitted keys, and handle undeclared placeholders inside step
  for (const key of Object.keys(submitted)) {
    if (!declaredMap.has(key)) {
      warnings.push(`提交参数 "${key}" 未在 SOP parameters 中声明`);
      const raw = formatInterpolatedValue(submitted[key]);
      const scrubbed = sanitizeSecrets(raw);
      if (scrubbed !== raw) scrubState.redacted = true;
      resolvedValues.set(key, scrubbed);
    }
  }

  for (const refParam of input.step.referencedParams) {
    if (!declaredMap.has(refParam)) {
      warnings.push(`步骤引用了未声明参数 "{{${refParam}}}"`);
      if (!resolvedValues.has(refParam)) {
        missingParamsSet.add(refParam);
      }
    }
  }

  // 2. Scrub mockUpstreamOutputs upfront
  const rawUpstream = input.mockUpstreamOutputs ?? {};
  const scrubbedUpstream: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawUpstream)) {
    scrubbedUpstream[k] = deepScrubUnknown(v, scrubState);
  }

  // 3. Interpolate step title + body
  const consumedUpstreamKeys = new Set<string>();
  const interpolateText = (source: string): string =>
    source.replace(PLACEHOLDER_RE, (fullMatch, innerRaw: string) => {
      const expr = innerRaw.trim();
      if (!expr) return fullMatch;

      if (expr.startsWith("steps.") || expr.startsWith("upstream.")) {
        const parts = expr.split(".");
        const prefix = parts[0];
        const upKey = parts[1];
        if (
          !upKey ||
          !Object.prototype.hasOwnProperty.call(scrubbedUpstream, upKey)
        ) {
          if (upKey) {
            warnings.push(
              `上游步骤 "${upKey}" 缺少 mockUpstreamOutputs，占位符 "${fullMatch}" 未替换`,
            );
          }
          return fullMatch;
        }
        consumedUpstreamKeys.add(upKey);
        let pathParts = parts.slice(2);
        if (prefix === "steps" && pathParts[0] === "output") {
          pathParts = pathParts.slice(1);
        }
        const resolved =
          pathParts.length === 0
            ? scrubbedUpstream[upKey]
            : resolveNestedPath(scrubbedUpstream[upKey], pathParts);
        if (resolved === undefined) {
          warnings.push(
            `mockUpstreamOutputs["${upKey}"] 中未找到路径 "${pathParts.join(".")}"，占位符 "${fullMatch}" 未替换`,
          );
          return fullMatch;
        }
        return formatInterpolatedValue(resolved);
      }

      const paramName = expr.startsWith("params.")
        ? expr.slice("params.".length)
        : expr;
      if (resolvedValues.has(paramName)) {
        return resolvedValues.get(paramName) as string;
      }
      return fullMatch;
    });

  const renderedTitle = interpolateText(input.step.title);
  const renderedBody = interpolateText(input.step.body);

  // 4. Assemble isolated dry-run step prompt
  const sections: string[] = [
    "[DRY-RUN ONLY | dryRunTools=true | NO PRODUCTION MUTATIONS]",
    `## Step (${input.step.stepKey}): ${renderedTitle}`,
  ];

  if (renderedBody.length > 0) {
    sections.push(renderedBody);
  }

  // Include any mock upstream outputs not explicitly interpolated inline
  const extraUpstream: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(scrubbedUpstream)) {
    if (!consumedUpstreamKeys.has(k)) {
      extraUpstream[k] = v;
    }
  }
  if (Object.keys(extraUpstream).length > 0) {
    sections.push(
      `### Mock Upstream Outputs\n\`\`\`json\n${JSON.stringify(extraUpstream, null, 2)}\n\`\`\``,
    );
  }

  const assembledPrompt = sections.join("\n\n");
  const finalPrompt = sanitizeSecrets(assembledPrompt);
  if (finalPrompt !== assembledPrompt) {
    scrubState.redacted = true;
  }

  if (scrubState.redacted) {
    warnings.push("已自动脱敏解析结果或模拟上下文中的敏感凭据片段");
  }

  // Deduplicate warnings while preserving order
  const uniqueWarnings = Array.from(new Set(warnings));

  return {
    resolvedPrompt: finalPrompt,
    missingParams: Array.from(missingParamsSet),
    warnings: uniqueWarnings,
    secretsRedacted: scrubState.redacted,
  };
}
