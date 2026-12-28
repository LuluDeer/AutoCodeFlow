import { client } from './client';

/**
 * 工作台会话一键蒸馏（Crystallize）API 客户端。
 *
 * 后端路由：`POST /api/agent/sessions/:id/crystallize`
 * （`client` baseURL 已含 `/api`，且响应拦截器已拆 `{ code, data, message }` 信封）。
 *
 * 契约对齐：`apps/admin-api/src/modules/agent/crystallize/dto/session-crystallize.dto.ts`
 * - `dryRun: true`：仅提取会话轨迹并返回完整可编辑预览（不落库）；
 * - `dryRun: false`：按 `target` 落库为草稿态 SOP（`status: 'draft'`）或默认禁用态个人自动化规则（`enabled: false`）。
 *
 * 类型策略：本文件仅导出字面量镜像联合类型与内联契约签名，避免触碰 `check-web-type-drift` 棘轮。
 */

/** 蒸馏沉淀目标类型。 */
export const CRYSTALLIZE_TARGETS = ['sop_draft', 'personal_automation'] as const;
export type CrystallizeTarget = (typeof CRYSTALLIZE_TARGETS)[number];

/** 参数槽位数据类型。 */
export const CRYSTALLIZE_PARAM_TYPES = [
  'string',
  'number',
  'boolean',
  'date',
  'enum',
] as const;
export type CrystallizeParamType = (typeof CRYSTALLIZE_PARAM_TYPES)[number];

/** 个人自动化触发类型（与后端 PERSONAL_AUTOMATION_TRIGGER_TYPES 同口径）。 */
export const CRYSTALLIZE_TRIGGER_TYPES = [
  'schedule',
  'webhook',
  'manual',
  'task_failed',
  'approval_pending',
  'mention',
] as const;
export type CrystallizeTriggerType = (typeof CRYSTALLIZE_TRIGGER_TYPES)[number];

/** 个人自动化动作类型（与后端 PERSONAL_AUTOMATION_ACTION_TYPES 同口径）。 */
export const CRYSTALLIZE_ACTION_TYPES = [
  'run_employee',
  'notify',
  'run_task',
  'record',
] as const;
export type CrystallizeActionType = (typeof CRYSTALLIZE_ACTION_TYPES)[number];

/** 后端校验上限与格式约束常量。 */
export const CRYSTALLIZE_PARAM_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
export const CRYSTALLIZE_SOP_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
export const CRYSTALLIZE_MAX_PARAMS = 30;
export const CRYSTALLIZE_TITLE_MAX = 160;
export const CRYSTALLIZE_DESCRIPTION_MAX = 1000;
export const CRYSTALLIZE_PROMPT_TEMPLATE_MAX = 4000;
export const CRYSTALLIZE_BODY_MARKDOWN_MAX = 200_000;
export const CRYSTALLIZE_PARAM_LABEL_MAX = 80;
export const CRYSTALLIZE_PARAM_VALUE_MAX = 200;

/** 个人定时自动化快捷 Cron 预设（严格 5 字段标准 Cron）。 */
export const CRYSTALLIZE_CRON_PRESETS = [
  {
    key: 'daily_9',
    cron: '0 9 * * *',
    labelZh: '每天 09:00',
    labelEn: 'Daily 09:00',
  },
  {
    key: 'monday_9',
    cron: '0 9 * * 1',
    labelZh: '每周一 09:00',
    labelEn: 'Every Mon 09:00',
  },
  {
    key: 'hourly',
    cron: '0 * * * *',
    labelZh: '每小时',
    labelEn: 'Hourly',
  },
  {
    key: 'weekdays_9',
    cron: '0 9 * * 1-5',
    labelZh: '工作日 09:00',
    labelEn: 'Weekdays 09:00',
  },
  {
    key: 'every_30m',
    cron: '*/30 * * * *',
    labelZh: '每 30 分钟',
    labelEn: 'Every 30 min',
  },
] as const;

