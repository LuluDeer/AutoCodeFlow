import { AppError } from "../../../common/errors/app-error";
import {
  ASK_USER_MAX_KEY_LENGTH,
  ASK_USER_MAX_LABEL_LENGTH,
  ASK_USER_MAX_OPTION_DESCRIPTION_LENGTH,
  ASK_USER_MAX_OPTION_VALUE_LENGTH,
  ASK_USER_MAX_OPTIONS,
  ASK_USER_MAX_QUESTIONS,
  ASK_USER_MAX_TEXT_ANSWER_LENGTH,
  ASK_USER_QUESTION_KINDS,
  EMPLOYEE_INPUT_FIELD_KINDS,
  INPUT_SCHEMA_MAX_DESCRIPTION_LENGTH,
  INPUT_SCHEMA_MAX_FIELDS,
  INPUT_SCHEMA_MAX_PATTERN_LENGTH,
  INPUT_SCHEMA_MAX_PLACEHOLDER_LENGTH,
  INPUT_SCHEMA_MAX_SUBMIT_LABEL_LENGTH,
  INPUT_SCHEMA_MAX_TITLE_LENGTH,
  type AskUserOption,
  type AskUserQuestion,
  type AskUserQuestionKind,
  type EmployeeInputField,
  type EmployeeInputFieldKind,
  type EmployeeInputFieldOption,
  type EmployeeInputSchema,
} from "./ask-user.types";

const FIELD_KEY_RE = /^[a-zA-Z0-9_.-]+$/;
const ASK_USER_KIND_SET = new Set<string>(ASK_USER_QUESTION_KINDS);
const INPUT_FIELD_KIND_SET = new Set<string>(EMPLOYEE_INPUT_FIELD_KINDS);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeOptions(
  rawOptions: unknown,
  contextLabel: string,
): AskUserOption[] {
  if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${contextLabel}: options 必须是非空数组（至少 1 项）`,
    });
  }
  if (rawOptions.length > ASK_USER_MAX_OPTIONS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${contextLabel}: options 数量不能超过 ${ASK_USER_MAX_OPTIONS}`,
    });
  }

  const seenValues = new Set<string>();
  const normalized: AskUserOption[] = [];

  for (let i = 0; i < rawOptions.length; i += 1) {
    const item = rawOptions[i];
    if (!isPlainRecord(item)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${contextLabel}.options[${i}] 必须是对象`,
      });
    }
    const value = typeof item.value === "string" ? item.value.trim() : "";
    if (!value || value.length > ASK_USER_MAX_OPTION_VALUE_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${contextLabel}.options[${i}].value 必须是 1..${ASK_USER_MAX_OPTION_VALUE_LENGTH} 字符的非空字符串`,
      });
    }
    if (seenValues.has(value)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${contextLabel}: options 中存在重复 value "${value}"`,
      });
    }
    seenValues.add(value);

    const label = typeof item.label === "string" ? item.label.trim() : "";
    if (!label || label.length > ASK_USER_MAX_LABEL_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${contextLabel}.options[${i}].label 必须是 1..${ASK_USER_MAX_LABEL_LENGTH} 字符的非空字符串`,
      });
    }

    const opt: AskUserOption = { value, label };
    if (item.description !== undefined && item.description !== null) {
      if (typeof item.description !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${contextLabel}.options[${i}].description 必须是字符串`,
        });
      }
      const desc = item.description.trim();
      if (desc.length > ASK_USER_MAX_OPTION_DESCRIPTION_LENGTH) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${contextLabel}.options[${i}].description 长度不能超过 ${ASK_USER_MAX_OPTION_DESCRIPTION_LENGTH}`,
        });
      }
      if (desc.length > 0) {
        opt.description = desc;
      }
    }
    normalized.push(opt);
  }

  return normalized;
}

