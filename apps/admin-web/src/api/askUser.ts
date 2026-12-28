import { client } from './client';

/**
 * W47-5：数字员工结构化启动参数 Schema 与会话内 `ask_user` 交互提问 API 客户端。
 *
 * `client` 的 baseURL 已含 `/api`，此处统一使用相对路径：
 * - `GET  /agent/sessions/:sessionId/ask-user?status=`
 * - `POST /agent/sessions/:sessionId/ask-user/:promptId/answer`
 * - `GET  /employees/:employeeId/input-schema?versionId=`
 */

export const ASK_USER_PROMPT_STATUSES = [
  'pending',
  'answered',
  'cancelled',
  'expired',
] as const;

export type AskUserPromptStatus = (typeof ASK_USER_PROMPT_STATUSES)[number];

export const ASK_USER_QUESTION_KINDS = [
  'single_select',
  'multi_select',
  'boolean',
  'text',
] as const;

export type AskUserQuestionKind = (typeof ASK_USER_QUESTION_KINDS)[number];

export const ASK_USER_MAX_TEXT_ANSWER_LENGTH = 2000;

export interface AskUserOption {
  value: string;
  label: string;
  description?: string;
}

export interface AskUserQuestion {
  key: string;
  label: string;
  kind: AskUserQuestionKind;
  options?: AskUserOption[];
  required?: boolean;
  defaultValue?: unknown;
}

