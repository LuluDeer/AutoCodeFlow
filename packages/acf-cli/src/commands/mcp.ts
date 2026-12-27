// ALLOW: Wave 44–58 功能与测试集中本文件（mcpCommand@L188 函数体 347 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * `acf mcp` — MCP server health probing, cached tool discovery, and OAuth 2.1 governance.
 *
 * Routes:
 *   POST /mcp-servers/:id/probe
 *   POST /mcp-servers/probe-all
 *   GET  /mcp-servers/tools/search
 *   GET  /mcp-clients/:id/oauth/status
 *   POST /mcp-clients/:id/oauth/start
 *   POST /mcp-clients/:id/oauth/revoke
 */
import { Command } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam, intOption } from '../args.js';
import { redactUrlUserInfo } from '../redact.js';
import { confirmDestructive, emitError, emitUsageError } from '../ui.js';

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
  readOnlyHint?: boolean;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolSearchEnvelope {
  items?: McpToolSearchItem[];
  tools?: McpToolSearchItem[];
  list?: McpToolSearchItem[];
  total?: number;
}

export interface McpOAuthStatusResponse {
  serverId: string;
  serverName?: string;
  configured: boolean;
  authorized: boolean;
  authRequired: boolean;
  tokenExpiresAt: string | null;
  tokenExpired: boolean;
  scopes: string[];
  fingerprintValid: boolean;
  hasRefreshToken: boolean;
  lastRefreshedAt: string | null;
  revocationSupported: boolean;
}

export interface McpOAuthStartResponse {
  authorizationUrl: string;
  state: string;
  expiresAt: string;
  redirectUri: string;
}

export interface McpOAuthRevokeResponse {
  ok: boolean;
  serverId: string;
  revoked: boolean;
  remoteRevoked: boolean;
  authRequired: boolean;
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