function validateDefaultForQuestion(
  kind: AskUserQuestionKind,
  defaultValue: unknown,
  optionValues: ReadonlySet<string> | null,
  contextLabel: string,
): unknown {
  if (defaultValue === undefined) return undefined;

  switch (kind) {
    case "single_select": {
      if (
        typeof defaultValue !== "string" ||
        !optionValues?.has(defaultValue)
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${contextLabel}.defaultValue 必须是 options 中合法的 value`,
        });
      }
      return defaultValue;
    }
    case "multi_select": {
      if (!Array.isArray(defaultValue)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${contextLabel}.defaultValue 对于 multi_select 必须是字符串数组`,
        });
      }
      const deduped: string[] = [];
      for (const v of defaultValue) {
        if (typeof v !== "string" || !optionValues?.has(v)) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `${contextLabel}.defaultValue 包含不在 options 中的值`,
          });
        }
        if (!deduped.includes(v)) deduped.push(v);
      }
      return deduped;
    }
    case "boolean": {
      if (typeof defaultValue !== "boolean") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${contextLabel}.defaultValue 对于 boolean 必须是布尔值`,
        });
      }
      return defaultValue;
    }
    case "text": {
      if (typeof defaultValue !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${contextLabel}.defaultValue 对于 text 必须是字符串`,
        });
      }
      const trimmed = defaultValue.trim();
      if (trimmed.length > ASK_USER_MAX_TEXT_ANSWER_LENGTH) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${contextLabel}.defaultValue 长度不能超过 ${ASK_USER_MAX_TEXT_ANSWER_LENGTH}`,
        });
      }
      return trimmed;
    }
  }
}

/**
 * 校验并规范化 `ask_user` 提问卡问题列表（工具调用与服务层共用同一判据）。
 */
export function validateAndNormalizeQuestions(
  rawQuestions: unknown,
): AskUserQuestion[] {
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "questions 必须是非空数组（至少 1 个问题）",
    });
  }
  if (rawQuestions.length > ASK_USER_MAX_QUESTIONS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `questions 数量不能超过 ${ASK_USER_MAX_QUESTIONS}`,
    });
  }

  const seenKeys = new Set<string>();
  const normalized: AskUserQuestion[] = [];

  for (let i = 0; i < rawQuestions.length; i += 1) {
    const raw = rawQuestions[i];
    const ctx = `questions[${i}]`;
    if (!isPlainRecord(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: `${ctx} 必须是对象` });
    }

    const key = typeof raw.key === "string" ? raw.key.trim() : "";
    if (
      !key ||
      key.length > ASK_USER_MAX_KEY_LENGTH ||
      !FIELD_KEY_RE.test(key)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${ctx}.key 必须是 1..${ASK_USER_MAX_KEY_LENGTH} 字符且仅含字母/数字/下划线/连字符/点号`,
      });
    }
    if (seenKeys.has(key)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `questions 中存在重复 key "${key}"`,
      });
    }
    seenKeys.add(key);

    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    if (!label || label.length > ASK_USER_MAX_LABEL_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${ctx}.label 必须是 1..${ASK_USER_MAX_LABEL_LENGTH} 字符的非空字符串`,
      });
    }

    const kindRaw = typeof raw.kind === "string" ? raw.kind.trim() : "";
    if (!ASK_USER_KIND_SET.has(kindRaw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${ctx}.kind 必须是 ${ASK_USER_QUESTION_KINDS.join(" | ")} 之一`,
      });
    }
    const kind = kindRaw as AskUserQuestionKind;

    let options: AskUserOption[] | undefined;
    let optionValues: Set<string> | null = null;
    if (kind === "single_select" || kind === "multi_select") {
      options = normalizeOptions(raw.options, `${ctx}(${key})`);
      optionValues = new Set(options.map((o) => o.value));
    } else if (raw.options !== undefined && raw.options !== null) {
      if (!Array.isArray(raw.options) || raw.options.length > 0) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}): ${kind} 类型不允许携带非空 options`,
        });
      }
    }

    let required = false;
    if (raw.required !== undefined) {
      if (typeof raw.required !== "boolean") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).required 必须是布尔值`,
        });
      }
      required = raw.required;
    }

    const defaultValue = validateDefaultForQuestion(
      kind,
      raw.defaultValue,
      optionValues,
      `${ctx}(${key})`,
    );

    const question: AskUserQuestion = {
      key,
      label,
      kind,
      required,
    };
    if (options) question.options = options;
    if (defaultValue !== undefined) question.defaultValue = defaultValue;
    normalized.push(question);
  }

  return normalized;
}

