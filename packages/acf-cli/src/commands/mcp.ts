/**
 * `acf mcp` — MCP server health probing and cached tool discovery.
 *
 * Routes:
 *   POST /mcp-servers/:id/probe
 *   POST /mcp-servers/probe-all
 *   GET  /mcp-servers/tools/search
 */
import { Command } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam, pageOption } from '../args.js';
import { redactUrlUserInfo } from '../redact.js';
import { emitError } from '../ui.js';

export interface McpProbeItem {
  id?: string;
  serverId?: string;
  name?: string;
  serverName?: string;
  url?: string;
  ok?: boolean;
  healthy?: boolean;
  status?: string;
  latencyMs?: number | null;
  toolCount?: number | null;
  checkedAt?: string | null;
  error?: string | null;
  lastError?: string | null;
}

export interface McpProbeBatchSummary {
  total?: number;
  ok?: number;
  healthy?: number;
  succeeded?: number;
  failed?: number;
  unhealthy?: number;
  probed?: number;
}

export interface McpProbeBatchEnvelope {
  summary?: McpProbeBatchSummary;
  results?: McpProbeItem[];
  items?: McpProbeItem[];
  servers?: McpProbeItem[];
  total?: number;
  succeeded?: number;
  failed?: number;
}

export interface McpToolSearchItem {
  serverId?: string;
  serverName?: string;
  serverStatus?: string;
  name?: string;
  toolName?: string;
  description?: string | null;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolSearchEnvelope {
  items?: McpToolSearchItem[];
  tools?: McpToolSearchItem[];
  list?: McpToolSearchItem[];
  total?: number;
  page?: number;
  pageSize?: number;
}

function isProbeOk(item: McpProbeItem): boolean {
  if (typeof item.ok === 'boolean') return item.ok;
  if (typeof item.healthy === 'boolean') return item.healthy;
  const st = (item.status ?? '').toLowerCase();
  return st === 'connected' || st === 'healthy' || st === 'ok' || st === 'online';
}

function formatProbeStatus(item: McpProbeItem): string {
  const st = item.status ?? (isProbeOk(item) ? 'healthy' : 'error');
  const lower = st.toLowerCase();
  if (lower === 'connected' || lower === 'healthy' || lower === 'ok' || lower === 'online') {
    return chalk.green(st);
  }
  if (lower === 'degraded' || lower === 'connecting' || lower === 'pending') {
    return chalk.yellow(st);
  }
  if (lower === 'error' || lower === 'failed' || lower === 'unreachable' || lower === 'unhealthy') {
    return chalk.red(st);
  }
  return chalk.gray(st);
}

function formatLatency(latencyMs: number | null | undefined): string {
  if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs)) return '-';
  return `${Math.round(latencyMs)}ms`;
}

function truncateText(text: string | null | undefined, maxLen = 64): string {
  if (!text) return '-';
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function sanitizeProbeItem(item: McpProbeItem): McpProbeItem {
  return {
    ...item,
    ...(typeof item.url === 'string' ? { url: redactUrlUserInfo(item.url) } : {}),
    ...(typeof item.error === 'string'
      ? { error: redactUrlUserInfo(item.error) }
      : {}),
    ...(typeof item.lastError === 'string'
      ? { lastError: redactUrlUserInfo(item.lastError) }
      : {}),
  };
}

function sanitizeProbeBatch(
  data: McpProbeBatchEnvelope | McpProbeItem[],
): McpProbeBatchEnvelope | McpProbeItem[] {
  if (Array.isArray(data)) {
    return data.map(sanitizeProbeItem);
  }
  return {
    ...data,
    ...(Array.isArray(data.results)
      ? { results: data.results.map(sanitizeProbeItem) }
      : {}),
    ...(Array.isArray(data.items)
      ? { items: data.items.map(sanitizeProbeItem) }
      : {}),
    ...(Array.isArray(data.servers)
      ? { servers: data.servers.map(sanitizeProbeItem) }
      : {}),
  };
}

function extractProbeRows(
  data: McpProbeBatchEnvelope | McpProbeItem[],
): McpProbeItem[] {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.results)) return data.results;
  if (Array.isArray(data.items)) return data.items;
  if (Array.isArray(data.servers)) return data.servers;
  return [];
}

function extractToolRows(
  data: McpToolSearchEnvelope | McpToolSearchItem[],
): { rows: McpToolSearchItem[]; total?: number } {
  if (Array.isArray(data)) return { rows: data, total: data.length };
  const rows = data.items ?? data.tools ?? data.list ?? [];
  return { rows, total: data.total };
}

