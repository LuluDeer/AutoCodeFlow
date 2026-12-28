/**
 * employee desk 命令组的**呈现层纯函数**：输入服务端信封，输出逐行待打印的
 * 字符串数组 —— 不发请求、不改全局状态。
 *
 * 单列的理由：`employeeCommand` 管命令树与参数校验（谁在什么条件下打哪个端点），
 * 列宽/占位符/「被截断要看得见」这类规则属于展示口径，两者变更频率不同。
 * 合在一处会让注册函数越过函数体 300 行的闸（scripts/check-size-caps.mjs），
 * 改一列宽度也要动路由注册。
 */
import Table from 'cli-table3';
import chalk from 'chalk';
import { statusColor } from '../ui.js';

/** 服务端信封形状（employee-desk + agent 审批队列），只声明本组用到的字段。 */
export interface DeskEmployee {
  employeeId: string;
  name: string;
  title?: string | null;
  currentVersion?: { version?: number } | null;
  capabilities?: Array<{ key: string; label?: string }>;
  threadCount?: number;
  lastActiveAt?: string | null;
  favorite?: boolean;
  // directory 专有
  grantState?: string;
}

export interface DeskList {
  data?: DeskEmployee[];
  total?: number;
  page?: number;
  pageSize?: number;
}

export interface DeskSession {
  sessionId: string;
  threadId?: string;
  title?: string | null;
  status: string;
  createdAt?: string;
  lastActiveAt?: string | null;
}

export interface TaskBoardItem {
  id: string;
  entityType: string;
  entityId: string;
  state?: Record<string, unknown>;
  version?: number;
  updatedAt?: string;
}

export interface PendingApproval {
  approvalKey: string;
  sessionId: string;
  sessionTitle?: string | null;
  toolName: string;
  reason?: string | null;
  createdAt?: string;
  preview?: string | null;
}

export interface PendingApprovals {
  items?: PendingApproval[];
  total?: number | null;
  sessionTotal?: number | null;
  returned?: number;
  truncated?: boolean;
  degraded?: boolean;
}

function fmtTime(iso?: string | null): string {
  return iso ? new Date(iso).toLocaleString() : '-';
}

/** 唯一的输出点：把渲染结果逐行打印（测试里替换 console.log 即可断言）。 */
export function printLines(lines: string[]): void {
  for (const line of lines) console.log(line);
}

/** /employee-desk 或 /employee-desk/directory 的表格 + 合计行。 */
export function renderDeskList(
  data: DeskList,
  opts: { directory: boolean; page: number },
): string[] {
  const items = data.data ?? [];
  const table = new Table({
    head: opts.directory
      ? ['Name', 'Title', 'Grant', 'Version', 'Employee ID']
      : ['Name', 'Title', 'Version', 'Threads', 'Last active', 'Employee ID'],
    colWidths: opts.directory ? [24, 24, 12, 10, 38] : [24, 24, 10, 10, 22, 38],
    style: { head: ['cyan'] },
  });
  for (const e of items) {
    const name = e.favorite ? `${e.name} ★` : e.name;
    const version = e.currentVersion?.version ?? '-';
    if (opts.directory) {
      table.push([name, e.title ?? '-', e.grantState ?? '-', String(version), e.employeeId]);
    } else {
      table.push([
        name,
        e.title ?? '-',
        String(version),
        String(e.threadCount ?? 0),
        fmtTime(e.lastActiveAt),
        e.employeeId,
      ]);
    }
  }
  const lines = [table.toString(), chalk.gray(`Total: ${data.total ?? items.length}  page ${opts.page}`)];
  if (!opts.directory && items.length > 0) {
    lines.push(chalk.gray('  Chat with one: acf employee chat <employeeId> "<message>"'));
  }
  return lines;
}

/** /employee-desk/:id/sessions 的表格 + 合计行。 */
export function renderSessionList(
  data: { data?: DeskSession[]; total?: number },
  page: number,
): string[] {
  const items = data.data ?? [];
  const table = new Table({
    head: ['Created', 'Status', 'Title', 'Session ID'],
    colWidths: [22, 16, 36, 38],
    style: { head: ['cyan'] },
  });
  for (const s of items) {
    table.push([
      fmtTime(s.createdAt),
      statusColor('agent_session', s.status)(s.status),
      s.title ?? '-',
      s.sessionId,
    ]);
  }
  return [table.toString(), chalk.gray(`Total: ${data.total ?? items.length}  page ${page}`)];
}

/** /employee-desk/:id/task-board 的只读看板表格（state 只给预览）。 */
export function renderTaskBoard(
  data: { data?: TaskBoardItem[]; total?: number },
  page: number,
): string[] {
  const items = data.data ?? [];
  const table = new Table({
    head: ['Entity type', 'Entity ID', 'Version', 'Updated', 'State (preview)'],
    colWidths: [18, 22, 10, 22, 48],
    style: { head: ['cyan'] },
  });
  for (const it of items) {
    const state = it.state ? JSON.stringify(it.state) : '-';
    table.push([
      it.entityType,
      it.entityId,
      String(it.version ?? '-'),
      fmtTime(it.updatedAt),
      state.length > 120 ? `${state.slice(0, 117)}…` : state,
    ]);
  }
  const lines = [table.toString(), chalk.gray(`Total: ${data.total ?? items.length}  page ${page}`)];
  if (items.length > 0) {
    lines.push(chalk.gray('  Full state per row: re-run with --json'));
  }
  return lines;
}

/**
 * /agent/approvals/pending 的队列表格 + 合计/告警行。
 *
 * total=null 是「读不到」不是 0（后端契约）；truncated/degraded 必须可见，
 * 不能把截断/降级的队列渲染成「就这些」。
 */
export function renderApprovalQueue(data: PendingApprovals): string[] {
  const items = data.items ?? [];
  const table = new Table({
    head: ['Requested', 'Tool', 'Session', 'Reason / preview', 'Approval key'],
    colWidths: [22, 22, 30, 40, 44],
    style: { head: ['cyan'] },
  });
  for (const a of items) {
    table.push([
      fmtTime(a.createdAt),
      a.toolName,
      a.sessionTitle ?? a.sessionId,
      a.preview ?? a.reason ?? '-',
      a.approvalKey,
    ]);
  }
  const total = data.total === null || data.total === undefined ? 'unknown' : String(data.total);
  const lines = [
    table.toString(),
    chalk.gray(
      `Total pending: ${total}  returned: ${data.returned ?? items.length}` +
        (data.sessionTotal != null ? `  sessions: ${data.sessionTotal}` : ''),
    ),
  ];
  if (data.truncated) {
    lines.push(chalk.yellow('  ⚠ Truncated — more approvals are pending than shown; raise --limit (max 200).'));
  }
  if (data.degraded) {
    lines.push(chalk.yellow('  ⚠ Degraded — part of the queue could not be read; counts may be incomplete.'));
  }
  if (items.length > 0) {
    lines.push(
      chalk.gray('  Decide: acf employee approve <sessionId> <approvalKey> [--scope once|session]'),
      chalk.gray('          acf employee deny <sessionId> <approvalKey>'),
    );
  }
  return lines;
}
