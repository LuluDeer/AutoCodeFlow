/**
 * W47-5（UX-F5）：数字员工结构化启动参数 Schema 与会话内 `ask_user` 交互提问域类型与常量。
 */

/** 会话归属写守卫资源名（与 `@WriteGuard("agent-session", { scope: "ownership" })` 对齐）。 */
export const ASK_USER_WRITE_GUARD_RESOURCE = "agent-session" as const;

export const ASK_USER_PROMPT_STATUSES = [
  "pending",
  "answered",
  "cancelled",
  "expired",
] as const;

export type AskUserPromptStatus = (typeof ASK_USER_PROMPT_STATUSES)[number];

export const ASK_USER_QUESTION_KINDS = [
  "single_select",
  "multi_select",
  "boolean",
  "text",
] as const;

export type AskUserQuestionKind = (typeof ASK_USER_QUESTION_KINDS)[number];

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

export const EMPLOYEE_INPUT_FIELD_KINDS = [
  "text",
  "textarea",
  "number",
  "boolean",
  "date",
  "datetime",
  "single_select",
  "multi_select",
] as const;

export type EmployeeInputFieldKind =
  (typeof EMPLOYEE_INPUT_FIELD_KINDS)[number];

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

export const ASK_USER_MAX_TITLE_LENGTH = 200;
export const ASK_USER_MAX_DESCRIPTION_LENGTH = 500;
export const ASK_USER_MAX_QUESTIONS = 20;
export const ASK_USER_MAX_OPTIONS = 50;
export const ASK_USER_MAX_KEY_LENGTH = 64;
export const ASK_USER_MAX_LABEL_LENGTH = 200;
export const ASK_USER_MAX_OPTION_VALUE_LENGTH = 120;
export const ASK_USER_MAX_OPTION_DESCRIPTION_LENGTH = 300;
export const ASK_USER_MAX_TEXT_ANSWER_LENGTH = 2000;
export const ASK_USER_MIN_EXPIRES_SECONDS = 60;
export const ASK_USER_MAX_EXPIRES_SECONDS = 604_800; // 7 days

export const INPUT_SCHEMA_MAX_FIELDS = 40;
export const INPUT_SCHEMA_MAX_TITLE_LENGTH = 200;
export const INPUT_SCHEMA_MAX_DESCRIPTION_LENGTH = 1000;
export const INPUT_SCHEMA_MAX_SUBMIT_LABEL_LENGTH = 64;
export const INPUT_SCHEMA_MAX_PLACEHOLDER_LENGTH = 200;
export const INPUT_SCHEMA_MAX_PATTERN_LENGTH = 256;
