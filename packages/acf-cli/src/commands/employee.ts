/* ALLOW: Wave 42 CLI-2 acf employee 子命令：列表/详情/派活/审批集中 employeeCommand，函数 480 行；拆分属独立重构任务。 */
import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { intOption, pageOption } from '../args.js';
import { emitError, emitUsageError, statusColor, UsageError } from '../ui.js';
import {
  streamAgentSession,
  isTerminalAgentStatus,
  type AgentStreamJsonFrame,
} from '../sse.js';
import { readStdin } from './tasks.js';
import {
  composeMessageWithAttachments,
  MAX_MESSAGE_CHARS,
  type LoadedAttachment,
} from './chat.js';
import { enterPlan, PLAN_GOAL_MAX_LENGTH } from './plan.js';
import {
  printLines,
  renderApprovalQueue,
  renderDeskList,
  renderSessionList,
  renderTaskBoard,
  type DeskList,
  type DeskSession,
  type PendingApprovals,
  type TaskBoardItem,
} from '../view/employee-desk-view.js';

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

interface SessionStarted {
  sessionId: string;
  threadId?: string;
  status?: string;
  kind?: string;
  employee?: { id?: string; name?: string; version?: number };
}

interface ApprovalDecision {
  ok?: boolean;
  approval?: { status?: string; decidedBy?: string | null } | null;
  resumed?: boolean;
  resumeReason?: string;
}

const GRANT_SCOPES = ['once', 'session'] as const;

interface AgentMessageResult {
  sessionId?: string;
  status?: string;
  stepSeq?: number;
  action?: 'enqueued' | 'steered' | 'rejected_terminal' | string;
  reason?: string;
  deduplicated?: boolean;
}

interface AskTurnController {
  /** Resolves once the SSE `synced` boundary arrived (or the stream ended). */
  waitSynced(): Promise<void>;
  /** Resolves with the terminal status, closing the stream and printing the end line. */
  waitDone(): Promise<string>;
}

/**
 * Open GET /agent/sessions/:id/stream for `acf employee ask --stream` and
 * render assistant deltas / tool-call status lines (suppressed in --json mode;
 * there onFrame already emits NDJSON for every normalized frame).
 *
 * One-shot semantics: when the session pauses for tool approval, print the
 * exact `acf employee approve|deny` command and stop waiting (the CLI never
 * blocks on an interactive prompt here — use `acf chat` for inline approval
 * negotiation).
 */