const CRYSTALLIZE_TIMEOUT_MS = 45_000;

const CRON_FIELD_PART_RE = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/;
const CRON_FIELD_BOUNDS: readonly (readonly [number, number])[] = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // dayOfMonth
  [1, 12], // month
  [0, 7], // dayOfWeek (0 or 7 = Sunday)
];
const MONTH_MAX_DAYS: readonly number[] = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function parseCronFieldSet(raw: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of raw.split(',')) {
    const m = CRON_FIELD_PART_RE.exec(part);
    if (!m) return null;
    const step = m[3] !== undefined ? Number.parseInt(m[3], 10) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      lo = Number.parseInt(m[1], 10);
      hi = m[2] !== undefined ? Number.parseInt(m[2], 10) : m[3] !== undefined ? max : lo;
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null;
      if (lo < min || hi > max || lo > hi) return null;
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out.size > 0 ? out : null;
}

/**
 * 校验严格 5 字段标准 Cron（与后端 `parseCron5Field` 同口径：分 时 日 月 周）。
 */
export function isValidCron5FieldClient(expr: string | null | undefined): boolean {
  if (typeof expr !== 'string') return false;
  const trimmed = expr.trim();
  if (!trimmed || trimmed.length > 120) return false;
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return false;
  const sets = fields.map((field, index) =>
    parseCronFieldSet(field, CRON_FIELD_BOUNDS[index][0], CRON_FIELD_BOUNDS[index][1]),
  );
  if (sets.some((set) => set === null)) return false;
  const domSet = sets[2]!;
  const monthSet = sets[3]!;
  // 排除不可能日期（如 2 月 30 日、4 月 31 日）。
  let hasPossibleDate = false;
  for (const month of monthSet) {
    const maxDay = MONTH_MAX_DAYS[month] ?? 31;
    for (const day of domSet) {
      if (day <= maxDay) {
        hasPossibleDate = true;
        break;
      }
    }
    if (hasPossibleDate) break;
  }
  return hasPossibleDate;
}

/** 校验参数槽位机器标识（小写字母开头，仅含小写字母/数字/下划线，1..64）。 */
export function isValidCrystallizeParamName(name: string | null | undefined): boolean {
  if (typeof name !== 'string') return false;
  return CRYSTALLIZE_PARAM_NAME_RE.test(name.trim());
}

/** 校验 SOP Slug（小写字母/数字开头，仅含小写字母/数字/连字符，1..128）。 */
export function isValidCrystallizeSopSlug(slug: string | null | undefined): boolean {
  if (typeof slug !== 'string') return false;
  return CRYSTALLIZE_SOP_SLUG_RE.test(slug.trim());
}

/** 将任意输入规整为合法的 snake_case 参数名草稿。 */
export function sanitizeParamNameDraft(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return '';
  const prefixed = /^[a-z]/.test(cleaned) ? cleaned : `p_${cleaned}`;
  return prefixed.slice(0, 64);
}

/** 将标题或用户输入规整为合法的 kebab-case SOP Slug 草稿。 */
export function sanitizeSopSlugDraft(raw: string, fallbackSessionId?: string): string {
  const ascii = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  if (ascii && CRYSTALLIZE_SOP_SLUG_RE.test(ascii)) {
    return ascii;
  }
  const suffix = (fallbackSessionId ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8);
  return suffix ? `session-sop-${suffix}` : 'session-sop-draft';
}