  // acf mcp tools [-q <query>] [--server <id>] [--limit <n>] [--read-only]
  cmd
    .command('tools')
    .description('Search cached tools across registered MCP servers')
    .option('-q, --query <text>', 'Search keyword matching tool name, description, or server name (max 200 chars)')
    .option('--server <serverId>', 'Restrict results to a specific MCP server ID')
    .option('--limit <n>', 'Max results to return (1..100)', intOption('--limit', 1, 100))
    .option('--read-only', 'Only return tools declaring readOnlyHint=true')
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        query?: string;
        server?: string;
        limit?: number;
        readOnly?: boolean;
        json?: boolean;
      }) => {
        if (opts.query && opts.query.length > 200) {
          emitUsageError(`--query is limited to 200 characters (got ${opts.query.length})`);
        }
        const spinner = ora('Searching MCP tools…').start();
        try {
          const data = await get<McpToolSearchEnvelope | McpToolSearchItem[]>(
            '/mcp-servers/tools/search',
            {
              q: opts.query,
              serverId: opts.server,
              limit: opts.limit,
              readOnlyOnly: opts.readOnly ? true : undefined,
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

  // acf mcp oauth-status <id>
  cmd
    .command('oauth-status <id>')
    .description('Inspect non-secret OAuth 2.1 authorization status for an MCP client (ADMIN)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (id: string, opts: { json?: boolean }) => {
      const spinner = ora(`Fetching OAuth 2.1 status for MCP client ${id}…`).start();
      try {
        const encodedId = encodePathParam(id, 'id');
        const status = await get<McpOAuthStatusResponse>(
          `/mcp-clients/${encodedId}/oauth/status`,
        );
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(status));
          return;
        }

        const label = status.serverName ?? status.serverId ?? id;
        const authBadge = status.authorized
          ? chalk.green('authorized')
          : status.authRequired
            ? chalk.yellow('auth_required')
            : chalk.gray('not_authorized');
        console.log(`${chalk.bold('MCP Client :')} ${label} (${status.serverId ?? id})`);
        console.log(`  Configured   : ${status.configured ? chalk.green('yes') : chalk.yellow('no')}`);
        console.log(`  Auth State   : ${authBadge}`);
        console.log(
          `  Token Expiry : ${status.tokenExpiresAt ?? '-'}${status.tokenExpired ? chalk.red(' [expired]') : ''}`,
        );
        console.log(
          `  Refresh Token: ${status.hasRefreshToken ? chalk.green('present') : chalk.gray('none')}`,
        );
        console.log(
          `  Fingerprint  : ${status.fingerprintValid ? chalk.green('valid') : chalk.red('mismatch')}`,
        );
        console.log(
          `  Scopes       : ${status.scopes?.length ? status.scopes.join(', ') : '-'}`,
        );
        console.log(
          chalk.gray(
            `  Last Refresh : ${status.lastRefreshedAt ?? '-'}  Revocation: ${status.revocationSupported ? 'supported' : 'local-only'}`,
          ),
        );
      } catch (e: unknown) {
        emitError('Failed to fetch MCP OAuth status', e, { spinner });
      }
    });

  // acf mcp oauth-start <id>
  cmd
    .command('oauth-start <id>')
    .description('Start OAuth 2.1 + PKCE (S256) authorization flow for an MCP client (ADMIN)')
    .option('--redirect-uri <uri>', 'Override callback redirect URI (max 500 chars)')
    .option('--scopes <csv>', 'Comma-separated OAuth scope overrides (max 50 scopes)')
    .option('--resource <uri>', 'Optional RFC 8707 resource indicator URI (max 500 chars)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (
        id: string,
        opts: {
          redirectUri?: string;
          scopes?: string;
          resource?: string;
          json?: boolean;
        },
      ) => {
        const body: Record<string, unknown> = {};
        if (opts.redirectUri !== undefined) {
          const trimmed = opts.redirectUri.trim();
          if (!trimmed || trimmed.length > 500) {
            emitUsageError('--redirect-uri must be 1..500 characters');
          }
          body.redirectUri = trimmed;
        }
        if (opts.scopes !== undefined) {
          const scopes = opts.scopes
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          if (scopes.length === 0 || scopes.length > 50) {
            emitUsageError('--scopes must contain 1..50 non-empty scopes');
          }
          if (scopes.some((s) => s.length > 128)) {
            emitUsageError('Each OAuth scope must be at most 128 characters');
          }
          body.scopes = scopes;
        }
        if (opts.resource !== undefined) {
          const trimmed = opts.resource.trim();
          if (trimmed.length > 500) {
            emitUsageError('--resource must be at most 500 characters');
          }
          if (trimmed) body.resource = trimmed;
        }

        const spinner = ora(`Starting OAuth 2.1 flow for MCP client ${id}…`).start();
        try {
          const encodedId = encodePathParam(id, 'id');
          const started = await post<McpOAuthStartResponse>(
            `/mcp-clients/${encodedId}/oauth/start`,
            body,
          );
          if (opts.json) {
            spinner.stop();
            console.log(JSON.stringify(started));
            return;
          }
          spinner.succeed(`OAuth 2.1 + PKCE authorization started for ${id}`);
          console.log(`  Authorization URL : ${redactUrlUserInfo(started.authorizationUrl)}`);
          console.log(chalk.gray(`  Redirect URI      : ${redactUrlUserInfo(started.redirectUri)}`));
          console.log(chalk.gray(`  State             : ${started.state}`));
          console.log(chalk.gray(`  Expires At        : ${started.expiresAt}`));
          console.log(
            chalk.cyan(
              '  Next: Open the Authorization URL in your browser to complete consent before state expires.',
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to start MCP OAuth flow', e, { spinner });
        }
      },
    );

  // acf mcp oauth-revoke <id>
  cmd
    .command('oauth-revoke <id>')
    .description('Revoke stored OAuth 2.1 tokens for an MCP client and mark authRequired=true (ADMIN)')
    .option('-y, --yes', 'Skip confirmation prompt', false)
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (id: string, opts: { yes?: boolean; json?: boolean }) => {
      const encodedId = encodePathParam(id, 'id');
      if (
        !(await confirmDestructive(
          `Revoke stored OAuth 2.1 tokens for MCP client ${id}? Tools will require re-authorization.`,
          { yes: opts.yes },
        ))
      ) {
        return;
      }
      const spinner = ora(`Revoking OAuth 2.1 tokens for MCP client ${id}…`).start();
      try {
        const result = await post<McpOAuthRevokeResponse>(
          `/mcp-clients/${encodedId}/oauth/revoke`,
        );
        if (opts.json) {
          spinner.stop();
          console.log(JSON.stringify(result));
          if (result.ok === false) process.exitCode = 1;
          return;
        }
        if (result.ok !== false) {
          spinner.succeed(`OAuth 2.1 tokens revoked for ${result.serverId ?? id}`);
        } else {
          spinner.fail(`OAuth 2.1 revoke did not complete for ${result.serverId ?? id}`);
          process.exitCode = 1;
        }
        console.log(`  Local Revoked  : ${result.revoked ? chalk.green('yes') : chalk.yellow('no')}`);
        console.log(
          `  Remote Revoked : ${result.remoteRevoked ? chalk.green('yes') : chalk.gray('no')}`,
        );
        console.log(
          `  Auth Required  : ${result.authRequired ? chalk.yellow('yes') : chalk.green('no')}`,
        );
      } catch (e: unknown) {
        emitError('Failed to revoke MCP OAuth tokens', e, { spinner });
      }
    });

  return cmd;
}