function startAskStream(sessionId: string, useJson: boolean): AskTurnController {
  const controller = new AbortController();
  let synced = false;
  let syncedSettled = false;
  let syncResolve: () => void = () => {};
  const syncedPromise = new Promise<void>((resolve) => {
    syncResolve = () => {
      if (syncedSettled) return;
      syncedSettled = true;
      resolve();
    };
  });
  let doneResolved = false;
  let doneResolve: (status: string) => void = () => {};
  const donePromise = new Promise<string>((resolve) => {
    doneResolve = resolve;
  });

  let printedText = false;
  let assistantOpen = false;
  let thinkingOpen = false;

  const closeLines = (): void => {
    if (assistantOpen || thinkingOpen) {
      process.stdout.write('\n');
      assistantOpen = false;
      thinkingOpen = false;
    }
  };

  const finish = (status: string): void => {
    if (doneResolved) return;
    doneResolved = true;
    syncResolve();
    doneResolve(status);
  };

  const printText = (text: string): void => {
    if (!text) return;
    if (thinkingOpen) closeLines();
    if (!assistantOpen) {
      process.stdout.write('\n' + chalk.green('assistant › '));
      assistantOpen = true;
    }
    process.stdout.write(text);
    printedText = true;
  };

  const streamPromise = streamAgentSession(
    { post },
    sessionId,
    {
      fromSeq: 0,
      signal: controller.signal,
      onFrame: (frame: AgentStreamJsonFrame) => {
        if (useJson) process.stdout.write(JSON.stringify(frame) + '\n');
      },
      onDelta: (delta) => {
        const type = typeof delta.type === 'string' ? delta.type : '';
        const text = typeof delta.text === 'string' ? delta.text : '';
        if (type === 'status_changed') {
          const status = typeof delta.status === 'string' ? delta.status : undefined;
          if (isTerminalAgentStatus(status) && status) finish(status);
        }
        if (useJson || !synced) return;
        if (type === 'token_delta') {
          printText(text);
        } else if (type === 'reasoning_delta') {
          if (!text) return;
          if (assistantOpen) closeLines();
          if (!thinkingOpen) {
            process.stdout.write('\n' + chalk.gray('thinking › '));
            thinkingOpen = true;
          }
          process.stdout.write(chalk.gray(text));
        } else if (type === 'tool_call_delta') {
          closeLines();
          const name = typeof delta.name === 'string' ? delta.name : 'tool';
          process.stdout.write(chalk.gray(`  ⚙ ${name} → requested\n`));
        }
      },
      onStep: (ev) => {
        if (!synced) return;
        const payload = ev.payload ?? {};
        if (ev.kind === 'tool_call_recorded') {
          if (useJson) return;
          closeLines();
          const status = typeof payload.status === 'string' ? payload.status : '';
          process.stdout.write(
            chalk.gray(
              `  ⚙ ${typeof payload.toolName === 'string' ? payload.toolName : 'tool'}${status ? ` [${status}]` : ''}\n`,
            ),
          );
        } else if (ev.kind === 'tool_call_status_changed') {
          if (useJson) return;
          closeLines();
          const status = typeof payload.status === 'string' ? payload.status : '';
          process.stdout.write(
            chalk.gray(
              `  ⚙ ${typeof payload.toolName === 'string' ? payload.toolName : 'tool'}${status ? ` → ${status}` : ''}\n`,
            ),
          );
        } else if (ev.kind === 'approval_decided') {
          if (useJson) return;
          closeLines();
          const key = typeof payload.approvalKey === 'string' ? payload.approvalKey : '';
          const status = typeof payload.status === 'string' ? payload.status : 'decided';
          process.stdout.write(chalk.cyan(`  ✔ approval ${key} ${status}\n`));
        } else if (ev.kind === 'session_finished') {
          const status = typeof payload.status === 'string' ? payload.status : 'finished';
          finish(status);
        }
      },
      onSynced: (s) => {
        synced = true;
        if (!useJson && s.snapshot?.content && !printedText) {
          printText(s.snapshot.content);
        }
        syncResolve();
        if (isTerminalAgentStatus(s.status) && s.status) {
          finish(s.status);
        } else if (s.status === 'waiting_input') {
          if (!useJson) {
            closeLines();
            process.stdout.write(
              chalk.yellow(
                '  ⚠ session is waiting_input (approval pending) — inspect: acf employee approvals\n',
              ),
            );
          }
          finish('waiting_input');
        }
      },
      onApproval: (notice) => {
        if (!synced) return;
        if (!useJson) {
          closeLines();
          process.stdout.write(
            chalk.yellow(
              `\n  ⚠ Tool approval required: ${notice.toolName ?? 'tool'} (${notice.approvalKey})\n`,
            ),
          );
          process.stdout.write(
            chalk.gray(
              `    Approve: acf employee approve ${sessionId} ${notice.approvalKey} --scope once|session\n`,
            ),
          );
          process.stdout.write(
            chalk.gray(
              `    Deny:    acf employee deny ${sessionId} ${notice.approvalKey}\n`,
            ),
          );
        }
        finish('waiting_input');
      },
      onDone: (res) => {
        if (res.reason === 'terminal') {
          finish(res.status ?? 'succeeded');
        } else if (res.reason === 'ended') {
          finish(res.status ?? 'disconnected');
        } else if (res.reason === 'error') {
          finish('error');
        } else if (res.reason === 'resync_required') {
          finish('resync_required');
        } else {
          finish(res.status ?? 'aborted');
        }
      },
      onError: (err) => {
        if (!useJson) {
          closeLines();
          process.stdout.write(chalk.red(`  ✗ stream: ${err.message}\n`));
        }
      },
    },
  );

  return {
    waitSynced: async () => {
      await syncedPromise;
    },
    waitDone: async () => {
      const status = await donePromise;
      controller.abort();
      try {
        await streamPromise;
      } catch {
        // streamAgentSession resolves via onDone; keep best-effort
      }
      closeLines();
      if (!useJson) {
        if (status === 'succeeded') {
          process.stdout.write(chalk.gray('  — succeeded —\n'));
        } else if (status === 'waiting_input') {
          process.stdout.write(chalk.yellow('  — waiting_input —\n'));
        } else if (
          status === 'disconnected' ||
          status === 'error' ||
          status === 'resync_required'
        ) {
          process.stdout.write(
            chalk.yellow(
              `  — stream ${status} before the session finished —\n`,
            ),
          );
        } else {
          process.stdout.write(chalk.yellow(`  — session ${status} —\n`));
        }
      }
      return status;
    },
  };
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
          printLines(
            renderDeskList(data, { directory: Boolean(opts.directory), page: opts.page }),
          );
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

  // acf employee ask <employeeId> [message...]
  cmd.command('ask <employeeId> [message...]')
    .description(
      `Ask an employee and optionally stream the reply live over SSE (--stream). Reads piped stdin when no message is given (git diff | acf employee ask <employeeId> --stream), supports repeatable --file <path> (≤32KB/file; combined prompt + attachments ≤${MAX_MESSAGE_CHARS} chars), --session <id> to append to an existing session, --plan to enter plan mode, and --json for NDJSON frames`,
    )
    .option('--stream', 'Stream the reply live (SSE deltas + tool-call status) until the session finishes')
    .option('--session <id>', 'Append the message to an existing agent session instead of starting a new one')
    .option(
      '--file <path>',
      `Attach a file to the message (repeatable, ≤32KB per file; combined prompt + all attachments must stay ≤${MAX_MESSAGE_CHARS} chars; .env*/private keys/binary rejected)`,
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option('--plan', 'Enter plan mode on the session before streaming')
    .option('--json', 'Emit NDJSON stream frames (with --stream) or raw JSON (without --stream)')
    .action(
      async (
        employeeId: string,
        message: string[],
        opts: {
          stream?: boolean;
          session?: string;
          file?: string[];
          plan?: boolean;
          json?: boolean;
        },
      ) => {
        const useStream = Boolean(opts.stream);
        const useJson = Boolean(opts.json);
        const positional = Array.isArray(message) ? message.join(' ').trim() : '';

        // Piped stdin support: `git diff | acf employee ask <employeeId> --stream`.
        // Only read stdin when no positional message was given (keeps
        // `acf employee ask <id> "text"` safe in CI where stdin is not a TTY).
        // Never scan piped stdin for inline `@file` mentions — diffs and source
        // code routinely contain `@@ ... @@`, `@Controller`, `@nestjs/common`, etc.
        let prompt = positional;
        let fromStdin = false;
        if (!prompt && process.stdin.isTTY !== true) {
          try {
            const piped = (await readStdin()).trim();
            if (piped) {
              prompt = piped;
              fromStdin = true;
            }
          } catch (e: unknown) {
            if (e instanceof UsageError) emitUsageError(e.message);
            throw e;
          }
        }
        const files = Array.isArray(opts.file) ? opts.file : [];
        if (!prompt && files.length === 0) {
          emitUsageError(
            'Message is required — pass text, pipe it via stdin (e.g. git diff | acf employee ask <employeeId> --stream), or attach --file <path>',
          );
        }

        let content: string;
        let attachments: LoadedAttachment[];
        try {
          const composed = await composeMessageWithAttachments(prompt, {
            files,
            cwd: process.cwd(),
            parseInline: !fromStdin,
          });
          content = composed.content;
          attachments = composed.attachments;
        } catch (e: unknown) {
          if (e instanceof UsageError) emitUsageError(e.message);
          throw e;
        }
        if (!content.trim()) {
          emitUsageError(
            'Message must not be empty — pass text, pipe stdin, or attach --file <path>',
          );
        }
        if (content.length > MAX_MESSAGE_CHARS) {
          const attachNote =
            attachments.length > 0
              ? ` (including ${attachments.length} inlined attachment(s))`
              : '';
          emitUsageError(
            `Combined prompt is limited to ${MAX_MESSAGE_CHARS} characters (got ${content.length}${attachNote}) — each --file/@file is capped at 32KB raw, and the combined message + all inlined attachments must fit within ${MAX_MESSAGE_CHARS} characters; trim the message or attach smaller/fewer files`,
          );
        }
        const goal = (positional || prompt).slice(0, PLAN_GOAL_MAX_LENGTH);
        if (attachments.length > 0 && !useJson) {
          console.log(
            chalk.gray(
              `  📎 attached: ${attachments
                .map((a) => `${a.relPath} (${a.size}B)`)
                .join(', ')}`,
            ),
          );
        }

        // ── existing session path ─────────────────────────────────────────
        if (opts.session) {
          const sid = opts.session.trim();
          if (opts.plan) {
            try {
              await enterPlan(sid, goal);
              if (!useJson) console.log(chalk.green('✔ Entered plan mode'));
            } catch (e: unknown) {
              emitError('Failed to enter plan mode', e, { json: useJson });
            }
          }
          if (useJson) {
            process.stdout.write(
              JSON.stringify({ type: 'session', sessionId: sid, mode: 'resume' }) + '\n',
            );
          }
          const turn = useStream ? startAskStream(sid, useJson) : null;
          if (turn) await turn.waitSynced();

          let res: AgentMessageResult;
          try {
            res = await post<AgentMessageResult>(
              `/agent/sessions/${encodeURIComponent(sid)}/messages`,
              { content },
            );
          } catch (e: unknown) {
            emitError('Failed to send message', e, { json: useJson });
          }
          if (res.action === 'rejected_terminal') {
            emitError(
              'Cannot append message to terminal session',
              new Error(
                res.reason ?? `Session is ${res.status ?? 'terminal'} and cannot accept messages — start a new session instead`,
              ),
              { json: useJson },
            );
          }
          if (useJson && useStream) {
            process.stdout.write(
              JSON.stringify({
                type: 'message',
                sessionId: sid,
                action: res.action,
                status: res.status,
                stepSeq: res.stepSeq,
              }) + '\n',
            );
          }
          if (!turn) {
            if (useJson) {
              console.log(JSON.stringify(res));
              return;
            }
            console.log(
              chalk.green(
                `✔ Message sent to session ${sid} (${res.action ?? 'ok'}${res.status ? `, status: ${res.status}` : ''})`,
              ),
            );
            console.log(
              chalk.gray(
                `  Next: acf employee ask ${employeeId} --session ${sid} --stream "<message>"`,
              ),
            );
            return;
          }
          const status = await turn.waitDone();
          if (status === 'failed' || status === 'error') process.exitCode = 1;
          return;
        }

        // ── new session path ─────────────────────────────────────────────
        let started: SessionStarted;
        try {
          started = await post<SessionStarted>(
            `/employee-desk/${encodeURIComponent(employeeId)}/sessions`,
            { prompt: content },
          );
        } catch (e: unknown) {
          emitError('Failed to start employee session', e, { json: useJson });
        }
        if (opts.plan) {
          try {
            await enterPlan(started.sessionId, goal);
            if (!useJson) console.log(chalk.green('✔ Entered plan mode'));
          } catch (e: unknown) {
            emitError('Failed to enter plan mode', e, { json: useJson });
          }
        }
        if (!useStream) {
          if (useJson) {
            console.log(JSON.stringify(started));
            return;
          }
          const who = started.employee?.name ?? employeeId;
          console.log(chalk.green(`✔ Session started with ${who}`));
          console.log(chalk.gray(`  sessionId: ${started.sessionId}`));
          if (started.status) {
            console.log(
              chalk.gray('  status:    ') +
                statusColor('agent_session', started.status)(started.status),
            );
          }
          console.log(
            chalk.gray(
              `  Next: acf employee ask ${employeeId} --session ${started.sessionId} --stream "<message>"   # continue and stream the reply`,
            ),
          );
          return;
        }
        if (useJson) {
          process.stdout.write(
            JSON.stringify({
              type: 'session',
              sessionId: started.sessionId,
              status: started.status,
              employeeId,
            }) + '\n',
          );
        } else {
          const who = started.employee?.name ?? employeeId;
          console.log(
            chalk.green(`✔ Session started with ${who}`) +
              chalk.gray(`  ·  session ${started.sessionId}`),
          );
        }
        const turn = startAskStream(started.sessionId, useJson);
        await turn.waitSynced();
        const status = await turn.waitDone();
        if (status === 'failed' || status === 'error') process.exitCode = 1;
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
        printLines(renderSessionList(data, opts.page));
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
        printLines(renderTaskBoard(data, opts.page));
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
        printLines(renderApprovalQueue(data));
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
