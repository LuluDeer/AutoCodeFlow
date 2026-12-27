/**
 * Wave 57 CLI-1 — `acf mcp-hub`: Enterprise MCP Hub Profile & Progressive BM25 Discovery CLI.
 *
 * Aligned with BE-1 (`apps/admin-api/src/modules/mcp-hub/`):
 *   - `GET /mcp-hub/profiles`                       -> `acf mcp-hub list`
 *   - `GET /mcp-hub/profiles/:slug/tools-preview`   -> `acf mcp-hub inspect <slug>`
 */
import { Command } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get } from '../client.js';
import { encodePathParam } from '../args.js';
import { redactCredentialText, redactUrlUserInfo } from '../redact.js';
import { emitError, emitUsageError } from '../ui.js';

export interface McpHubProfileViewDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  enabled: boolean;
  allowedServerIds: string[];
  toolAllowGlobs: string[];
  toolDenyGlobs: string[];
  readOnlyOnly: boolean;
  progressiveDiscoveryThreshold: number;
  rpmLimit: number;
  projectId: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  projectedToolCount: number;
  exposedToolCount: number;
  matchedServerCount: number;
  progressiveMode: boolean;
  endpointUrl: string;
}

export interface McpHubProfileListResponse {
  items: McpHubProfileViewDto[];
  total: number;
}

export interface McpHubProjectedToolDto {
  namespacedName: string;
  toolName: string;
  serverId: string;
  serverName: string;
  serverSlug: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  readOnlyHint: boolean | null;
  readOnlySource: 'hint' | 'verb' | 'none' | string;
}

export interface McpHubExposedToolDto {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}

export interface McpHubSearchMatchDto {
  name: string;
  serverId: string;
  score: number;
  matchedTokens: string[];
  description: string | null;
}

export interface McpHubSearchPreviewDto {
  query: string;
  totalIndexed: number;
  matches: McpHubSearchMatchDto[];
  nearestSuggestion: string | null;
}

export interface McpHubClientConfig {
  mcpServers: Record<
    string,
    {
      transport: 'streamable-http' | string;
      url: string;
      headers: { Authorization: string };
    }
  >;
}

export interface McpHubToolsPreviewResponse {
  profile: McpHubProfileViewDto;
  progressiveMode: boolean;
  progressiveDiscoveryThreshold: number;
  totalCandidateServers: number;
  matchedEnabledServers: number;
  totalUpstreamTools: number;
  filteredByDenyGlob: number;
  filteredByAllowGlob: number;
  filteredByReadOnly: number;
  projectedToolCount: number;
  exposedToolCount: number;
  metaToolNames: string[];
  tools: McpHubProjectedToolDto[];
  exposedTools: McpHubExposedToolDto[];
  endpointUrl: string;
  clientConfigSnippet: string;
  clientConfig?: McpHubClientConfig;
  searchPreview?: McpHubSearchPreviewDto;
}

