// ALLOW: Wave 44–58 功能与测试集中本文件（agentCommand@L257 函数体 355 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Command, InvalidArgumentError } from 'commander';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam, pageOption } from '../args.js';
import { getApiUrl } from '../config.js';
import { emitError, emitUsageError, statusColor, UsageError } from '../ui.js';

// Field names aligned with the AgentSession entity
// (apps/admin-api/src/modules/agent/entities/agent-session.entity.ts).
interface AgentSession {
  id: string;
  kind: string;
  status: string;
  title?: string;
  triggerSource?: string;
  createdAt?: string;
}

interface SessionExportStats {
  totalSteps?: number;
  totalToolCalls?: number;
  failedToolCalls?: number;
  totalApprovals?: number;
  pendingApprovals?: number;
  totalDeliverables?: number;
  contentBytes?: number;
}

interface SessionReportExportPayload {
  filename?: string;
  contentType?: string;
  content: string;
  exportedAt?: string;
  stats?: SessionExportStats;
}

interface KillSwitchStateEntry {
  paused: boolean;
  reason: string;
  by: string;
  at: string;
}

interface KillSwitchProjectState extends KillSwitchStateEntry {
  scopeId: string;
}

interface KillSwitchState {
  global: KillSwitchStateEntry | null;
  projects: KillSwitchProjectState[];
}

type ExportFormat = 'md' | 'html' | 'json';

const EXPORT_FORMATS = ['md', 'markdown', 'html', 'json'] as const;
const DEFAULT_RESUME_REASON = 'Resumed via acf CLI';
const KILL_SWITCH_REASON_MAX = 500;
const KILL_SWITCH_SCOPE_ID_MAX = 128;

const ALLOWED_HANDOFF_SCHEMES = ['autocodeflow://', 'http://', 'https://'] as const;

export interface SessionHandoffUrls {
  sessionId: string;
  desktopUrl: string;
  webUrl: string;
}

/**
 * Derive the Web Workbench origin cleanly from `--web-url` / `ACF_WEB_URL` /
 * `getApiUrl()`, stripping any embedded URL userinfo and trailing `/api` prefix.
 */
function resolveWebBaseUrl(override?: string): string {
  const raw = (override?.trim() || process.env['ACF_WEB_URL']?.trim() || getApiUrl()).trim();
  try {
    const parsed = new URL(raw);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    let pathname = parsed.pathname.replace(/\/+$/, '');
    if (pathname.endsWith('/api')) {
      pathname = pathname.slice(0, -4).replace(/\/+$/, '');
    }
    parsed.pathname = pathname || '/';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return raw.replace(/\/+$/, '').replace(/\/api$/, '');
  }
}

/**
 * Build Desktop (`autocodeflow://employee-session/<id>`) and Web
 * (`<origin>/workbench?session=<id>`) handoff URLs for an agent session.
 */
export function buildSessionHandoffUrls(
  sessionId: string,
  opts: { employeeId?: string; webUrl?: string } = {},
): SessionHandoffUrls {
  const encodedSessionId = encodePathParam(sessionId, 'sessionId');
  const trimmedSessionId = sessionId.trim();
  const employeeId = opts.employeeId?.trim();
  const employeeQuery = employeeId ? `employee=${encodeURIComponent(employeeId)}` : '';

  const desktopUrl =
    `autocodeflow://employee-session/${encodedSessionId}` +
    (employeeQuery ? `?${employeeQuery}` : '');
  const webBase = resolveWebBaseUrl(opts.webUrl);
  const webUrl =
    `${webBase}/workbench?session=${encodedSessionId}` +
    (employeeQuery ? `&${employeeQuery}` : '');

  return {
    sessionId: trimmedSessionId,
    desktopUrl,
    webUrl,
  };
}

/**
 * Best-effort OS URL handler launch without shell interpolation.
 */
