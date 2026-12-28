/**
 * C8（Wave 25）员工在岗时段 —— 渲染层纯函数（无 React / 无 window）。
 *
 * 后端 `GET /api/employees/:id/work-schedule` 返回 null（未配置 = 默认全时允许）
 * 或 {id, employeeId, enabled, startHour, endHour, timezone, workDays,
 *     createdAt, updatedAt}。
 *
 * 语义严格对齐后端 work-schedule.util.ts：
 *   - 窗口 [startHour:00, endHour:00) 按 schedule.timezone 的 IANA 墙钟解释，
 *     用 Intl.DateTimeFormat 取当地星期/小时（不读宿主时区）；
 *   - startHour >= endHour 是跨零点窗（22→6：当天 22:00–23:59 与次日
 *     00:00–05:59）；startHour === endHour 是 24 小时整圈；
 *   - 跨夜凌晨段归前一天（开班日）的工作日：workDays=[1] + 22→6 ⇒ 周二 05:00
 *     在岗（属于周一班），周二 22:00 不在岗；
 *   - **enabled=false 与 null 一样是全时允许**（不是停用员工，也不是已下班）；
 *   - 时区非法 / 配置坏值不崩：返回 invalid 态，不猜在岗。
 *
 * 「在岗」只表示落在工作时段窗内，**不等于有可用算力**（配额/节点是另一回事）。
 */

export interface WorkScheduleView {
  enabled: boolean;
  startHour: number;
  endHour: number;
  timezone: string;
  workDays: number[];
}

export type WorkScheduleState = 'on-duty' | 'off-duty' | 'full-time' | 'disabled' | 'invalid';

export interface WorkScheduleStatus {
  state: WorkScheduleState;
  /** 短标签：在岗 / 已下班 / 全时 / 未启用 / 配置无法解析 */
  label: string;
  /** null = 无法判断（坏配置）；全时/未启用按后端语义为 true。 */
  inWindow: boolean | null;
  /** 一行完整文案（含「在岗时段：」前缀）。 */
  line: string;
}

/** 与在岗状态并排展示的提醒：在岗 ≠ 有算力。 */
export const WORK_SCHEDULE_COMPUTE_NOTE =
  '在岗只表示处于工作时段，不代表有可用算力。';

const DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isHourStart(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 23;
}

function isHourEnd(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 24;
}

function cleanWorkDays(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const out: number[] = [];
  for (const day of value) {
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6) return null;
    if (!out.includes(day)) out.push(day);
  }
  return out.sort((a, b) => a - b);
}

/**
 * 响应 data 的防御性归一。null → null（未配置）；坏形状 → null。
 * 注意：调用方要用 parseWorkSchedule 区分「显式 null」与「坏数据」。
 */
export function normalizeWorkSchedule(raw: unknown): WorkScheduleView | null {
  const value = recordOf(raw);
  if (!value) return null;
  if (typeof value.enabled !== 'boolean') return null;
  if (!isHourStart(value.startHour) || !isHourEnd(value.endHour)) return null;
  if (typeof value.timezone !== 'string' || value.timezone.trim() === '') return null;
  const workDays = cleanWorkDays(value.workDays);
  if (!workDays) return null;
  return {
    enabled: value.enabled,
    startHour: value.startHour,
    endHour: value.endHour,
    timezone: value.timezone.trim(),
    workDays,
  };
}

export type WorkScheduleParse =
  | { kind: 'none' }
  | { kind: 'ok'; schedule: WorkScheduleView }
  | { kind: 'invalid' };

export function parseWorkSchedule(raw: unknown): WorkScheduleParse {
  if (raw === null) return { kind: 'none' };
  const schedule = normalizeWorkSchedule(raw);
  return schedule ? { kind: 'ok', schedule } : { kind: 'invalid' };
}

/** 工作日 0=周日 … 6=周六 → 「周一–周五」/「每天」/「周日、周三」。 */
export function formatWorkScheduleDays(days: readonly number[]): string {
  const clean = [
    ...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)),
  ].sort((a, b) => a - b);
  if (clean.length === 0) return '未设置工作日';
  if (clean.length === 7) return '每天';

  const runs: number[][] = [];
  let run: number[] = [clean[0]];
  for (let i = 1; i < clean.length; i += 1) {
    if (clean[i] === clean[i - 1] + 1) {
      run.push(clean[i]);
    } else {
      runs.push(run);
      run = [clean[i]];
    }
  }
  runs.push(run);

  // 首尾在周界上相连（…周六 → 周日…）时并成一段，避免「周日–周一、周五–周六」。
  if (runs.length > 1 && runs[0][0] === 0 && runs[runs.length - 1][runs[runs.length - 1].length - 1] === 6) {
    const last = runs.pop() as number[];
    runs[0] = [...last, ...runs[0]];
  }

  return runs
    .map((part) =>
      part.length === 1
        ? DAY_NAMES[part[0]]
        : `${DAY_NAMES[part[0]]}–${DAY_NAMES[part[part.length - 1]]}`,
    )
    .join('、');
}

