/**
 * C8（Wave 25）员工抽屉「在岗时段」一行只读。
 *
 * 数据源：acfConsole:employeeWorkScheduleGet（main/acf-console/employee-work-schedule.ts）。
 * 只读：**没有编辑入口**（后端 PUT 是 ADMIN 面，不搬进客户端）。
 *
 * 文案：`在岗时段：周一–周五 09:00–18:00（Asia/Shanghai）· 当前：在岗`；
 * 未配置（null）→ `全时在岗（未设置工作时段）`。时区总是显式标注；
 * 「在岗」只表示在工作时段窗内，不等于有可用算力。
 *
 * active=false 不发请求；切员工清空并作废在途响应（同 EmployeeAuditSection）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Spinner } from '../ui';
import {
  WORK_SCHEDULE_COMPUTE_NOTE,
  employeeWorkScheduleOutcome,
  workScheduleStatus,
  type EmployeeWorkScheduleOutcome,
} from './work-schedule-view';

/** 可注入桥（selftest 用）；默认走 window.electronAPI.acfConsole.employeeWorkScheduleGet。 */
export interface EmployeeWorkScheduleApi {
  /** 返回 main 的原始 IPC 包络 {ok:true,data}|{ok:false,error}。 */
  get: (employeeId: string) => Promise<unknown>;
}

export interface WorkScheduleLineProps {
  employeeId: string;
  /** 面板是否在前台；false 时不发任何请求。 */
  active?: boolean;
  /** 可注入桥（selftest）；默认走 preload 的 acfConsole.employeeWorkScheduleGet。 */
  api?: EmployeeWorkScheduleApi;
}

function defaultGet(employeeId: string): Promise<unknown> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('工作时段通道不可用'));
  }
  const host = (
    window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } }
  ).electronAPI;
  const fn = host?.acfConsole?.employeeWorkScheduleGet;
  if (typeof fn !== 'function') {
    return Promise.reject(new Error('工作时段通道不可用'));
  }
  return Promise.resolve((fn as (input: unknown) => unknown)({ employeeId }));
}

const defaultApi: EmployeeWorkScheduleApi = { get: (employeeId) => defaultGet(employeeId) };

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim() !== '') return err.message;
  if (typeof err === 'string' && err.trim() !== '') return err;
  return '加载工作时段失败';
}

export default function WorkScheduleLine({
  employeeId,
  active = true,
  api = defaultApi,
}: WorkScheduleLineProps): React.JSX.Element {
  const [outcome, setOutcome] = useState<EmployeeWorkScheduleOutcome | null>(null);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(() => new Date());

  const aliveRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  // 换员工：作废在途响应并清空上一位员工的状态（防串号）。
  useEffect(() => {
    seqRef.current += 1;
    setOutcome(null);
    setLoading(false);
  }, [employeeId, api]);

  const load = useCallback(async (): Promise<void> => {
    if (!active) return;
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const raw = await api.get(employeeId);
      if (!aliveRef.current || seq !== seqRef.current) return;
      setOutcome(employeeWorkScheduleOutcome(raw));
    } catch (err: unknown) {
      if (!aliveRef.current || seq !== seqRef.current) return;
      setOutcome({ kind: 'error', message: errorText(err) });
    } finally {
      if (aliveRef.current && seq === seqRef.current) setLoading(false);
    }
  }, [active, api, employeeId]);

  // active 门禁：面板不在前台不发请求；切回前台时重读一次。
  useEffect(() => {
    if (!active) {
      seqRef.current += 1;
      setLoading(false);
      return;
    }
    void load();
  }, [active, load]);

  // 「当前」每分钟刷新一次（只在面板前台时走钟）。
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, [active]);

  return (
    <section data-testid="work-schedule-line" className="space-y-0.5">
      {outcome === null ? (
        loading ? (
          <p className="flex items-center gap-2 text-ui-xs text-fg-muted">
            <Spinner size="xs" /> 在岗时段：加载中…
          </p>
        ) : null
      ) : outcome.kind === 'error' ? (
        <div className="space-y-1">
          <p data-testid="work-schedule-error" className="text-ui-xs text-fg-muted">
            在岗时段：{outcome.message}
          </p>
          <Button
            size="xs"
            variant="ghost"
            disabled={!active || loading}
            onClick={() => void load()}
          >
            重试
          </Button>
        </div>
      ) : outcome.kind === 'invalid' ? (
        <p data-testid="work-schedule-invalid" className="text-ui-xs text-fg-muted">
          在岗时段：配置无法解析
        </p>
      ) : (
        <>
          <p data-testid="work-schedule-status" className="text-ui-xs text-fg-secondary">
            {workScheduleStatus(outcome.schedule, now).line}
          </p>
          <p className="text-ui-xs text-fg-subtle">{WORK_SCHEDULE_COMPUTE_NOTE}</p>
        </>
      )}
    </section>
  );
}