/**
 * 校验用户提交的 `answers`：
 * - 拒绝未知 key，防止拼写错误或注入额外载荷；
 * - 校验所有 `required === true` 项均已提供非空回答；
 * - 校验 `single_select` / `multi_select` 选项值均落在 `options[].value` 白名单内；
 * - 校验 `boolean` 与 `text` 类型及长度上限。
 */
export function validateAndNormalizeAnswers(
  questions: readonly AskUserQuestion[],
  rawAnswers: unknown,
): Record<string, unknown> {
  if (!isPlainRecord(rawAnswers)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "answers 必须是 JSON 对象",
    });
  }

  const questionByKey = new Map<string, AskUserQuestion>(
    questions.map((q) => [q.key, q]),
  );

  for (const key of Object.keys(rawAnswers)) {
    if (!questionByKey.has(key)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `answers 包含未声明的问题键 "${key}"`,
      });
    }
  }

  const normalized: Record<string, unknown> = {};

  for (const q of questions) {
    const raw = rawAnswers[q.key];
    const isMissing = raw === undefined || raw === null;

    if (isMissing) {
      if (q.required) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `必填问题 "${q.label}"（${q.key}）尚未作答`,
        });
      }
      continue;
    }

    switch (q.kind) {
      case "single_select": {
        if (typeof raw !== "string") {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `问题 "${q.label}"（${q.key}）必须提供字符串选项值`,
          });
        }
        const trimmed = raw.trim();
        if (!trimmed) {
          if (q.required) {
            throw new AppError("STATUS_BAD_REQUEST", {
              detail: `必填问题 "${q.label}"（${q.key}）尚未选择选项`,
            });
          }
          continue;
        }
        const allowed = new Set((q.options ?? []).map((o) => o.value));
        if (!allowed.has(trimmed)) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `问题 "${q.label}"（${q.key}）的值 "${trimmed}" 不在允许的选项范围内`,
          });
        }
        normalized[q.key] = trimmed;
        break;
      }

      case "multi_select": {
        if (!Array.isArray(raw)) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `问题 "${q.label}"（${q.key}）必须提供选项值数组`,
          });
        }
        const allowed = new Set((q.options ?? []).map((o) => o.value));
        const selected: string[] = [];
        for (const item of raw) {
          if (typeof item !== "string") {
            throw new AppError("STATUS_BAD_REQUEST", {
              detail: `问题 "${q.label}"（${q.key}）的选项值必须为字符串`,
            });
          }
          const trimmed = item.trim();
          if (!allowed.has(trimmed)) {
            throw new AppError("STATUS_BAD_REQUEST", {
              detail: `问题 "${q.label}"（${q.key}）包含不在允许范围内的选项 "${trimmed}"`,
            });
          }
          if (!selected.includes(trimmed)) {
            selected.push(trimmed);
          }
        }
        if (selected.length === 0) {
          if (q.required) {
            throw new AppError("STATUS_BAD_REQUEST", {
              detail: `必填问题 "${q.label}"（${q.key}）至少需选择 1 项`,
            });
          }
          continue;
        }
        normalized[q.key] = selected;
        break;
      }

      case "boolean": {
        if (typeof raw !== "boolean") {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `问题 "${q.label}"（${q.key}）必须提供布尔值（true/false）`,
          });
        }
        normalized[q.key] = raw;
        break;
      }

      case "text": {
        if (typeof raw !== "string") {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `问题 "${q.label}"（${q.key}）必须提供字符串文本`,
          });
        }
        const trimmed = raw.trim();
        if (trimmed.length === 0) {
          if (q.required) {
            throw new AppError("STATUS_BAD_REQUEST", {
              detail: `必填问题 "${q.label}"（${q.key}）不能为空文本`,
            });
          }
          continue;
        }
        if (trimmed.length > ASK_USER_MAX_TEXT_ANSWER_LENGTH) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `问题 "${q.label}"（${q.key}）文本长度不能超过 ${ASK_USER_MAX_TEXT_ANSWER_LENGTH}`,
          });
        }
        normalized[q.key] = trimmed;
        break;
      }
    }
  }

  return normalized;
}

