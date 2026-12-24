/**
 * W4-3：运行预设参数模式（schema）纯函数层。
 *
 * 本文件不依赖 Nest / TypeORM / DB，全部逻辑可在隔离单测里完整覆盖。
 *
 * ## 校验策略（明确口径，便于测试对齐）
 *
 * - **未知参数键**：`values` 中出现但 schema 未声明的键，**直接剔除**（不报错），
 *   规范化结果里只保留 schema 声明过的字段。选择剔除而非报错：预设表单可能随
 *   模板迭代多出旧值，宽松剔除避免历史预设无法保存。
 * - **必填缺失**：`required=true` 且值为 `undefined` / `null` / 空串时报错。
 * - **字段错误文案**：只回显字段展示名（label）或字段名（name），**绝不回显用户
 *   输入原值**（防密钥 / 敏感值经错误消息外泄）。
 * - **正则表达式**：保存模式时先编译校验语法、长度 ≤200（防 ReDoS）；运行期只做
 *   一次 `RegExp.test`，不做嵌套回溯式替换。
 */

/** 字段类型封闭枚举（数组 as const，不用全大写对象枚举）。 */
export const PRESET_PARAM_TYPES = [
  "text",
  "number",
  "select",
  "boolean",
  "textarea",
] as const;
export type PresetParamType = (typeof PRESET_PARAM_TYPES)[number];

/** 预设参数模式条目。 */
export interface PresetParamSchema {
  name: string;
  label: string;
  type: PresetParamType;
  required?: boolean;
  defaultValue?: unknown;
  options?: string[];
  pattern?: string;
  min?: number;
  max?: number;
  maxLength?: number;
}

/** 规范化后的参数值（boolean 不存字符串，number 不存数字串）。 */
export type PresetParamValue = string | number | boolean;

export interface PresetParamsOk {
  ok: true;
  values: Record<string, PresetParamValue>;
}

export interface PresetParamsFail {
  ok: false;
  fieldErrors: Record<string, string>;
}

export type PresetParamsResult = PresetParamsOk | PresetParamsFail;

export interface PresetSchemaOk {
  ok: true;
}

export interface PresetSchemaFail {
  ok: false;
  fieldErrors: Record<string, string>;
}

export type PresetSchemaResult = PresetSchemaOk | PresetSchemaFail;

/** 字段名合法标识：字母开头，后接字母 / 数字 / 下划线，长度 1..50。 */
export const PARAM_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,49}$/;

/** 正则表达式长度上限（防 ReDoS 与巨型模式塞爆模式字段）。 */
export const MAX_PATTERN_LENGTH = 200;

/** 单字段文本长度上限默认值（未显式给 maxLength 时兜底）。 */
export const DEFAULT_MAX_TEXT_LENGTH = 2000;

const PLACEHOLDER_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 字段错误文案：优先 label，其次 name；不拼接输入值。 */
function fieldLabel(field: PresetParamSchema): string {
  return field.label?.trim() || field.name;
}

/**
 * 校验参数模式结构合法性（保存预设前调用）。
 *
 * 逐字段收集错误，不遇到第一个错就中断：
 *  - name 合法标识；label 非空；type 在枚举内；
 *  - select：options 为非空字符串数组；
 *  - pattern：长度 ≤200 且可被 `RegExp` 编译；
 *  - min / max / maxLength：存在时必须是有限数字 / 正整数。
 */