export function launchExternalUrl(
  url: string,
  platform: NodeJS.Platform = process.platform,
): Promise<{ launched: boolean; error?: string }> {
  const allowed = ALLOWED_HANDOFF_SCHEMES.some((prefix) => url.startsWith(prefix));
  if (!allowed || /[\s\x00-\x1f\x7f]/.test(url)) {
    return Promise.resolve({ launched: false, error: 'Refused to launch unsafe URL' });
  }
  const [cmd, args]: [string, string[]] =
    platform === 'darwin'
      ? ['open', [url]]
      : platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];

  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, {
        detached: true,
        stdio: 'ignore',
        ...(platform === 'win32' ? { windowsHide: true } : {}),
      });
      let settled = false;
      const done = (result: { launched: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      child.once('error', (err: Error) => {
        done({ launched: false, error: err.message });
      });
      child.once('spawn', () => {
        if (typeof child.unref === 'function') child.unref();
        done({ launched: true });
      });
    } catch (err: unknown) {
      resolve({
        launched: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

function parseExportFormat(raw: string): ExportFormat {
  const normalized = raw.trim().toLowerCase();
  if (!(EXPORT_FORMATS as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--format must be one of: md | html | json (got "${raw}")`,
    );
  }
  return normalized === 'markdown' ? 'md' : (normalized as ExportFormat);
}

function formatKillSwitchFlag(paused: boolean): string {
  return paused ? chalk.bold(chalk.red('PAUSED')) : chalk.green('ACTIVE');
}

function formatIsoTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function renderKillSwitchState(state: KillSwitchState): void {
  const globalEntry = state.global;
  if (!globalEntry) {
    console.log(
      `${chalk.bold('Global Kill Switch:')} ${chalk.green('ACTIVE')} ${chalk.gray('(never tripped)')}`,
    );
  } else {
    console.log(
      `${chalk.bold('Global Kill Switch:')} ${formatKillSwitchFlag(globalEntry.paused)}`,
    );
    console.log(chalk.gray(`  reason : ${globalEntry.reason}`));
    console.log(
      chalk.gray(`  by     : ${globalEntry.by}  at ${formatIsoTime(globalEntry.at)}`),
    );
  }

  const projects = state.projects ?? [];
  if (projects.length === 0) {
    console.log(chalk.gray('Project switches: none'));
    return;
  }

  console.log('');
  console.log(chalk.bold(`Project Switches (${projects.length})`));
  const table = new Table({
    head: ['Project', 'State', 'Reason', 'By', 'Updated At'],
    style: { head: ['cyan'] },
  });
  for (const p of projects) {
    table.push([
      p.scopeId,
      formatKillSwitchFlag(p.paused),
      p.reason || '-',
      p.by || '-',
      formatIsoTime(p.at),
    ]);
  }
  console.log(table.toString());
}

function validateReason(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    emitUsageError('--reason cannot be blank');
  }
  if (trimmed.length > KILL_SWITCH_REASON_MAX) {
    emitUsageError(
      `--reason exceeds maximum length of ${KILL_SWITCH_REASON_MAX} characters`,
    );
  }
  return trimmed;
}

function validateProjectScope(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) {
    emitUsageError('--project cannot be blank');
  }
  if (trimmed.length > KILL_SWITCH_SCOPE_ID_MAX) {
    emitUsageError(
      `--project exceeds maximum length of ${KILL_SWITCH_SCOPE_ID_MAX} characters`,
    );
  }
  return trimmed;
}

export function agentCommand(): Command {
  const cmd = new Command('agent').description(
    'Inspect agent sessions, export session reports, and control the emergency kill switch',
  );

  // acf agent sessions
  cmd.command('sessions')
    .description('List agent sessions (newest first; waiting_input = paused on a human decision)')
    .option('--kind <kind>', 'Filter by kind (ops_watch | incident | sop_authoring)')
    .option('--status <status>', 'Filter by status (pending | running | waiting_input | succeeded | failed | aborted)')
    .option('-p, --page <n>', 'Page number', pageOption('--page'), 1)
    .option('-n, --page-size <n>', 'Page size (max 100)', pageOption('--page-size'), 20)
    // --json 补面（本轮 UX 统一）：对齐 audit list 的信封直出口径
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(async (opts: { kind?: string; status?: string; page: number; pageSize: number; json?: boolean }) => {
      const spinner = ora('Fetching agent sessions…').start();
      try {
        const data = await get<{ items?: AgentSession[]; data?: AgentSession[]; total?: number }>(
          '/agent/sessions',
          {
            page: opts.page,
            pageSize: opts.pageSize,
            kind: opts.kind,
            status: opts.status,
          },
        );
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(data));
          return;
        }
        const items = data.items ?? data.data ?? [];
        const table = new Table({
          head: ['Time', 'Kind', 'Status', 'Title', 'ID'],
          colWidths: [22, 14, 14, 36, 20],
          style: { head: ['cyan'] },
        });
        for (const s of items) {
          table.push([
            s.createdAt ? new Date(s.createdAt).toLocaleString() : '-',
            s.kind,
            statusColor('agent_session', s.status)(s.status),
            s.title ?? '-',
            s.id,
          ]);
        }
        console.log(table.toString());
        console.log(
          chalk.gray(`Total: ${data.total ?? items.length}  page ${opts.page}`),
        );
      } catch (e: unknown) {
        emitError('Failed to list agent sessions', e, { spinner });
      }
    });

  // acf agent export <sessionId> [--format md|html|json] [-o <file>]
  cmd.command('export <sessionId>')
    .description(
      'Export a sanitized agent session report as Markdown, self-contained HTML, or raw JSON transcript',
    )
    .option(
      '-f, --format <format>',
      'Report format: md | html | json (default: md)',
      parseExportFormat,
      'md',
    )
    .option('-o, --output <file>', 'Write exported report to a local file instead of stdout')
    .option('--json', 'Emit raw JSON response envelope (CI-consumable)')
    .action(
      async (
        sessionId: string,
        opts: { format: ExportFormat; output?: string; json?: boolean },
      ) => {
        const spinner = ora(`Exporting session ${sessionId} (${opts.format})…`).start();
        try {
          const encodedSessionId = encodePathParam(sessionId, 'sessionId');
          let payload: SessionReportExportPayload | Record<string, unknown>;
          let textBody: string;
          let stats: SessionExportStats | undefined;
          let filename: string | undefined;

          if (opts.format === 'md') {
            const mdPayload = await get<SessionReportExportPayload>(
              `/agent/sessions/${encodedSessionId}/export/markdown`,
            );
            payload = mdPayload;
            textBody = mdPayload.content ?? '';
            stats = mdPayload.stats;
            filename = mdPayload.filename;
          } else if (opts.format === 'html') {
            const htmlPayload = await get<SessionReportExportPayload>(
              `/agent/sessions/${encodedSessionId}/export/html`,
            );
            payload = htmlPayload;
            textBody = htmlPayload.content ?? '';
            stats = htmlPayload.stats;
            filename = htmlPayload.filename;
          } else {
            const jsonPayload = await get<Record<string, unknown>>(
              `/agent/sessions/${encodedSessionId}/export`,
            );
            payload = jsonPayload;
            textBody = JSON.stringify(jsonPayload, null, 2) + '\n';
          }

          if (opts.output) {
            try {
              const outContent =
                opts.format === 'md' && textBody.length > 0 && !textBody.endsWith('\n')
                  ? `${textBody}\n`
                  : textBody;
              await fs.writeFile(opts.output, outContent, 'utf-8');
            } catch (err: unknown) {
              throw new UsageError(
                `Cannot write export file: ${opts.output} (${err instanceof Error ? err.message : String(err)})`,
              );
            }
            const bytes = Buffer.byteLength(textBody, 'utf-8');
            if (opts.json) {
              spinner.stop();
              console.log(
                JSON.stringify({
                  ok: true,
                  sessionId,
                  format: opts.format,
                  output: opts.output,
                  filename,
                  bytes,
                  stats,
                }),
              );
              return;
            }
            spinner.succeed(`Session report exported to ${opts.output}`);
            const metaParts = [`format: ${opts.format}`, `bytes: ${bytes}`];
            if (stats?.totalSteps !== undefined) metaParts.push(`steps: ${stats.totalSteps}`);
            if (stats?.totalToolCalls !== undefined) {
              metaParts.push(`tools: ${stats.totalToolCalls}`);
            }
            if (stats?.totalApprovals !== undefined) {
              metaParts.push(`approvals: ${stats.totalApprovals}`);
            }
            console.log(chalk.gray(`  ${metaParts.join('  ')}`));
            return;
          }

          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(payload));
            return;
          }
          if (opts.format === 'json') {
            console.log(JSON.stringify(payload, null, 2));
            return;
          }
          process.stdout.write(textBody);
          if (textBody.length > 0 && !textBody.endsWith('\n')) {
            process.stdout.write('\n');
          }
        } catch (e: unknown) {
          emitError('Failed to export agent session', e, { spinner });
        }
      },
    );

  // acf agent kill-switch status | pause | resume
  const ksCmd = cmd
    .command('kill-switch')
    .description('Emergency Agent kill switch — inspect, pause, or resume global/project agent execution');

  ksCmd
    .command('status')
    .description('Show current global and per-project Agent kill switch state')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (opts: { json?: boolean }) => {
      const spinner = ora('Fetching kill switch state…').start();
      try {
        const state = await get<KillSwitchState>('/agent/kill-switch');
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(state));
          return;
        }
        renderKillSwitchState(state);
      } catch (e: unknown) {
        emitError('Failed to fetch kill switch status', e, { spinner });
      }
    });

  ksCmd
    .command('pause')
    .description('Trip the Agent kill switch immediately (ADMIN; global unless --project is specified)')
    .requiredOption('--reason <text>', 'Reason for tripping the kill switch (1-500 chars)')
    .option('--project <id>', 'Pause only a specific project scope ID (omit for global kill switch)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (opts: { reason: string; project?: string; json?: boolean }) => {
      const reason = validateReason(opts.reason);
      const scopeId = validateProjectScope(opts.project);
      const scope = scopeId ? 'project' : 'global';
      const spinner = ora(
        scopeId
          ? `Tripping kill switch for project ${scopeId}…`
          : 'Tripping global Agent kill switch…',
      ).start();
      try {
        const body: Record<string, unknown> = {
          scope,
          paused: true,
          reason,
        };
        if (scopeId) body.scopeId = scopeId;
        const state = await post<KillSwitchState>('/agent/kill-switch', body);
        if (opts.json) {
          spinner.stop();
          console.log(JSON.stringify(state));
          return;
        }
        spinner.succeed(
          scopeId
            ? `Kill switch PAUSED for project ${scopeId}`
            : 'Global Agent kill switch PAUSED',
        );
        renderKillSwitchState(state);
      } catch (e: unknown) {
        emitError('Failed to pause kill switch', e, { spinner });
      }
    });

  ksCmd
    .command('resume')
    .description('Resume Agent execution by lifting the kill switch (ADMIN; global unless --project is specified)')
    .option('--project <id>', 'Resume only a specific project scope ID (omit for global kill switch)')
    .option(
      '--reason <text>',
      `Reason for resuming (1-500 chars; default: "${DEFAULT_RESUME_REASON}")`,
    )
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (opts: { project?: string; reason?: string; json?: boolean }) => {
      const reason =
        opts.reason === undefined ? DEFAULT_RESUME_REASON : validateReason(opts.reason);
      const scopeId = validateProjectScope(opts.project);
      const scope = scopeId ? 'project' : 'global';
      const spinner = ora(
        scopeId
          ? `Resuming kill switch for project ${scopeId}…`
          : 'Resuming global Agent kill switch…',
      ).start();
      try {
        const body: Record<string, unknown> = {
          scope,
          reason,
        };
        if (scopeId) body.scopeId = scopeId;
        const state = await post<KillSwitchState>('/agent/kill-switch/resume', body);
        if (opts.json) {
          spinner.stop();
          console.log(JSON.stringify(state));
          return;
        }
        spinner.succeed(
          scopeId
            ? `Kill switch RESUMED for project ${scopeId}`
            : 'Global Agent kill switch RESUMED',
        );
        renderKillSwitchState(state);
      } catch (e: unknown) {
        emitError('Failed to resume kill switch', e, { spinner });
      }
    });

  // acf agent open <sessionId> [--desktop|--web]
  cmd
    .command('open <sessionId>')
    .description(
      'Print or launch a CLI→Desktop (autocodeflow://employee-session/<id>) or Web Workbench handoff URL for an agent session',
    )
    .option('--desktop', 'Target AutoCodeFlow Desktop deep link (autocodeflow://employee-session/<id>) [default]')
    .option('--web', 'Target Web Workbench URL (<origin>/workbench?session=<id>)')
    .option('--employee <employeeId>', 'Optional employee ID hint appended to the handoff URL')
    .option('--web-url <url>', 'Override Web console base URL (default: ACF_WEB_URL or derived from API URL)')
    .option('--no-launch', 'Print the handoff URL without invoking the OS URL launcher')
    .option('--json', 'Emit raw JSON without launching a GUI handler (CI-consumable)')
    .action(
      async (
        sessionId: string,
        opts: {
          desktop?: boolean;
          web?: boolean;
          employee?: string;
          webUrl?: string;
          launch?: boolean;
          json?: boolean;
        },
      ) => {
        if (opts.desktop && opts.web) {
          emitUsageError('Choose either --desktop or --web (not both)');
        }
        let urls: SessionHandoffUrls;
        try {
          urls = buildSessionHandoffUrls(sessionId, {
            employeeId: opts.employee,
            webUrl: opts.webUrl,
          });
        } catch (e: unknown) {
          if (e instanceof UsageError) emitUsageError(e.message);
          throw e;
        }

        const target: 'desktop' | 'web' = opts.web ? 'web' : 'desktop';
        const url = target === 'web' ? urls.webUrl : urls.desktopUrl;

        if (opts.json) {
          console.log(
            JSON.stringify({
              sessionId: urls.sessionId,
              target,
              url,
              desktopUrl: urls.desktopUrl,
              webUrl: urls.webUrl,
              launched: false,
            }),
          );
          return;
        }

        let launched = false;
        let launchError: string | undefined;
        if (opts.launch !== false) {
          const res = await launchExternalUrl(url);
          launched = res.launched;
          launchError = res.error;
        }

        const label = target === 'web' ? 'Web Workbench' : 'AutoCodeFlow Desktop';
        console.log(
          launched
            ? chalk.green(`✔ Opened session ${urls.sessionId} in ${label}`)
            : chalk.cyan(`Session handoff (${label}):`),
        );
        console.log(`  URL     : ${url}`);
        if (target === 'desktop') {
          console.log(chalk.gray(`  Web URL : ${urls.webUrl}`));
        } else {
          console.log(chalk.gray(`  Desktop : ${urls.desktopUrl}`));
        }
        if (launchError) {
          console.log(
            chalk.yellow(`  Note    : could not auto-launch (${launchError}) — open the URL manually`),
          );
        }
      },
    );

  return cmd;
}
