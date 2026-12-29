/**
 * 数字员工相关 acfConsole:* channel 注册段（从 ipc.ts 拆出，函数体上限）。
 *
 * 安全纪律与 ipc.ts 完全一致、且由调用方保证不被绕过：
 *  1. 注册面是 ipc.ts 用 createGuardedIpcMain 包好的同一 guarded ipcMain，
 *     sender URL 闸不变；本文件不自建 ipcMain、不接触 token。
 *  2. 入参归一/限长复用 ipc.ts 注入的 acfRecord/acfText，返回包络与错误
 *     脱敏复用注入的 acfCall——不在此另写一份，避免口径漂移。
 *  3. channel 名保持字面量（禁用通用 call 转发）。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import type { AcfResult } from './types';
import { startEmployeeSession } from './employee-session';
import {
  listMyEmployees,
  listEmployeeDirectory,
  setEmployeeFavorite,
  listMyAccessRequests,
  createAccessRequest,
  cancelAccessRequest,
  listEmployeeSessions,
  getEmployeeTaskBoard,
  listSessionArtifacts,
  listEmployeeMemories,
  getEmployeeSessionDetail,
  getEmployeeReadCursor,
  ackEmployeeReadCursor,
  sendEmployeeSessionMessage,
  cancelEmployeeSession,
  steerEmployeeSession,
  decideEmployeeApproval,
  decideEmployeeApprovalByPhrase,
  getEmployeeProactiveReports,
  getEmployeeProactiveMute,
  setEmployeeProactiveMute,
} from './employee-desk';

/** 记忆域封闭值域（与后端 EmployeeDeskMemoriesQueryDto.scope 同源）。 */
const MEMORY_SCOPE_VALUES = ['private', 'team', 'role', 'task'] as const;

/** ipc.ts 注入的归一/包络工具（与非员工 channel 同一份实现）。 */
export interface EmployeeIpcDeps {
  acfCall: <T>(
    fn: () => Promise<AcfResult<T>>,
  ) => Promise<{ ok: true; data: T } | { ok: false; error: string }>;
  acfRecord: (input: unknown) => Record<string, unknown>;
  acfText: (value: unknown, max?: number) => string;
}