function hourText(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

/** 09→18 ⇒「09:00–18:00」；22→6 ⇒「22:00–次日 06:00」；9→9 ⇒「全天 24 小时」。 */
export function formatWorkScheduleHours(startHour: number, endHour: number): string {
  if (startHour === endHour) return '全天 24 小时';
  if (startHour > endHour) return `${hourText(startHour)}–次日 ${hourText(endHour)}`;
  return `${hourText(startHour)}–${hourText(endHour)}`;
}

/** 例如「周一–周五 09:00–18:00（Asia/Shanghai）」。 */
export function describeWorkSchedule(
  schedule: Pick<WorkScheduleView, 'startHour' | 'endHour' | 'timezone' | 'workDays'>,
): string {
  return `${formatWorkScheduleDays(schedule.workDays)} ${formatWorkScheduleHours(
    schedule.startHour,
    schedule.endHour,
  )}（${schedule.timezone}）`;
}

/**
 * 按 schedule.timezone 的墙钟取当地星期（0=周日…6=周六）与分钟数。
 * 时区非法 / now 非法 → null（调用方走 invalid 态，不崩）。
 */
export function workScheduleLocalClock(
  now: Date,
  timezone: string,
): { weekday: number; minuteOfDay: number } | null {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return null;
  if (typeof timezone !== 'string' || timezone.trim() === '') return null;
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const parts = formatter.formatToParts(now);
    let weekday = -1;
    let hour = -1;
    let minute = -1;
    for (const part of parts) {
      if (part.type === 'weekday') weekday = WEEKDAY_INDEX[part.value] ?? -1;
      else if (part.type === 'hour') hour = Number(part.value) % 24;
      else if (part.type === 'minute') minute = Number(part.value);
    }
    if (weekday < 0 || hour < 0 || minute < 0) return null;
    return { weekday, minuteOfDay: hour * 60 + minute };
  } catch {
    return null;
  }
}

/** 与后端 isWithinValidated 同一套边界：开始含、结束不含、跨夜归前一天。 */
function withinScheduleWindow(
  clock: { weekday: number; minuteOfDay: number },
  schedule: WorkScheduleView,
): boolean {
  const start = schedule.startHour * 60;
  const end = schedule.endHour * 60;
  const minute = clock.minuteOfDay;
  if (start < end) {
    return (
      schedule.workDays.includes(clock.weekday) && minute >= start && minute < end
    );
  }
  // 跨零点（含 start === end 的 24 小时整圈）。
  if (minute >= start) return schedule.workDays.includes(clock.weekday);
  if (minute < end) return schedule.workDays.includes((clock.weekday + 6) % 7);
  return false;
}

function invalidStatus(line = '在岗时段：配置无法解析'): WorkScheduleStatus {
  return { state: 'invalid', label: '配置无法解析', inWindow: null, line };
}

/**
 * 当前在岗状态。null（未配置）→ 全时；enabled=false → 未启用（按全时在岗处理）；
 * 其余按 timezone 的当地星期/小时判窗。时区非法/坏值 → invalid，绝不抛。
 */
export function workScheduleStatus(
  schedule: WorkScheduleView | null | undefined,
  now: Date,
): WorkScheduleStatus {
  if (schedule === null || schedule === undefined) {
    return {
      state: 'full-time',
      label: '全时',
      inWindow: true,
      line: '全时在岗（未设置工作时段）',
    };
  }

  const normalized = normalizeWorkSchedule(schedule);
  if (!normalized) return invalidStatus();
  if (!normalized.enabled) {
    return {
      state: 'disabled',
      label: '未启用',
      inWindow: true,
      line: '在岗时段：未启用（按全时在岗处理）· 当前：在岗',
    };
  }

  const clock = workScheduleLocalClock(now, normalized.timezone);
  if (!clock) return invalidStatus(`在岗时段：时区无效（${normalized.timezone}）`);

  const inWindow = withinScheduleWindow(clock, normalized);
  return {
    state: inWindow ? 'on-duty' : 'off-duty',
    label: inWindow ? '在岗' : '已下班',
    inWindow,
    line: `在岗时段：${describeWorkSchedule(normalized)} · 当前：${inWindow ? '在岗' : '已下班'}`,
  };
}

export type EmployeeWorkScheduleOutcome =
  | { kind: 'ok'; schedule: WorkScheduleView | null }
  | { kind: 'invalid' }
  | { kind: 'error'; message: string };

/** IPC 包络 → 四态（ok:null=未配置 / ok / invalid 坏数据 / error）。 */
export function employeeWorkScheduleOutcome(raw: unknown): EmployeeWorkScheduleOutcome {
  const value = recordOf(raw);
  if (!value) return { kind: 'error', message: '工作时段返回格式异常' };

  if (value.ok === true) {
    if (value.data === null) return { kind: 'ok', schedule: null };
    const schedule = normalizeWorkSchedule(value.data);
    if (!schedule) return { kind: 'invalid' };
    return { kind: 'ok', schedule };
  }

  if (value.ok === false) {
    const message =
      typeof value.error === 'string' && value.error.trim() !== ''
        ? value.error.trim()
        : '加载工作时段失败';
    return { kind: 'error', message };
  }

  return { kind: 'error', message: '工作时段返回格式异常' };
}