/** 将常见 5 字段 Cron 表达式转为可读自然语言说明（未知合法表达返回通用说明）。 */
export function describeCronExpression(expr: string, isEn: boolean): string | null {
  const normalized = expr.trim().replace(/\s+/g, ' ');
  if (!isValidCron5FieldClient(normalized)) return null;

  const preset = CRYSTALLIZE_CRON_PRESETS.find((item) => item.cron === normalized);
  if (preset) {
    return isEn
      ? `Runs ${preset.labelEn} (server local time)`
      : `按服务端本地时间「${preset.labelZh}」执行`;
  }

  const [min, hour, dom, month, dow] = normalized.split(' ');
  const pad2 = (v: string) => v.padStart(2, '0');
  const isDigit = (v: string) => /^\d+$/.test(v);

  if (min.startsWith('*/') && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    const step = min.slice(2);
    return isEn ? `Every ${step} minutes` : `每 ${step} 分钟执行一次`;
  }
  if (isDigit(min) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    return isEn ? `Every hour at :${pad2(min)}` : `每小时第 ${pad2(min)} 分执行`;
  }
  if (isDigit(min) && isDigit(hour) && dom === '*' && month === '*') {
    const hhmm = `${pad2(hour)}:${pad2(min)}`;
    if (dow === '*') {
      return isEn ? `Every day at ${hhmm}` : `每天 ${hhmm} 执行`;
    }
    if (dow === '1-5') {
      return isEn ? `Weekdays (Mon–Fri) at ${hhmm}` : `每周一至周五 ${hhmm} 执行`;
    }
    const weekdayNamesZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    const weekdayNamesEn = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    if (isDigit(dow)) {
      const idx = Number.parseInt(dow, 10);
      return isEn
        ? `Every ${weekdayNamesEn[idx] ?? dow} at ${hhmm}`
        : `每${weekdayNamesZh[idx] ?? `周${dow}`} ${hhmm} 执行`;
    }
  }
  return isEn
    ? 'Valid 5-field cron (minute hour day month weekday)'
    : '合法的 5 字段标准 Cron（分 时 日 月 周）';
}

/**
 * 调用 `POST /api/agent/sessions/:id/crystallize` 执行预览或落库。
 */
