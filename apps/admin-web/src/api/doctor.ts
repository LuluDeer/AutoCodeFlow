import { client } from './client';

/**
 * W46-1 / UI-32：控制面零消耗全栈体检（Doctor）API 客户端。
 *
 * 对接后端 `HealthController.doctor`（`GET /api/health/doctor`，仅管理员 ADMIN）：
 * - 绝对只读：零写库、零状态变更、零外部 LLM/MCP 调用、零 Token 消耗；
 * - 支持 `?checks=` 逗号分隔筛选单项或子集复检，缺省执行全部 7 项；
 * - 单项查询故障服务端隔离记为 `unknown`，不触发整份报告 500。
 */

/** 控制面只读自检的 7 项固定检查 ID（顺序与后端 `DOCTOR_CHECK_IDS` 严格一致）。 */
export const DOCTOR_CHECK_IDS = [
  'infra',
  'key_pools',
  'route_coverage',
  'pricing_coverage',
  'credentials',
  'mcp',
  'encryption',
] as const;

export type DoctorCheckId = (typeof DOCTOR_CHECK_IDS)[number];

/** 控制面自检四态：正常 / 告警 / 异常 / 未知。 */
export const DOCTOR_STATES = ['ok', 'warn', 'problem', 'unknown'] as const;

export type DoctorState = (typeof DOCTOR_STATES)[number];

/** 单项零消耗自检结果（对齐后端 `DoctorCheckItemDto`）。 */
export interface DoctorCheckItem {
  id: DoctorCheckId;
  title: string;
  state: DoctorState;
  summary: string;
  remediation?: string;
  durationMs: number;
  metrics: Record<string, unknown>;
}

/** 分状态计数统计（对齐后端 `DoctorCountsDto`）。 */
export interface DoctorCounts {
  total: number;
  ok: number;
  warn: number;
  problem: number;
  unknown: number;
}

/** `GET /api/health/doctor` 完整只读体检报告（对齐后端 `DoctorReportDto`）。 */
export interface DoctorReport {
  generatedAt: string;
  overallState: DoctorState;
  readOnly: true;
  configFingerprint: string;
  checksExecuted: DoctorCheckId[];
  counts: DoctorCounts;
  checks: DoctorCheckItem[];
  summaryMarkdown: string;
}

/** `doctorApi.run` 调用选项。 */
export interface RunDoctorOptions {
  /**
   * 要执行的检查项子集（数组或逗号分隔字符串）。
   * 省略、为空或包含全部 7 项时执行全量体检。
   */
  checks?: readonly DoctorCheckId[] | string;
  /** 可选取消信号（组件卸载或发起新体检时中止旧请求）。 */
  signal?: AbortSignal;
}

const DOCTOR_CHECK_ID_SET: ReadonlySet<string> = new Set(DOCTOR_CHECK_IDS);

function normalizeChecksParam(
  checks?: readonly DoctorCheckId[] | string,
): string | undefined {
  if (checks == null) return undefined;
  if (typeof checks === 'string') {
    const trimmed = checks.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  const picked = new Set<DoctorCheckId>();
  for (const id of checks) {
    if (DOCTOR_CHECK_ID_SET.has(id)) {
      picked.add(id);
    }
  }
  if (picked.size === 0 || picked.size === DOCTOR_CHECK_IDS.length) {
    return undefined;
  }
  return DOCTOR_CHECK_IDS.filter((id) => picked.has(id)).join(',');
}

export const doctorApi = {
  /**
   * 执行零消耗控制面只读体检（`GET /api/health/doctor`）。
   */
  run(options?: RunDoctorOptions): Promise<DoctorReport> {
    const checksParam = normalizeChecksParam(options?.checks);
    const config: { params?: { checks: string }; signal?: AbortSignal } = {};
    if (checksParam) config.params = { checks: checksParam };
    if (options?.signal) config.signal = options.signal;

    return Object.keys(config).length > 0
      ? client.get<DoctorReport>('/health/doctor', config)
      : client.get<DoctorReport>('/health/doctor');
  },
};