export interface AskUserPromptView {
  id: string;
  sessionId: string;
  toolCallId: string | null;
  title: string;
  description: string | null;
  questions: AskUserQuestion[];
  status: AskUserPromptStatus;
  answers: Record<string, unknown> | null;
  answeredBy: number | null;
  answeredAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface ListAskUserPromptsParams {
  status?: AskUserPromptStatus;
}

export interface ListAskUserPromptsResponse {
  sessionId: string;
  items: AskUserPromptView[];
  total: number;
  pendingCount: number;
  answeredCount: number;
}

export interface AnswerAskUserPromptPayload {
  answers: Record<string, unknown>;
  resume?: boolean;
}

export interface AnswerAskUserPromptResponse {
  prompt: AskUserPromptView;
  resumed: boolean;
  resumeAction: string | null;
}

export const EMPLOYEE_INPUT_FIELD_KINDS = [
  'text',
  'textarea',
  'number',
  'boolean',
  'date',
  'datetime',
  'single_select',
  'multi_select',
] as const;

export type EmployeeInputFieldKind =
  (typeof EMPLOYEE_INPUT_FIELD_KINDS)[number];

export const EMPLOYEE_VERSION_STATUSES = [
  'draft',
  'published',
  'deprecated',
] as const;

export type EmployeeVersionStatus = (typeof EMPLOYEE_VERSION_STATUSES)[number];

export interface EmployeeInputFieldOption {
  value: string;
  label: string;
  description?: string;
}

export interface EmployeeInputField {
  key: string;
  label: string;
  kind: EmployeeInputFieldKind;
  description?: string;
  placeholder?: string;
  required?: boolean;
  defaultValue?: unknown;
  options?: EmployeeInputFieldOption[];
  min?: number;
  max?: number;
  pattern?: string;
}

export interface EmployeeInputSchema {
  version?: number;
  title?: string;
  description?: string;
  submitLabel?: string;
  fields: EmployeeInputField[];
}

export interface GetEmployeeInputSchemaParams {
  versionId?: string;
}

export interface EmployeeInputSchemaResponse {
  employeeId: string;
  versionId: string | null;
  version: number | null;
  versionStatus: EmployeeVersionStatus | null;
  inputSchema: EmployeeInputSchema | null;
}

function buildSessionAskUserPath(sessionId: string): string {
  return `/agent/sessions/${encodeURIComponent(sessionId)}/ask-user`;
}

/** 列举指定会话的结构化提问卡片（待回答、已回答等，含计数）。 */
export function listAskUserPrompts(
  sessionId: string,
  params?: ListAskUserPromptsParams,
  signal?: AbortSignal,
): Promise<ListAskUserPromptsResponse> {
  return client.get<ListAskUserPromptsResponse>(
    buildSessionAskUserPath(sessionId),
    {
      params: params?.status ? { status: params.status } : undefined,
      signal,
      skipGlobalToast: true,
    },
  );
}

/** 提交结构化提问卡片回答，并按 `resume`（默认 true）唤醒等待中的会话。 */
export function answerAskUserPrompt(
  sessionId: string,
  promptId: string,
  payload: AnswerAskUserPromptPayload,
): Promise<AnswerAskUserPromptResponse> {
  return client.post<AnswerAskUserPromptResponse>(
    `${buildSessionAskUserPath(sessionId)}/${encodeURIComponent(promptId)}/answer`,
    payload,
  );
}

/** 读取数字员工生效/指定版本的结构化启动参数 Schema（未配置时 `inputSchema` 为 `null`）。 */
export function getEmployeeInputSchema(
  employeeId: string,
  params?: GetEmployeeInputSchemaParams,
  signal?: AbortSignal,
): Promise<EmployeeInputSchemaResponse> {
  return client.get<EmployeeInputSchemaResponse>(
    `/employees/${encodeURIComponent(employeeId)}/input-schema`,
    {
      params: params?.versionId ? { versionId: params.versionId } : undefined,
      signal,
      skipGlobalToast: true,
    },
  );
}

export const askUserApi = {
  listPrompts: listAskUserPrompts,
  answerPrompt: answerAskUserPrompt,
  getEmployeeInputSchema,
};

// ─── 纯数据规范化与文案格式化助手（组件共用，无副作用）────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 为 `ask_user` 问题列表生成初始受控草稿值（尊重各问题声明的合法 `defaultValue`）。 */
export function buildInitialAskUserAnswers(
  questions: readonly AskUserQuestion[],
): Record<string, unknown> {
  const initial: Record<string, unknown> = {};
  for (const question of questions) {
    const def = question.defaultValue;
    switch (question.kind) {
      case 'single_select': {
        const allowed = new Set((question.options ?? []).map((o) => o.value));
        if (typeof def === 'string' && allowed.has(def)) {
          initial[question.key] = def;
        }
        break;
      }
      case 'multi_select': {
        const allowed = new Set((question.options ?? []).map((o) => o.value));
        if (Array.isArray(def)) {
          const filtered = def.filter(
            (v): v is string => typeof v === 'string' && allowed.has(v),
          );
          initial[question.key] = Array.from(new Set(filtered));
        } else {
          initial[question.key] = [];
        }
        break;
      }
      case 'boolean': {
        initial[question.key] = typeof def === 'boolean' ? def : false;
        break;
      }
      case 'text': {
        initial[question.key] = typeof def === 'string' ? def : '';
        break;
      }
    }
  }
  return initial;
}

/** 将 `ask_user` 已冻结回答格式化为可读文本，供只读留痕卡片展示。 */
export function formatAskUserAnswerSummary(
  question: AskUserQuestion,
  rawValue: unknown,
  isEn: boolean,
): string {
  if (rawValue === undefined || rawValue === null) {
    return isEn ? 'Not provided' : '未填写';
  }
  if (question.kind === 'single_select' && typeof rawValue === 'string') {
    const option = question.options?.find((o) => o.value === rawValue);
    return option ? `${option.label} (${option.value})` : rawValue;
  }
  if (question.kind === 'multi_select' && Array.isArray(rawValue)) {
    if (rawValue.length === 0) return isEn ? 'None selected' : '未选择';
    return rawValue
      .map((item) => {
        const val = String(item);
        const option = question.options?.find((o) => o.value === val);
        return option ? `${option.label} (${option.value})` : val;
      })
      .join(', ');
  }
  if (question.kind === 'boolean' && typeof rawValue === 'boolean') {
    return rawValue ? (isEn ? 'Yes' : '是') : isEn ? 'No' : '否';
  }
  const text = String(rawValue).trim();
  return text || (isEn ? 'Not provided' : '未填写');
}

function isValidValueForEmployeeField(
  field: EmployeeInputField,
  value: unknown,
): boolean {
  if (value === undefined || value === null) return false;
  switch (field.kind) {
    case 'text':
    case 'textarea':
    case 'date':
    case 'datetime':
      return typeof value === 'string';
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      if (field.min !== undefined && value < field.min) return false;
      if (field.max !== undefined && value > field.max) return false;
      return true;
    case 'boolean':
      return typeof value === 'boolean';
    case 'single_select': {
      const allowed = new Set((field.options ?? []).map((o) => o.value));
      return typeof value === 'string' && allowed.has(value);
    }
    case 'multi_select': {
      if (!Array.isArray(value)) return false;
      const allowed = new Set((field.options ?? []).map((o) => o.value));
      return value.every(
        (item) => typeof item === 'string' && allowed.has(item),
      );
    }
  }
}

/** 过滤 `localStorage` 中保存的旧草稿值，仅保留仍符合当前 Schema 类型与选项枚举的值。 */
export function sanitizeSavedLaunchValues(
  schema: EmployeeInputSchema,
  raw: unknown,
): Record<string, unknown> {
  if (!isPlainRecord(raw)) return {};
  const cleaned: Record<string, unknown> = {};
  for (const field of schema.fields) {
    const candidate = raw[field.key];
    if (isValidValueForEmployeeField(field, candidate)) {
      cleaned[field.key] =
        field.kind === 'multi_select' && Array.isArray(candidate)
          ? Array.from(new Set(candidate as string[]))
          : candidate;
    }
  }
  return cleaned;
}

/** 合并「本地记忆值 > Schema 默认值 > 字段空初值」，并返回哪些字段命中了上次记忆值。 */
export function buildInitialLaunchValues(
  schema: EmployeeInputSchema,
  saved?: Readonly<Record<string, unknown>> | null,
): { values: Record<string, unknown>; restoredKeys: string[] } {
  const values: Record<string, unknown> = {};
  const restoredKeys: string[] = [];

  for (const field of schema.fields) {
    const savedVal = saved?.[field.key];
    if (saved && field.key in saved && isValidValueForEmployeeField(field, savedVal)) {
      values[field.key] = savedVal;
      restoredKeys.push(field.key);
      continue;
    }

    if (
      field.defaultValue !== undefined &&
      isValidValueForEmployeeField(field, field.defaultValue)
    ) {
      values[field.key] = field.defaultValue;
      continue;
    }

    switch (field.kind) {
      case 'boolean':
        values[field.key] = false;
        break;
      case 'multi_select':
        values[field.key] = [];
        break;
      case 'text':
      case 'textarea':
      case 'date':
      case 'datetime':
        values[field.key] = '';
        break;
      case 'number':
      case 'single_select':
        values[field.key] = undefined;
        break;
    }
  }

  return { values, restoredKeys };
}

/**
 * 将填写好的数字员工结构化启动表单值拼装为清晰、易读且便于数字员工解析的结构化指令文本。
 * 忽略未填写的可选空字段；显式保留 `false` 与 `0`。
 */
export function formatStructuredLaunchPrompt(
  schema: EmployeeInputSchema,
  values: Readonly<Record<string, unknown>>,
  isEn: boolean,
): string {
  const headingTitle =
    schema.title?.trim() ||
    (isEn ? 'Structured Launch Parameters' : '结构化启动参数');
  const lines: string[] = [isEn ? `[${headingTitle}]` : `【${headingTitle}】`];

  for (const field of schema.fields) {
    const raw = values[field.key];
    if (raw === undefined || raw === null) continue;

    switch (field.kind) {
      case 'single_select': {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const val = raw.trim();
        const opt = field.options?.find((o) => o.value === val);
        const display = opt ? `${opt.label} (${opt.value})` : val;
        lines.push(`- ${field.label} (${field.key}): ${display}`);
        break;
      }
      case 'multi_select': {
        if (!Array.isArray(raw) || raw.length === 0) continue;
        const displays = raw.map((item) => {
          const val = String(item);
          const opt = field.options?.find((o) => o.value === val);
          return opt ? `${opt.label} (${opt.value})` : val;
        });
        lines.push(`- ${field.label} (${field.key}): ${displays.join(', ')}`);
        break;
      }
      case 'boolean': {
        if (typeof raw !== 'boolean') continue;
        const boolLabel = raw
          ? isEn
            ? 'Yes (true)'
            : '是 (true)'
          : isEn
            ? 'No (false)'
            : '否 (false)';
        lines.push(`- ${field.label} (${field.key}): ${boolLabel}`);
        break;
      }
      case 'number': {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
        lines.push(`- ${field.label} (${field.key}): ${raw}`);
        break;
      }
      case 'textarea': {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        if (trimmed.includes('\n')) {
          const indented = trimmed
            .split('\n')
            .map((line) => `  ${line}`)
            .join('\n');
          lines.push(`- ${field.label} (${field.key}):\n${indented}`);
        } else {
          lines.push(`- ${field.label} (${field.key}): ${trimmed}`);
        }
        break;
      }
      case 'text':
      case 'date':
      case 'datetime': {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        lines.push(`- ${field.label} (${field.key}): ${trimmed}`);
        break;
      }
    }
  }

  return lines.join('\n');
}