export function validatePresetSchema(schema: unknown): PresetSchemaResult {
  const fieldErrors: Record<string, string> = {};
  if (!Array.isArray(schema)) {
    return { ok: false, fieldErrors: { _schema: "参数模式必须是数组" } };
  }

  for (const [index, raw] of schema.entries()) {
    const where = `#${index + 1}`;
    if (!isPlainObject(raw)) {
      fieldErrors[where] = "参数模式条目必须是对象";
      continue;
    }
    const field = raw as unknown as PresetParamSchema;
    const name = typeof field.name === "string" ? field.name : "";
    const label = typeof field.label === "string" ? field.label : "";
    const labelText = label.trim() || name || where;

    if (!PARAM_NAME_PATTERN.test(name)) {
      fieldErrors[name || where] =
        `字段「${labelText}」名称必须是字母开头的字母 / 数字 / 下划线标识`;
    }
    if (!label.trim()) {
      fieldErrors[name || where] = `字段「${labelText}」展示名不能为空`;
    }
    if (!PRESET_PARAM_TYPES.includes(field.type)) {
      fieldErrors[name || where] =
        `字段「${labelText}」类型必须是 ${PRESET_PARAM_TYPES.join(" / ")}`;
    }
    if (field.type === "select") {
      if (!Array.isArray(field.options) || field.options.length === 0) {
        fieldErrors[name || where] =
          `字段「${labelText}」枚举类型必须提供非空选项列表`;
      } else if (field.options.some((o) => typeof o !== "string")) {
        fieldErrors[name || where] = `字段「${labelText}」选项必须都是文本`;
      }
    }
    if (field.pattern !== undefined && field.pattern !== null) {
      if (
        typeof field.pattern !== "string" ||
        field.pattern.length > MAX_PATTERN_LENGTH
      ) {
        fieldErrors[name || where] =
          `字段「${labelText}」正则表达式长度不能超过 ${MAX_PATTERN_LENGTH} 个字符`;
      } else {
        try {
          // 预编译：语法非法在保存期就拒绝，不在运行期抛 500。
          new RegExp(field.pattern);
        } catch {
          fieldErrors[name || where] =
            `字段「${labelText}」正则表达式语法不合法`;
        }
      }
    }
    for (const numKey of ["min", "max", "maxLength"] as const) {
      const v = field[numKey];
      if (v === undefined || v === null) continue;
      if (typeof v !== "number" || !Number.isFinite(v)) {
        fieldErrors[name || where] = `字段「${labelText}」${numKey} 必须是数字`;
      }
    }
    if (
      typeof field.maxLength === "number" &&
      Number.isFinite(field.maxLength) &&
      field.maxLength <= 0
    ) {
      fieldErrors[name || where] = `字段「${labelText}」长度上限必须大于 0`;
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }
  return { ok: true };
}

function asRecord(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? (value as Record<string, unknown>) : {};
}

/**
 * 按模式规范化并校验取值。
 *
 * @param schema 已通过 `validatePresetSchema` 的模式数组
 * @param values 调用方传入的原始取值（可空）
 * @returns 成功时 `values` 为规范化对象（仅含声明字段）；失败时逐字段错误消息。
 */
export function validatePresetParams(
  schema: PresetParamSchema[],
  values: unknown,
): PresetParamsResult {
  const input = asRecord(values);
  const fieldErrors: Record<string, string> = {};
  const normalized: Record<string, PresetParamValue> = {};

  for (const field of schema) {
    const raw = Object.prototype.hasOwnProperty.call(input, field.name)
      ? input[field.name]
      : field.defaultValue;
    const labelText = fieldLabel(field);

    if (raw === undefined || raw === null || raw === "") {
      if (field.required) {
        fieldErrors[field.name] = `字段「${labelText}」为必填项`;
        continue;
      }
      // 非必填且缺省：留空不写进规范化结果（boolean 缺省不落 false）。
      continue;
    }

    switch (field.type) {
      case "number": {
        const num = typeof raw === "number" ? raw : Number(raw);
        if (typeof raw === "string" && raw.trim() === "") {
          fieldErrors[field.name] = `字段「${labelText}」必须是数字`;
          break;
        }
        if (!Number.isFinite(num)) {
          fieldErrors[field.name] = `字段「${labelText}」必须是有限数字`;
          break;
        }
        if (field.min !== undefined && num < field.min) {
          fieldErrors[field.name] = `字段「${labelText}」不能小于 ${field.min}`;
          break;
        }
        if (field.max !== undefined && num > field.max) {
          fieldErrors[field.name] = `字段「${labelText}」不能大于 ${field.max}`;
          break;
        }
        normalized[field.name] = num;
        break;
      }
      case "select": {
        if (typeof raw !== "string") {
          fieldErrors[field.name] = `字段「${labelText}」取值必须是选项之一`;
          break;
        }
        const options = field.options ?? [];
        if (!options.includes(raw)) {
          fieldErrors[field.name] = `字段「${labelText}」取值不在可选范围内`;
          break;
        }
        normalized[field.name] = raw;
        break;
      }
      case "boolean": {
        if (typeof raw !== "boolean") {
          fieldErrors[field.name] = `字段「${labelText}」必须是是 / 否开关值`;
          break;
        }
        normalized[field.name] = raw;
        break;
      }
      case "text":
      case "textarea":
      default: {
        const str = typeof raw === "string" ? raw : String(raw);
        const maxLen = field.maxLength ?? DEFAULT_MAX_TEXT_LENGTH;
        if (str.length > maxLen) {
          fieldErrors[field.name] =
            `字段「${labelText}」长度不能超过 ${maxLen} 个字符`;
          break;
        }
        if (field.pattern) {
          try {
            if (!new RegExp(field.pattern).test(str)) {
              fieldErrors[field.name] = `字段「${labelText}」格式不符合要求`;
              break;
            }
          } catch {
            fieldErrors[field.name] =
              `字段「${labelText}」正则表达式语法不合法`;
            break;
          }
        }
        normalized[field.name] = str;
        break;
      }
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }
  return { ok: true, values: normalized };
}

/**
 * 把文本中的 `{{paramName}}` / `{{ paramName }}` 占位符替换为规范化值字符串。
 *
 * 未在 values 中出现的占位符**保持原样**（不替换成空串），便于排查模板缺参。
 */
export function renderTemplateParams(
  templateText: string,
  values: Record<string, unknown>,
): string {
  if (typeof templateText !== "string") return templateText;
  return templateText.replace(PLACEHOLDER_RE, (whole, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) return whole;
    const v = values[name];
    if (v === null || v === undefined) return whole;
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  });
}

/** 递归遍历配置对象 / 数组，把所有字符串叶子里的占位符替换掉。 */
export function renderConfigParams(
  config: unknown,
  values: Record<string, unknown>,
): unknown {
  if (typeof config === "string") {
    return renderTemplateParams(config, values);
  }
  if (Array.isArray(config)) {
    return config.map((item) => renderConfigParams(item, values));
  }
  if (isPlainObject(config)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(config)) {
      out[key] = renderConfigParams(item, values);
    }
    return out;
  }
  return config;
}

/** 扫描文本中出现的占位符名，按出现顺序去重。 */
export function scanTemplatePlaceholders(text: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  if (typeof text !== "string") return names;
  for (const match of text.matchAll(PLACEHOLDER_RE)) {
    const name = match[1];
    if (!seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

/** 模式校验失败分支守卫（仓库 strictNullChecks 关闭，判别联合需显式守卫收窄）。 */
export function isPresetSchemaFail(
  v: PresetSchemaResult,
): v is PresetSchemaFail {
  return v.ok === false;
}

/** 取值校验失败分支守卫。 */
export function isPresetParamsFail(
  v: PresetParamsResult,
): v is PresetParamsFail {
  return v.ok === false;
}

/** 由占位符名列表生成初始文本类型模式（供「一键带出表单」接口使用）。 */
export function buildTextSchemaFromPlaceholders(
  names: string[],
): PresetParamSchema[] {
  return names.map((name) => ({
    name,
    label: name,
    type: "text",
    required: false,
  }));
}
