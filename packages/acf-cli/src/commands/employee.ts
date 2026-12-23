import { Command } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { intOption, pageOption } from '../args.js';
import { emitError, emitUsageError, statusColor } from '../ui.js';

/**
 * 数字员工 desk 面（employee-desk + agent 审批队列）。
 *
 * 端点（develop 后端，已逐条核对 controller/DTO）：
 * - GET  /employee-desk                              —— 我的可用员工（ADMIN/USER，
 *   EmployeeDeskListQueryDto：page/pageSize，无 q —— 故 -q 只许配 --directory）
 * - GET  /employee-desk/directory?q=                 —— 已发布员工目录 + 我的
 *   grantState（granted|pending|none；EmployeeDirectoryQueryDto：q ≤100）
 * - POST /employee-desk/:employeeId/sessions         —— 开会话，body
 *   EmployeeDeskStartSessionRequestDto { prompt ≤4000, title? ≤120, nodeId? }
 * - GET  /employee-desk/:employeeId/sessions         —— 我的该员工会话历史
 * - GET  /employee-desk/:employeeId/task-board       —— 工作事实看板（只读面；
 *   写面 PUT upsert 不在本命令组范围）
 * - GET  /agent/approvals/pending?limit=             —— 待审批单跨会话聚合
 *   （方法级放行 ADMIN/USER，服务端按 viewer 归属过滤；信封含
 *   total/sessionTotal/returned/truncated/degraded，total 可为 null=未知）
 * - POST /agent/sessions/:id/approvals/:key/grant    —— body 可选
 *   AgentApprovalGrantDto { scope?: once|session }（缺省 session）
 * - POST /agent/sessions/:id/approvals/:key/deny     —— **无 reason 字段**：
 *   DTO 只有 scope 且 deny 语义忽略它，全局 whitelist+forbidNonWhitelisted
 *   下发 { reason } 会 400。故 --reason 只做显式用法错误（见 deny 实现），
 *   绝不静默吞掉、也不假装已记录。
 *
 * 权限注记：grant/deny 在 develop 仍继承 agent 控制器类级 ADMIN-only
 * （归属放行在未合并分支）；普通 USER 凭据调 approve/deny 会 403，
 * 文案在命令描述里明示。approvals 队列本身 USER 可用。
 */