/**
 * 将已冻结的结构化回答格式化为恢复会话时注入给数字员工的清晰文本摘要。
 */
export function formatAskUserAnswersForResume(
  prompt: { id: string; title: string; questions: readonly AskUserQuestion[] },
  answers: Readonly<Record<string, unknown>>,
): string {
  const lines: string[] = [
    `[ask_user_answered] 提问卡片「${prompt.title}」（promptId=${prompt.id}）已由用户完成作答：`,
  ];

  for (const q of prompt.questions) {
    const val = answers[q.key];
    if (val === undefined) {
      lines.push(`- ${q.label} (${q.key}): (未填写)`);
      continue;
    }
    if (q.kind === "single_select" && typeof val === "string") {
      const opt = q.options?.find((o) => o.value === val);
      const display = opt ? `${opt.label} (${opt.value})` : val;
      lines.push(`- ${q.label} (${q.key}): ${display}`);
    } else if (q.kind === "multi_select" && Array.isArray(val)) {
      const displays = val.map((item) => {
        const opt = q.options?.find((o) => o.value === item);
        return opt ? `${opt.label} (${opt.value})` : String(item);
      });
      lines.push(`- ${q.label} (${q.key}): ${displays.join(", ")}`);
    } else if (q.kind === "boolean" && typeof val === "boolean") {
      lines.push(
        `- ${q.label} (${q.key}): ${val ? "是 (true)" : "否 (false)"}`,
      );
    } else {
      lines.push(`- ${q.label} (${q.key}): ${String(val)}`);
    }
  }

  lines.push(`JSON: ${JSON.stringify(answers)}`);
  return lines.join("\n");
}