export function mcpCommand(): Command {
  const cmd = new Command('mcp').description(
    'Probe registered MCP servers for health and search their cached tool catalog',
  );

  // acf mcp probe [serverId]
  cmd
    .command('probe [serverId]')
    .description(
      'Probe one MCP server (POST /mcp-servers/:id/probe) or all enabled MCP servers (POST /mcp-servers/probe-all); exits non-zero if any probed server fails',
    )
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(async (serverId: string | undefined, opts: { json?: boolean }) => {
      if (serverId) {
        const spinner = ora(`Probing MCP server ${serverId}…`).start();
        try {
          const encodedServerId = encodePathParam(serverId, 'serverId');
          const result = sanitizeProbeItem(
            await post<McpProbeItem>(`/mcp-servers/${encodedServerId}/probe`),
          );
          const ok = isProbeOk(result);
          if (opts.json) {
            spinner.stop();
            console.log(JSON.stringify(result));
            if (!ok) process.exitCode = 1;
            return;
          }

          const label = result.name ?? result.serverName ?? result.serverId ?? result.id ?? serverId;
          const errText = result.error ?? result.lastError;
          if (ok) {
            spinner.succeed(`MCP server ${label} is healthy`);
          } else {
            spinner.fail(`MCP server ${label} probe failed`);
            process.exitCode = 1;
          }
          console.log(`  Status   : ${formatProbeStatus(result)}`);
          console.log(chalk.gray(`  Latency  : ${formatLatency(result.latencyMs)}`));
          if (typeof result.toolCount === 'number') {
            console.log(chalk.gray(`  Tools    : ${result.toolCount}`));
          }
          if (result.url) {
            console.log(chalk.gray(`  URL      : ${result.url}`));
          }
          if (errText) {
            console.log(chalk.red(`  Error    : ${errText}`));
          }
        } catch (e: unknown) {
          emitError('Failed to probe MCP server', e, { spinner });
        }
        return;
      }

      const spinner = ora('Probing all MCP servers…').start();
      try {
        const data = sanitizeProbeBatch(
          await post<McpProbeBatchEnvelope | McpProbeItem[]>(
            '/mcp-servers/probe-all',
          ),
        );
        spinner.stop();
        const rows = extractProbeRows(data);
        const okCount = rows.filter(isProbeOk).length;
        const failCount = rows.length - okCount;
        const reportedFailed =
          !Array.isArray(data)
            ? (data.summary?.failed ?? data.summary?.unhealthy ?? data.failed)
            : undefined;
        const effectiveFailed =
          typeof reportedFailed === 'number' ? reportedFailed : failCount;

        if (opts.json) {
          console.log(JSON.stringify(data));
          if (effectiveFailed > 0) process.exitCode = 1;
          return;
        }

        if (rows.length === 0) {
          console.log(chalk.gray('No MCP servers were probed.'));
          return;
        }

        const table = new Table({
          head: ['Server', 'Status', 'OK', 'Latency', 'Tools', 'Error'],
          style: { head: ['cyan'] },
        });
        for (const row of rows) {
          const ok = isProbeOk(row);
          const label = row.name ?? row.serverName ?? row.serverId ?? row.id ?? '-';
          table.push([
            label,
            formatProbeStatus(row),
            ok ? chalk.green('yes') : chalk.red('no'),
            formatLatency(row.latencyMs),
            typeof row.toolCount === 'number' ? String(row.toolCount) : '-',
            truncateText(row.error ?? row.lastError, 48),
          ]);
        }
        console.log(table.toString());
        console.log(
          `${chalk.bold('Summary:')} ${rows.length} probed  ` +
            `${chalk.green(`${okCount} ok`)}  ` +
            `${effectiveFailed > 0 ? chalk.red(`${effectiveFailed} failed`) : chalk.gray('0 failed')}`,
        );
        if (effectiveFailed > 0) {
          process.exitCode = 1;
        }
      } catch (e: unknown) {
        emitError('Failed to probe MCP servers', e, { spinner });
      }
    });

  // acf mcp tools [-q <query>]
  cmd
    .command('tools')
    .description('Search cached tools across registered MCP servers')
    .option('-q, --query <text>', 'Search keyword matching tool name, description, or server name')
    .option('--server <serverId>', 'Restrict results to a specific MCP server ID')
    .option('-p, --page <n>', 'Page number', pageOption('--page'))
    .option('-n, --page-size <n>', 'Page size', pageOption('--page-size'))
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        query?: string;
        server?: string;
        page?: number;
        pageSize?: number;
        json?: boolean;
      }) => {
        const spinner = ora('Searching MCP tools…').start();
        try {
          const data = await get<McpToolSearchEnvelope | McpToolSearchItem[]>(
            '/mcp-servers/tools/search',
            {
              q: opts.query,
              serverId: opts.server,
              page: opts.page,
              pageSize: opts.pageSize,
            },
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }

          const { rows, total } = extractToolRows(data);
          if (rows.length === 0) {
            console.log(chalk.gray('No matching MCP tools found.'));
            return;
          }

          const table = new Table({
            head: ['Server', 'Tool', 'Description'],
            colWidths: [24, 30, 56],
            wordWrap: true,
            style: { head: ['cyan'] },
          });
          for (const t of rows) {
            table.push([
              t.serverName ?? t.serverId ?? '-',
              t.name ?? t.toolName ?? '-',
              t.description ?? '-',
            ]);
          }
          console.log(table.toString());
          console.log(chalk.gray(`Total: ${total ?? rows.length}`));
        } catch (e: unknown) {
          emitError('Failed to search MCP tools', e, { spinner });
        }
      },
    );

  return cmd;
}