function truncateText(text: string | null | undefined, maxLen: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '-';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatProfileStatus(enabled: boolean): string {
  return enabled ? chalk.green('enabled') : chalk.gray('disabled');
}

function formatDiscoveryMode(
  progressiveMode: boolean,
  threshold: number,
): string {
  return progressiveMode
    ? chalk.magenta(`BM25 (>=${threshold})`)
    : chalk.cyan(`direct (<${threshold})`);
}

/**
 * Format the copyable Streamable-HTTP MCP client config snippet for display.
 * Preserves `<YOUR_ACF_TOKEN>` placeholder while ensuring no embedded URL
 * credentials leak to terminal output.
 */
export function resolveClientConfigSnippet(
  preview: Pick<McpHubToolsPreviewResponse, 'clientConfigSnippet' | 'clientConfig' | 'endpointUrl' | 'profile'>,
): string {
  if (
    typeof preview.clientConfigSnippet === 'string' &&
    preview.clientConfigSnippet.trim().length > 0
  ) {
    return redactUrlUserInfo(preview.clientConfigSnippet.trim());
  }
  if (preview.clientConfig && typeof preview.clientConfig === 'object') {
    return redactUrlUserInfo(JSON.stringify(preview.clientConfig, null, 2));
  }
  const slug = preview.profile?.slug || 'default';
  const endpointUrl = redactUrlUserInfo(preview.endpointUrl || preview.profile?.endpointUrl || '');
  return JSON.stringify(
    {
      mcpServers: {
        [`acf-${slug}`]: {
          transport: 'streamable-http',
          url: endpointUrl,
          headers: {
            Authorization: 'Bearer <YOUR_ACF_TOKEN>',
          },
        },
      },
    },
    null,
    2,
  );
}

export function mcpHubCommand(): Command {
  const cmd = new Command('mcp-hub').description(
    'Inspect Enterprise MCP Hub virtual profiles, projected tools, BM25 progressive discovery, and Streamable-HTTP client configs',
  );

  // acf mcp-hub list [--project <projectId>] [--enabled] [--disabled] [--json]
  cmd
    .command('list')
    .description('List Enterprise MCP Hub profiles with tool projection and progressive discovery status')
    .option('--project <projectId>', 'Filter profiles by project UUID')
    .option('--enabled', 'Show only enabled profiles')
    .option('--disabled', 'Show only disabled profiles')
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        project?: string;
        enabled?: boolean;
        disabled?: boolean;
        json?: boolean;
      }) => {
        if (opts.enabled && opts.disabled) {
          emitUsageError('--enabled and --disabled cannot be combined');
        }
        const projectId = opts.project?.trim();
        if (opts.project !== undefined && !projectId) {
          emitUsageError('--project cannot be blank');
        }

        const spinner = opts.json
          ? undefined
          : ora('Fetching MCP Hub profiles…').start();
        try {
          const query: Record<string, string | number | boolean | undefined> = {};
          if (opts.enabled) query.enabled = true;
          if (opts.disabled) query.enabled = false;
          if (projectId) query.projectId = projectId;

          const raw =
            Object.keys(query).length > 0
              ? await get<McpHubProfileListResponse | McpHubProfileViewDto[]>(
                  '/mcp-hub/profiles',
                  query,
                )
              : await get<McpHubProfileListResponse | McpHubProfileViewDto[]>(
                  '/mcp-hub/profiles',
                );
          spinner?.stop();

          const items = Array.isArray(raw)
            ? raw
            : Array.isArray(raw?.items)
              ? raw.items
              : [];
          const total = Array.isArray(raw)
            ? raw.length
            : typeof raw?.total === 'number'
              ? raw.total
              : items.length;

          if (opts.json) {
            console.log(JSON.stringify({ items, total }));
            return;
          }

          if (items.length === 0) {
            console.log(chalk.gray('No MCP Hub profiles found.'));
            return;
          }

          const table = new Table({
            head: [
              'Slug',
              'Name',
              'Status',
              'Servers',
              'Tools (Proj/Exp)',
              'Discovery',
              'Policy',
              'RPM',
            ],
            style: { head: ['cyan'] },
          });
          for (const profile of items) {
            const threshold =
              typeof profile.progressiveDiscoveryThreshold === 'number'
                ? profile.progressiveDiscoveryThreshold
                : 0;
            table.push([
              profile.slug,
              truncateText(redactCredentialText(profile.name || '-'), 28),
              formatProfileStatus(Boolean(profile.enabled)),
              String(profile.matchedServerCount ?? 0),
              `${profile.projectedToolCount ?? 0}/${profile.exposedToolCount ?? 0}`,
              formatDiscoveryMode(Boolean(profile.progressiveMode), threshold),
              profile.readOnlyOnly ? chalk.yellow('read-only') : chalk.gray('read/write'),
              String(profile.rpmLimit ?? '-'),
            ]);
          }
          console.log(table.toString());
          console.log(
            chalk.gray(
              `Showing ${items.length} of ${total} MCP Hub profile(s)  ·  Next: acf mcp-hub inspect <slug>`,
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to list MCP Hub profiles', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  // acf mcp-hub inspect <slug> [-q, --query <text>] [--json]
  cmd
    .command('inspect <slug>')
    .description(
      'Inspect projected tools, progressive BM25 discovery mode, and Streamable-HTTP client config for a profile',
    )
    .option(
      '-q, --query <text>',
      'Run an optional Okapi BM25 tool search preview against this profile',
    )
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (slug: string, opts: { query?: string; json?: boolean }) => {
      const searchQuery = opts.query?.trim();
      if (opts.query !== undefined && !searchQuery) {
        emitUsageError('--query cannot be blank');
      }

      const spinner = opts.json
        ? undefined
        : ora(`Inspecting MCP Hub profile "${slug}"…`).start();
      try {
        const encodedSlug = encodePathParam(slug, 'profileSlug');
        const path = `/mcp-hub/profiles/${encodedSlug}/tools-preview`;
        const preview = searchQuery
          ? await get<McpHubToolsPreviewResponse>(path, { q: searchQuery })
          : await get<McpHubToolsPreviewResponse>(path);
        spinner?.stop();

        if (opts.json) {
          console.log(JSON.stringify(preview));
          return;
        }

        const profile = preview.profile;
        const endpoint = redactUrlUserInfo(
          preview.endpointUrl || profile?.endpointUrl || '-',
        );
        const threshold =
          preview.progressiveDiscoveryThreshold ??
          profile?.progressiveDiscoveryThreshold ??
          0;

        console.log(
          `${chalk.bold(redactCredentialText(profile?.name || slug))}  ${chalk.cyan(`(${profile?.slug || slug})`)}  ${formatProfileStatus(Boolean(profile?.enabled))}`,
        );
        if (profile?.description) {
          console.log(chalk.gray(`  Description : ${redactCredentialText(profile.description)}`));
        }
        console.log(
          chalk.gray(
            `  Endpoint    : ${endpoint}\n` +
              `  Policy      : ${profile?.readOnlyOnly ? 'read-only only' : 'read/write'}  ·  RPM Limit: ${profile?.rpmLimit ?? '-'}\n` +
              `  Servers     : ${preview.matchedEnabledServers ?? 0} enabled / ${preview.totalCandidateServers ?? 0} candidate\n` +
              `  Projection  : ${preview.projectedToolCount ?? 0} projected / ${preview.exposedToolCount ?? 0} exposed (from ${preview.totalUpstreamTools ?? 0} upstream; filtered: deny=${preview.filteredByDenyGlob ?? 0}, allow=${preview.filteredByAllowGlob ?? 0}, readOnly=${preview.filteredByReadOnly ?? 0})`,
          ),
        );

        console.log('');
        console.log(chalk.bold('Progressive BM25 Discovery'));
        if (preview.progressiveMode) {
          const metaTools =
            Array.isArray(preview.metaToolNames) && preview.metaToolNames.length > 0
              ? preview.metaToolNames.join(', ')
              : 'search_hub_tools, call_hub_tool';
          console.log(
            `  Mode        : ${chalk.magenta('ACTIVE (Okapi BM25)')} — projected (${preview.projectedToolCount ?? 0}) >= threshold (${threshold})`,
          );
          console.log(
            `  Meta-Tools  : ${chalk.cyan(metaTools)} (${preview.exposedToolCount ?? 0} exposed to client)`,
          );
        } else {
          console.log(
            `  Mode        : ${chalk.cyan('DIRECT')} — projected (${preview.projectedToolCount ?? 0}) < threshold (${threshold}); all projected tools exposed directly`,
          );
        }

        if (preview.searchPreview) {
          const sp = preview.searchPreview;
          console.log('');
          console.log(
            chalk.bold(
              `BM25 Search Preview ("${redactCredentialText(sp.query)}", indexed=${sp.totalIndexed ?? 0})`,
            ),
          );
          if (Array.isArray(sp.matches) && sp.matches.length > 0) {
            const sTable = new Table({
              head: ['Tool', 'Score', 'Matched Tokens', 'Description'],
              style: { head: ['cyan'] },
            });
            for (const match of sp.matches) {
              sTable.push([
                match.name,
                typeof match.score === 'number' ? match.score.toFixed(3) : '-',
                Array.isArray(match.matchedTokens) && match.matchedTokens.length > 0
                  ? match.matchedTokens.join(', ')
                  : '-',
                truncateText(redactCredentialText(match.description ?? ''), 44),
              ]);
            }
            console.log(sTable.toString());
          } else {
            const hint = sp.nearestSuggestion
              ? ` (nearest suggestion: ${sp.nearestSuggestion})`
              : '';
            console.log(chalk.gray(`  No BM25 matches found.${hint}`));
          }
        }

        const tools = Array.isArray(preview.tools) ? preview.tools : [];
        console.log('');
        console.log(chalk.bold(`Projected Tools (${tools.length})`));
        if (tools.length > 0) {
          const tTable = new Table({
            head: ['Namespaced Tool', 'Server', 'Read-Only', 'Source', 'Description'],
            style: { head: ['cyan'] },
          });
          for (const tool of tools) {
            tTable.push([
              tool.namespacedName || tool.toolName,
              tool.serverName || tool.serverSlug || tool.serverId || '-',
              tool.readOnly ? chalk.green('yes') : chalk.yellow('no'),
              String(tool.readOnlySource ?? 'none'),
              truncateText(redactCredentialText(tool.description ?? ''), 46),
            ]);
          }
          console.log(tTable.toString());
        } else {
          console.log(chalk.gray('  No projected tools matched this profile.'));
        }

        const snippet = resolveClientConfigSnippet(preview);
        console.log('');
        console.log(chalk.bold('Streamable-HTTP Client Config'));
        console.log(snippet);
      } catch (e: unknown) {
        emitError(`Failed to inspect MCP Hub profile "${slug}"`, e, {
          spinner,
          json: opts.json,
        });
      }
    });

  return cmd;
}