interface DeskEmployee {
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

interface DeskList {
  data?: DeskEmployee[];
  total?: number;
  page?: number;
  pageSize?: number;
}

interface SessionStarted {
  sessionId: string;
  threadId?: string;
  status?: string;
  kind?: string;
  employee?: { id?: string; name?: string; version?: number };
}

interface DeskSession {
  sessionId: string;
  threadId?: string;
  title?: string | null;
  status: string;
  createdAt?: string;
  lastActiveAt?: string | null;
}

interface TaskBoardItem {
  id: string;
  entityType: string;
  entityId: string;
  state?: Record<string, unknown>;
  version?: number;
  updatedAt?: string;
}

interface PendingApproval {
  approvalKey: string;
  sessionId: string;
  sessionTitle?: string | null;
  toolName: string;
  reason?: string | null;
  createdAt?: string;
  preview?: string | null;
}

interface PendingApprovals {
  items?: PendingApproval[];
  total?: number | null;
  sessionTotal?: number | null;
  returned?: number;
  truncated?: boolean;
  degraded?: boolean;
}

interface ApprovalDecision {
  ok?: boolean;
  approval?: { status?: string; decidedBy?: string | null } | null;
  resumed?: boolean;
  resumeReason?: string;
}

const GRANT_SCOPES = ['once', 'session'] as const;

function fmtTime(iso?: string | null): string {
  return iso ? new Date(iso).toLocaleString() : '-';
}

export function employeeCommand(): Command {
  const cmd = new Command('employee').description(
    'Digital employees: my desk, directory, chat sessions, task board and tool approvals',
  );

  // acf employee list [--directory] [-q <text>]
  cmd.command('list')
    .description(
      'List my available employees (default), or with --directory the published directory incl. my grant state (granted | pending | none)',
    )
    .option('--directory', 'List the published employee directory instead of my desk')
    .option('-q, --query <text>', 'Filter directory by name/title substring (directory only, max 100 chars)')
    .option('-p, --page <n>', 'Page number', pageOption('--page'), 1)
    .option('-n, --page-size <n>', 'Page size (max 100)', pageOption('--page-size'), 20)
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        directory?: boolean;
        query?: string;
        page: number;
        pageSize: number;
        json?: boolean;
      }) => {
        // /employee-desk 的查询 DTO 没有 q，白名单校验下透传会 400——本地先拦，
        // 给出可操作的改法而不是一次注定失败的往返。
        if (opts.query && !opts.directory) {
          emitUsageError(
            '-q/--query only filters the directory — re-run with --directory, or drop -q to list your desk',
          );
        }
        if (opts.query && opts.query.length > 100) {
          emitUsageError(`--query is limited to 100 characters (got ${opts.query.length})`);
        }
        const spinner = ora(
          opts.directory ? 'Fetching employee directory…' : 'Fetching my employees…',
        ).start();
        try {
          const data = await get<DeskList>(
            opts.directory ? '/employee-desk/directory' : '/employee-desk',
            {
              page: opts.page,
              pageSize: opts.pageSize,
              ...(opts.directory && opts.query ? { q: opts.query } : {}),
            },
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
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
          console.log(table.toString());
          console.log(chalk.gray(`Total: ${data.total ?? items.length}  page ${opts.page}`));
          if (!opts.directory && items.length > 0) {
            console.log(chalk.gray('  Chat with one: acf employee chat <employeeId> "<message>"'));
          }
        } catch (e: unknown) {
          emitError('Failed to list employees', e, { spinner });
        }
      },
    );

  // acf employee chat <employeeId> <message...>
  cmd.command('chat <employeeId> <message...>')
    .description(
      'Start a chat session with an employee (first message, max 4000 chars). Prints the sessionId; the reply runs asynchronously server-side',
    )
    .option('--title <text>', 'Session title (max 120 chars)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (employeeId: string, message: string[], opts: { title?: string; json?: boolean }) => {
        const prompt = message.join(' ').trim();
        if (!prompt) {
          emitUsageError('Message must not be empty — usage: acf employee chat <employeeId> "<message>"');
        }
        if (prompt.length > 4000) {
          emitUsageError(`Message is limited to 4000 characters (got ${prompt.length})`);
        }
        if (opts.title && opts.title.length > 120) {
          emitUsageError(`--title is limited to 120 characters (got ${opts.title.length})`);
        }
        const spinner = ora('Starting employee session…').start();
        try {
          const data = await post<SessionStarted>(
            `/employee-desk/${encodeURIComponent(employeeId)}/sessions`,
            { prompt, ...(opts.title ? { title: opts.title } : {}) },
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          const who = data.employee?.name ?? employeeId;
          console.log(chalk.green(`✔ Session started with ${who}`));
          console.log(chalk.gray(`  sessionId: ${data.sessionId}`));
          if (data.threadId) console.log(chalk.gray(`  threadId:  ${data.threadId}`));
          console.log(
            chalk.gray(`  status:    `) +
              statusColor('agent_session', data.status ?? '-')(data.status ?? '-'),
          );
          console.log(chalk.gray(`  Next: acf employee sessions ${employeeId}   # track this conversation`));
          console.log(chalk.gray('        acf employee approvals               # if it pauses for tool approval'));
        } catch (e: unknown) {
          emitError('Failed to start employee session', e, { spinner });
        }
      },
    );

  // acf employee sessions <employeeId>
  cmd.command('sessions <employeeId>')
    .description('List my chat sessions with an employee (newest first)')
    .option('-p, --page <n>', 'Page number', pageOption('--page'), 1)
    .option('-n, --page-size <n>', 'Page size (max 100)', pageOption('--page-size'), 20)
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(async (employeeId: string, opts: { page: number; pageSize: number; json?: boolean }) => {
      const spinner = ora('Fetching employee sessions…').start();
      try {
        const data = await get<{ data?: DeskSession[]; total?: number }>(
          `/employee-desk/${encodeURIComponent(employeeId)}/sessions`,
          { page: opts.page, pageSize: opts.pageSize },
        );
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(data));
          return;
        }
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
        console.log(table.toString());
        console.log(chalk.gray(`Total: ${data.total ?? items.length}  page ${opts.page}`));
      } catch (e: unknown) {
        emitError('Failed to list employee sessions', e, { spinner });
      }
    });

  // acf employee board <employeeId>
  cmd.command('board <employeeId>')
    .description('Show the employee task board (work facts, read-only)')
    .option('-p, --page <n>', 'Page number', pageOption('--page'), 1)
    .option('-n, --page-size <n>', 'Page size (max 100)', pageOption('--page-size'), 20)
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(async (employeeId: string, opts: { page: number; pageSize: number; json?: boolean }) => {
      const spinner = ora('Fetching task board…').start();
      try {
        const data = await get<{ data?: TaskBoardItem[]; total?: number }>(
          `/employee-desk/${encodeURIComponent(employeeId)}/task-board`,
          { page: opts.page, pageSize: opts.pageSize },
        );
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(data));
          return;
        }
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
        console.log(table.toString());
        console.log(chalk.gray(`Total: ${data.total ?? items.length}  page ${opts.page}`));
        if (items.length > 0) {
          console.log(chalk.gray('  Full state per row: re-run with --json'));
        }
      } catch (e: unknown) {
        emitError('Failed to fetch task board', e, { spinner });
      }
    });

  // acf employee approvals
  cmd.command('approvals')
    .description(
      'List pending tool approvals awaiting a decision (scoped to you server-side; ADMIN sees all). Decide with employee approve/deny (ADMIN-only on the server today)',
    )
    .option('--limit <n>', 'Max rows to return (server clamps to 1..200, default 100)', intOption('--limit', 1))
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(async (opts: { limit?: number; json?: boolean }) => {
      const spinner = ora('Fetching pending approvals…').start();
      try {
        const data = await get<PendingApprovals>('/agent/approvals/pending', {
          ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
        });
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(data));
          return;
        }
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
        console.log(table.toString());
        // total=null 是「读不到」不是 0（后端契约），degraded/truncated 必须可见，
        // 不能把截断/降级的队列渲染成「就这些」。
        const total = data.total === null || data.total === undefined ? 'unknown' : String(data.total);
        console.log(
          chalk.gray(
            `Total pending: ${total}  returned: ${data.returned ?? items.length}` +
              (data.sessionTotal != null ? `  sessions: ${data.sessionTotal}` : ''),
          ),
        );
        if (data.truncated) {
          console.log(chalk.yellow('  ⚠ Truncated — more approvals are pending than shown; raise --limit (max 200).'));
        }
        if (data.degraded) {
          console.log(chalk.yellow('  ⚠ Degraded — part of the queue could not be read; counts may be incomplete.'));
        }
        if (items.length > 0) {
          console.log(
            chalk.gray('  Decide: acf employee approve <sessionId> <approvalKey> [--scope once|session]'),
          );
          console.log(chalk.gray('          acf employee deny <sessionId> <approvalKey>'));
        }
      } catch (e: unknown) {
        emitError('Failed to list pending approvals', e, { spinner });
      }
    });

  // acf employee approve <sessionId> <key>
  cmd.command('approve <sessionId> <approvalKey>')
    .description(
      'Approve a pending tool call and resume the session (ADMIN-only on the server today; four-eyes rules may block self-approval). --scope once = this call only, session = same-args calls in this session (server default)',
    )
    .option('--scope <scope>', 'once | session (default: session)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (sessionId: string, approvalKey: string, opts: { scope?: string; json?: boolean }) => {
        if (opts.scope && !(GRANT_SCOPES as readonly string[]).includes(opts.scope)) {
          emitUsageError(
            `Unknown --scope "${opts.scope}" — expected one of: ${GRANT_SCOPES.join(' | ')}`,
          );
        }
        const spinner = ora('Approving tool call…').start();
        try {
          // 未给 --scope 时不发 body，沿用服务端默认（session），与 approval.ts
          // 的「可选字段缺省不发」口径一致。
          const data = await post<ApprovalDecision>(
            `/agent/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalKey)}/grant`,
            opts.scope ? { scope: opts.scope } : undefined,
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          console.log(chalk.green('✔ Approval granted'));
          console.log(
            chalk.gray(
              `  status: ${data.approval?.status ?? '-'}  resumed: ${data.resumed ? 'yes' : 'no'}`,
            ),
          );
          if (!data.resumed && data.resumeReason) {
            console.log(chalk.yellow(`  Not resumed: ${data.resumeReason}`));
          }
        } catch (e: unknown) {
          emitError('Failed to approve tool call', e, { spinner });
        }
      },
    );

  // acf employee deny <sessionId> <key>
  cmd.command('deny <sessionId> <approvalKey>')
    .description(
      'Deny a pending tool call (ADMIN-only on the server today). The server records the deciding admin; it does not accept a rationale — --reason is rejected locally rather than silently dropped',
    )
    .option('--reason <text>', 'Not supported by the server (rejected with guidance; see description)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (sessionId: string, approvalKey: string, opts: { reason?: string; json?: boolean }) => {
        if (opts.reason) {
          // 后端 deny DTO 无 reason 字段（只有 scope 且被忽略），透传必 400；
          // 静默丢弃则会让操作者以为理由已留痕。显式拒绝并指路。
          emitUsageError(
            '--reason cannot be recorded: the server deny endpoint accepts no rationale ' +
              '(only the deciding admin is recorded). Re-run without --reason to deny.',
          );
        }
        const spinner = ora('Denying tool call…').start();
        try {
          const data = await post<ApprovalDecision>(
            `/agent/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalKey)}/deny`,
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }
          console.log(chalk.green('✔ Approval denied'));
          console.log(
            chalk.gray(
              `  status: ${data.approval?.status ?? '-'}  resumed: ${data.resumed ? 'yes' : 'no'}`,
            ),
          );
          if (!data.resumed && data.resumeReason) {
            console.log(chalk.yellow(`  Not resumed: ${data.resumeReason}`));
          }
        } catch (e: unknown) {
          emitError('Failed to deny tool call', e, { spinner });
        }
      },
    );

  return cmd;
}