function validateDefaultForEmployeeField(
  field: Pick<EmployeeInputField, "kind" | "options" | "min" | "max">,
  defaultValue: unknown,
  ctx: string,
): unknown {
  if (defaultValue === undefined) return undefined;

  switch (field.kind) {
    case "text":
    case "textarea":
    case "date":
    case "datetime": {
      if (typeof defaultValue !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}.defaultValue 必须是字符串`,
        });
      }
      return defaultValue;
    }
    case "number": {
      if (typeof defaultValue !== "number" || !Number.isFinite(defaultValue)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}.defaultValue 必须是有限数字`,
        });
      }
      if (field.min !== undefined && defaultValue < field.min) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}.defaultValue 不能小于 min`,
        });
      }
      if (field.max !== undefined && defaultValue > field.max) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}.defaultValue 不能大于 max`,
        });
      }
      return defaultValue;
    }
    case "boolean": {
      if (typeof defaultValue !== "boolean") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}.defaultValue 必须是布尔值`,
        });
      }
      return defaultValue;
    }
    case "single_select": {
      const allowed = new Set((field.options ?? []).map((o) => o.value));
      if (typeof defaultValue !== "string" || !allowed.has(defaultValue)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}.defaultValue 必须是 options 中合法的 value`,
        });
      }
      return defaultValue;
    }
    case "multi_select": {
      const allowed = new Set((field.options ?? []).map((o) => o.value));
      if (!Array.isArray(defaultValue)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}.defaultValue 必须是字符串数组`,
        });
      }
      const deduped: string[] = [];
      for (const item of defaultValue) {
        if (typeof item !== "string" || !allowed.has(item)) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `${ctx}.defaultValue 包含不在 options 中的值`,
          });
        }
        if (!deduped.includes(item)) deduped.push(item);
      }
      return deduped;
    }
  }
}

/**
 * 校验并规范化数字员工结构化启动参数 `input_schema` JSON。
 * 传 `null` 表示清空该版本的启动表单配置。
 */
export function validateAndNormalizeEmployeeInputSchema(
  rawSchema: unknown,
): EmployeeInputSchema | null {
  if (rawSchema === null) return null;
  if (!isPlainRecord(rawSchema)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "inputSchema 必须是对象或 null",
    });
  }

  if (!Array.isArray(rawSchema.fields)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "inputSchema.fields 必须是数组",
    });
  }
  if (rawSchema.fields.length > INPUT_SCHEMA_MAX_FIELDS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `inputSchema.fields 数量不能超过 ${INPUT_SCHEMA_MAX_FIELDS}`,
    });
  }

  const out: EmployeeInputSchema = { fields: [] };

  if (rawSchema.version !== undefined && rawSchema.version !== null) {
    if (
      typeof rawSchema.version !== "number" ||
      !Number.isInteger(rawSchema.version) ||
      rawSchema.version < 1
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "inputSchema.version 必须是正整数",
      });
    }
    out.version = rawSchema.version;
  }

  if (rawSchema.title !== undefined && rawSchema.title !== null) {
    if (typeof rawSchema.title !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "inputSchema.title 必须是字符串",
      });
    }
    const title = rawSchema.title.trim();
    if (title.length > INPUT_SCHEMA_MAX_TITLE_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `inputSchema.title 长度不能超过 ${INPUT_SCHEMA_MAX_TITLE_LENGTH}`,
      });
    }
    if (title.length > 0) out.title = title;
  }

  if (rawSchema.description !== undefined && rawSchema.description !== null) {
    if (typeof rawSchema.description !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "inputSchema.description 必须是字符串",
      });
    }
    const description = rawSchema.description.trim();
    if (description.length > INPUT_SCHEMA_MAX_DESCRIPTION_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `inputSchema.description 长度不能超过 ${INPUT_SCHEMA_MAX_DESCRIPTION_LENGTH}`,
      });
    }
    if (description.length > 0) out.description = description;
  }

  if (rawSchema.submitLabel !== undefined && rawSchema.submitLabel !== null) {
    if (typeof rawSchema.submitLabel !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "inputSchema.submitLabel 必须是字符串",
      });
    }
    const submitLabel = rawSchema.submitLabel.trim();
    if (submitLabel.length > INPUT_SCHEMA_MAX_SUBMIT_LABEL_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `inputSchema.submitLabel 长度不能超过 ${INPUT_SCHEMA_MAX_SUBMIT_LABEL_LENGTH}`,
      });
    }
    if (submitLabel.length > 0) out.submitLabel = submitLabel;
  }

  const seenKeys = new Set<string>();

  for (let i = 0; i < rawSchema.fields.length; i += 1) {
    const raw = rawSchema.fields[i];
    const ctx = `inputSchema.fields[${i}]`;
    if (!isPlainRecord(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: `${ctx} 必须是对象` });
    }

    const key = typeof raw.key === "string" ? raw.key.trim() : "";
    if (
      !key ||
      key.length > ASK_USER_MAX_KEY_LENGTH ||
      !FIELD_KEY_RE.test(key)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${ctx}.key 必须是 1..${ASK_USER_MAX_KEY_LENGTH} 字符且仅含字母/数字/下划线/连字符/点号`,
      });
    }
    if (seenKeys.has(key)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `inputSchema.fields 存在重复 key "${key}"`,
      });
    }
    seenKeys.add(key);

    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    if (!label || label.length > ASK_USER_MAX_LABEL_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${ctx}.label 必须是 1..${ASK_USER_MAX_LABEL_LENGTH} 字符的非空字符串`,
      });
    }

    const kindRaw = typeof raw.kind === "string" ? raw.kind.trim() : "";
    if (!INPUT_FIELD_KIND_SET.has(kindRaw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${ctx}.kind 必须是 ${EMPLOYEE_INPUT_FIELD_KINDS.join(" | ")} 之一`,
      });
    }
    const kind = kindRaw as EmployeeInputFieldKind;

    let options: EmployeeInputFieldOption[] | undefined;
    if (kind === "single_select" || kind === "multi_select") {
      options = normalizeOptions(raw.options, `${ctx}(${key})`);
    } else if (raw.options !== undefined && raw.options !== null) {
      if (!Array.isArray(raw.options) || raw.options.length > 0) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}): ${kind} 类型不允许携带非空 options`,
        });
      }
    }

    let required = false;
    if (raw.required !== undefined) {
      if (typeof raw.required !== "boolean") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).required 必须是布尔值`,
        });
      }
      required = raw.required;
    }

    let min: number | undefined;
    let max: number | undefined;
    if (raw.min !== undefined && raw.min !== null) {
      if (typeof raw.min !== "number" || !Number.isFinite(raw.min)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).min 必须是有限数字`,
        });
      }
      min = raw.min;
    }
    if (raw.max !== undefined && raw.max !== null) {
      if (typeof raw.max !== "number" || !Number.isFinite(raw.max)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).max 必须是有限数字`,
        });
      }
      max = raw.max;
    }
    if (min !== undefined && max !== undefined && min > max) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${ctx}(${key}): min 不能大于 max`,
      });
    }

    let pattern: string | undefined;
    if (raw.pattern !== undefined && raw.pattern !== null) {
      if (typeof raw.pattern !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).pattern 必须是字符串`,
        });
      }
      if (raw.pattern.length > INPUT_SCHEMA_MAX_PATTERN_LENGTH) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).pattern 长度不能超过 ${INPUT_SCHEMA_MAX_PATTERN_LENGTH}`,
        });
      }
      if (raw.pattern.length > 0) {
        try {
          new RegExp(raw.pattern);
        } catch {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `${ctx}(${key}).pattern 不是合法的正则表达式`,
          });
        }
        pattern = raw.pattern;
      }
    }

    const field: EmployeeInputField = {
      key,
      label,
      kind,
      required,
    };

    if (raw.description !== undefined && raw.description !== null) {
      if (typeof raw.description !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).description 必须是字符串`,
        });
      }
      const desc = raw.description.trim();
      if (desc.length > ASK_USER_MAX_OPTION_DESCRIPTION_LENGTH) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).description 长度不能超过 ${ASK_USER_MAX_OPTION_DESCRIPTION_LENGTH}`,
        });
      }
      if (desc.length > 0) field.description = desc;
    }

    if (raw.placeholder !== undefined && raw.placeholder !== null) {
      if (typeof raw.placeholder !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).placeholder 必须是字符串`,
        });
      }
      const placeholder = raw.placeholder.trim();
      if (placeholder.length > INPUT_SCHEMA_MAX_PLACEHOLDER_LENGTH) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `${ctx}(${key}).placeholder 长度不能超过 ${INPUT_SCHEMA_MAX_PLACEHOLDER_LENGTH}`,
        });
      }
      if (placeholder.length > 0) field.placeholder = placeholder;
    }

    if (options) field.options = options;
    if (min !== undefined) field.min = min;
    if (max !== undefined) field.max = max;
    if (pattern !== undefined) field.pattern = pattern;

    const defaultValue = validateDefaultForEmployeeField(
      field,
      raw.defaultValue,
      `${ctx}(${key})`,
    );
    if (defaultValue !== undefined) field.defaultValue = defaultValue;

    out.fields.push(field);
  }

  return out;
}