export function crystallizeSession(
  sessionId: string,
  payload: {
    dryRun?: boolean;
    target?: CrystallizeTarget;
    title?: string;
    slug?: string;
    description?: string;
    promptTemplate?: string;
    bodyMarkdown?: string;
    paramsSchema?: Array<{
      name: string;
      label: string;
      type: CrystallizeParamType;
      required: boolean;
      defaultValue: string | null;
      example: string;
    }>;
    triggerType?: CrystallizeTriggerType;
    cron?: string;
    actionType?: CrystallizeActionType;
    employeeId?: string;
    taskId?: string;
    notifySummary?: boolean;
  },
  signal?: AbortSignal,
): Promise<{
  sessionId: string;
  target: CrystallizeTarget;
  dryRun: boolean;
  suggestedTitle: string;
  goalSummary: string;
  promptTemplate: string;
  paramsSchema: Array<{
    name: string;
    label: string;
    type: CrystallizeParamType;
    required: boolean;
    defaultValue: string | null;
    example: string;
  }>;
  detectedTools: Array<{
    toolName: string;
    tier: string;
    capabilityKey: string | null;
    callCount: number;
    okCount: number;
    sampleArgs: Record<string, unknown> | null;
  }>;
  suggestedCron: string;
  suggestedTriggerType: CrystallizeTriggerType;
  sopDraftPreview: {
    slug: string;
    title: string;
    status: 'draft';
    frontMatterYaml: string;
    frontMatterJson: Record<string, unknown>;
    bodyMarkdown: string;
    paramsSchema: Array<{
      name: string;
      label: string;
      type: CrystallizeParamType;
      required: boolean;
      defaultValue: string | null;
      example: string;
    }>;
    sourceSessionId: string;
  };
  automationPreview: {
    name: string;
    description: string;
    triggerType: CrystallizeTriggerType;
    triggerConfig: Record<string, unknown>;
    actionType: CrystallizeActionType;
    actionConfig: Record<string, unknown>;
    enabled: boolean;
    sourceSessionId: string;
  };
  created: {
    target: CrystallizeTarget;
    id: string;
    slug: string | null;
    title: string;
    status: string;
    enabled?: boolean;
    sourceSessionId: string;
  } | null;
}> {
  const cleanBody: Record<string, unknown> = {};

  if (payload.dryRun !== undefined) cleanBody.dryRun = payload.dryRun;
  if (payload.target !== undefined) cleanBody.target = payload.target;
  if (payload.title !== undefined && payload.title.trim()) {
    cleanBody.title = payload.title.trim().slice(0, CRYSTALLIZE_TITLE_MAX);
  }
  if (payload.slug !== undefined && payload.slug.trim()) {
    cleanBody.slug = payload.slug.trim();
  }
  if (payload.description !== undefined && payload.description.trim()) {
    cleanBody.description = payload.description.trim().slice(0, CRYSTALLIZE_DESCRIPTION_MAX);
  }
  if (payload.promptTemplate !== undefined && payload.promptTemplate.trim()) {
    cleanBody.promptTemplate = payload.promptTemplate
      .trim()
      .slice(0, CRYSTALLIZE_PROMPT_TEMPLATE_MAX);
  }
  if (payload.bodyMarkdown !== undefined && payload.bodyMarkdown.trim()) {
    cleanBody.bodyMarkdown = payload.bodyMarkdown.slice(0, CRYSTALLIZE_BODY_MARKDOWN_MAX);
  }
  if (payload.paramsSchema !== undefined) {
    cleanBody.paramsSchema = payload.paramsSchema
      .slice(0, CRYSTALLIZE_MAX_PARAMS)
      .map((item) => {
        const name = item.name.trim();
        const label = (item.label ?? '').trim().slice(0, CRYSTALLIZE_PARAM_LABEL_MAX) || name;
        const rawDefault = item.defaultValue === null ? '' : String(item.defaultValue ?? '').trim();
        const defaultValue = rawDefault ? rawDefault.slice(0, CRYSTALLIZE_PARAM_VALUE_MAX) : null;
        const example = String(item.example ?? '')
          .trim()
          .slice(0, CRYSTALLIZE_PARAM_VALUE_MAX);
        return {
          name,
          label,
          type: item.type,
          required: Boolean(item.required),
          defaultValue,
          example,
        };
      });
  }
  if (payload.triggerType !== undefined) cleanBody.triggerType = payload.triggerType;
  if (payload.cron !== undefined && payload.cron.trim()) {
    cleanBody.cron = payload.cron.trim().slice(0, 120);
  }
  if (payload.actionType !== undefined) cleanBody.actionType = payload.actionType;
  if (payload.employeeId !== undefined && payload.employeeId.trim()) {
    cleanBody.employeeId = payload.employeeId.trim().slice(0, 64);
  }
  if (payload.taskId !== undefined && payload.taskId.trim()) {
    cleanBody.taskId = payload.taskId.trim().slice(0, 64);
  }
  if (payload.notifySummary !== undefined) {
    cleanBody.notifySummary = payload.notifySummary;
  }

  return client.post(
    `/agent/sessions/${encodeURIComponent(sessionId.trim())}/crystallize`,
    cleanBody,
    {
      ...(signal ? { signal } : {}),
      timeout: CRYSTALLIZE_TIMEOUT_MS,
    },
  );
}

/** Step 1：预览模式（`dryRun: true`），只提取不写库，同时返回 SOP 草稿与自动化规则双份预览。 */
export function previewSessionCrystallize(
  sessionId: string,
  options?: { target?: CrystallizeTarget },
  signal?: AbortSignal,
) {
  return crystallizeSession(
    sessionId,
    {
      dryRun: true,
      ...(options?.target ? { target: options.target } : {}),
    },
    signal,
  );
}

/** Step 2：落库模式（`dryRun: false`），写入草稿态 SOP 或默认禁用态个人自动化规则。 */
export function commitSessionCrystallize(
  sessionId: string,
  payload: Omit<Parameters<typeof crystallizeSession>[1], 'dryRun' | 'target'> & {
    target: CrystallizeTarget;
  },
  signal?: AbortSignal,
) {
  return crystallizeSession(
    sessionId,
    {
      ...payload,
      dryRun: false,
    },
    signal,
  );
}