export function registerEmployeeIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeIpcDeps,
): void {
  const { acfCall, acfRecord, acfText } = deps;

  // 员工会话入口（additive）：渲染层只传 employeeId/prompt/title；nodeId 由主进程
  // 从 personal-node 绑定注入，绝不信任渲染层传来的 nodeId（防绕过配额闸门）。
  acfIpc.handle('acfConsole:startEmployeeSession', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const employeeId = acfText(value.employeeId, 120);
    const prompt = acfText(value.prompt, 4_000);
    if (!employeeId || !prompt) {
      return { ok: false, error: 'invalid employee session payload' };
    }
    const title = acfText(value.title, 120) || undefined;
    return acfCall(() => startEmployeeSession({
      employeeId,
      prompt,
      ...(title ? { title } : {}),
    }));
  });

  // 数字员工模块数据面（ADR-054 切片 B）：字面量 channel + 同一 sender guard；
  // 入参在此先做形状/限长归一，employee-desk.ts 再做 UUID/枚举级校验，
  // 两层都 fail-closed。分页只接受有限数字，其余省略走后端默认。
  const acfPage = (value: Record<string, unknown>): { page?: number; pageSize?: number } => {
    const out: { page?: number; pageSize?: number } = {};
    if (typeof value.page === 'number' && Number.isFinite(value.page)) out.page = value.page;
    if (typeof value.pageSize === 'number' && Number.isFinite(value.pageSize)) {
      out.pageSize = value.pageSize;
    }
    return out;
  };

  acfIpc.handle('acfConsole:employeeList', async (_event, input: unknown) => {
    return acfCall(() => listMyEmployees(acfPage(acfRecord(input))));
  });

  acfIpc.handle('acfConsole:employeeDirectory', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const q = value.q === undefined ? undefined : acfText(value.q, 100);
    if (value.q !== undefined && typeof value.q === 'string' && value.q.trim() && !q) {
      return { ok: false, error: 'invalid directory query' };
    }
    return acfCall(() => listEmployeeDirectory({ ...acfPage(value), ...(q ? { q } : {}) }));
  });

  acfIpc.handle('acfConsole:employeeSetFavorite', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const employeeId = acfText(value.employeeId, 120);
    const favorite = value.favorite;
    if (!employeeId || typeof favorite !== 'boolean') {
      return { ok: false, error: 'invalid favorite payload' };
    }
    return acfCall(() => setEmployeeFavorite(employeeId, favorite));
  });

  acfIpc.handle('acfConsole:employeeListAccessRequests', async (_event, input: unknown) => {
    return acfCall(() => listMyAccessRequests(acfPage(acfRecord(input))));
  });

  acfIpc.handle('acfConsole:employeeCreateAccessRequest', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const employeeId = acfText(value.employeeId, 120);
    if (!employeeId) return { ok: false, error: 'invalid access request payload' };
    const reason = value.reason === undefined ? undefined : acfText(value.reason, 500);
    if (value.reason !== undefined && typeof value.reason === 'string' && value.reason.trim() && !reason) {
      return { ok: false, error: 'invalid access request reason' };
    }
    return acfCall(() => createAccessRequest(employeeId, reason || undefined));
  });

  acfIpc.handle('acfConsole:employeeCancelAccessRequest', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const requestId = acfText(value.requestId, 120);
    if (!requestId) return { ok: false, error: 'invalid access request payload' };
    const reason = value.reason === undefined ? undefined : acfText(value.reason, 200);
    if (value.reason !== undefined && typeof value.reason === 'string' && value.reason.trim() && !reason) {
      return { ok: false, error: 'invalid access request reason' };
    }
    return acfCall(() => cancelAccessRequest(requestId, reason || undefined));
  });

  acfIpc.handle('acfConsole:employeeListSessions', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const employeeId = acfText(value.employeeId, 120);
    if (!employeeId) return { ok: false, error: 'invalid employee id' };
    return acfCall(() => listEmployeeSessions(employeeId, acfPage(value)));
  });

  acfIpc.handle('acfConsole:employeeTaskBoard', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const employeeId = acfText(value.employeeId, 120);
    if (!employeeId) return { ok: false, error: 'invalid employee id' };
    return acfCall(() => getEmployeeTaskBoard(employeeId, acfPage(value)));
  });

  acfIpc.handle('acfConsole:employeeSessionArtifacts', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const sessionId = acfText(value.sessionId, 120);
    if (!sessionId) return { ok: false, error: 'invalid session id' };
    return acfCall(() => listSessionArtifacts(sessionId, acfPage(value)));
  });

  acfIpc.handle('acfConsole:employeeMemories', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const employeeId = acfText(value.employeeId, 120);
    if (!employeeId) return { ok: false, error: 'invalid employee id' };
    const rawScope = value.scope;
    let scope: string | undefined;
    if (rawScope !== undefined) {
      if (
        typeof rawScope !== 'string' ||
        !MEMORY_SCOPE_VALUES.includes(rawScope as (typeof MEMORY_SCOPE_VALUES)[number])
      ) {
        return { ok: false, error: 'invalid memory scope' };
      }
      scope = rawScope;
    }
    return acfCall(() =>
      listEmployeeMemories(employeeId, { ...acfPage(value), ...(scope ? { scope } : {}) }),
    );
  });

  acfIpc.handle('acfConsole:employeeSessionDetail', async (_event, input: unknown) => {
    const sessionId = acfText(acfRecord(input).sessionId, 120);
    if (!sessionId) return { ok: false, error: 'invalid session id' };
    return acfCall(() => getEmployeeSessionDetail(sessionId));
  });

  // R81-V1（D-8）：会话级 read-cursor 读/写（只透传，不缓存、不伪造）。
  acfIpc.handle('acfConsole:employeeReadCursorGet', async (_event, input: unknown) => {
    const sessionId = acfText(acfRecord(input).sessionId, 120);
    if (!sessionId) return { ok: false, error: 'invalid session id' };
    return acfCall(() => getEmployeeReadCursor(sessionId));
  });

  acfIpc.handle('acfConsole:employeeReadCursorAck', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const sessionId = acfText(value.sessionId, 120);
    const seq = value.seq;
    if (
      !sessionId ||
      typeof seq !== 'number' ||
      !Number.isFinite(seq) ||
      seq < 0 ||
      Math.trunc(seq) !== seq
    ) {
      return { ok: false, error: 'invalid read cursor payload' };
    }
    return acfCall(() => ackEmployeeReadCursor(sessionId, seq));
  });

  acfIpc.handle('acfConsole:employeeSendMessage', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const sessionId = acfText(value.sessionId, 120);
    const content = acfText(value.content, 4_000);
    if (!sessionId || !content) return { ok: false, error: 'invalid message payload' };
    const mode =
      value.mode === 'followup' || value.mode === 'steer' ? value.mode : undefined;
    if (value.mode !== undefined && !mode) return { ok: false, error: 'invalid message mode' };
    return acfCall(() => sendEmployeeSessionMessage(sessionId, content, mode));
  });

  acfIpc.handle('acfConsole:employeeCancelSession', async (_event, input: unknown) => {
    const sessionId = acfText(acfRecord(input).sessionId, 120);
    if (!sessionId) return { ok: false, error: 'invalid session id' };
    return acfCall(() => cancelEmployeeSession(sessionId));
  });

  acfIpc.handle('acfConsole:employeeSteerSession', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const sessionId = acfText(value.sessionId, 120);
    const content = acfText(value.content, 4_000);
    if (!sessionId || !content) return { ok: false, error: 'invalid steer payload' };
    return acfCall(() => steerEmployeeSession(sessionId, content));
  });

  acfIpc.handle('acfConsole:employeeDecideApproval', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const sessionId = acfText(value.sessionId, 120);
    const key = acfText(value.key, 200);
    const decision =
      value.decision === 'grant' || value.decision === 'deny' ? value.decision : null;
    if (!sessionId || !key || !decision) {
      return { ok: false, error: 'invalid approval payload' };
    }
    const scope = value.scope === 'once' || value.scope === 'session' ? value.scope : undefined;
    if (value.scope !== undefined && !scope) return { ok: false, error: 'invalid approval scope' };
    const reason = acfText(value.reason, 500) || undefined;
    return acfCall(() =>
      decideEmployeeApproval({ sessionId, key, decision, scope, reason }),
    );
  });

  acfIpc.handle('acfConsole:employeeApprovalPhrase', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const sessionId = acfText(value.sessionId, 120);
    const key = acfText(value.key, 200);
    const phrase = acfText(value.phrase, 64);
    if (!sessionId || !key || !phrase) {
      return { ok: false, error: 'invalid approval phrase payload' };
    }
    return acfCall(() => decideEmployeeApprovalByPhrase(sessionId, key, phrase));
  });

  // C3 员工主动汇报读面 + 静音（只作用在当前登录用户）：三个字面量 channel。
  // status 枚举在这里先归一，employee-desk.ts 再做 UUID / 枚举级校验，两层 fail-closed。
  acfIpc.handle('acfConsole:employeeProactiveReports', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const employeeId = acfText(value.employeeId, 120);
    if (!employeeId) return { ok: false, error: 'invalid employee id' };
    const rawStatus = value.status;
    const status =
      rawStatus === 'sent' ||
      rawStatus === 'suppressed_rate_limited' ||
      rawStatus === 'suppressed_muted'
        ? rawStatus
        : undefined;
    if (rawStatus !== undefined && !status) {
      return { ok: false, error: 'invalid proactive report status' };
    }
    return acfCall(() =>
      getEmployeeProactiveReports(employeeId, {
        ...acfPage(value),
        ...(status ? { status } : {}),
      }),
    );
  });

  acfIpc.handle('acfConsole:employeeProactiveMuteGet', async (_event, input: unknown) => {
    const employeeId = acfText(acfRecord(input).employeeId, 120);
    if (!employeeId) return { ok: false, error: 'invalid employee id' };
    return acfCall(() => getEmployeeProactiveMute(employeeId));
  });

  acfIpc.handle('acfConsole:employeeProactiveMuteSet', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const employeeId = acfText(value.employeeId, 120);
    const muted = value.muted;
    if (!employeeId || typeof muted !== 'boolean') {
      return { ok: false, error: 'invalid proactive mute payload' };
    }
    return acfCall(() => setEmployeeProactiveMute(employeeId, { muted }));
  });
}
