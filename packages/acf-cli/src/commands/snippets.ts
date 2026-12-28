/**
 * `acf snippets` — enterprise prompt snippet / parameterized playbook library.
 *
 * Routes:
 *   GET  /prompt-snippets
 *   POST /prompt-snippets/:id/render
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam, pageOption } from '../args.js';
import { emitError } from '../ui.js';

export type SnippetQueryScope = 'all' | 'private' | 'team';

const QUERY_SCOPES = ['all', 'private', 'team'] as const;

export interface PromptSnippetVariable {
  name: string;
  label?: string;
  defaultValue?: string;
  required?: boolean;
  placeholder?: string;
}

export interface PromptSnippetItem {
  id: string;
  ownerUserId: number;
  scope: 'private' | 'team';
  title: string;
  description: string | null;
  content: string;
  variables: PromptSnippetVariable[];
  category: string;
  tags: string[];
  employeeId: string | null;
  slashCommand: string | null;
  usageCount: number;
  isPinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PromptSnippetListResponse {
  items: PromptSnippetItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface RenderSnippetResponse {
  rendered: string;
  missingRequired: string[];
}

function parseSnippetScope(raw: string): SnippetQueryScope {
  const normalized = raw.trim().toLowerCase();
  if (!(QUERY_SCOPES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--scope must be one of: ${QUERY_SCOPES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as SnippetQueryScope;
}

export function collectSnippetVar(
  raw: string,
  previous: Record<string, string>,
): Record<string, string> {
  const eqIdx = raw.indexOf('=');
  if (eqIdx <= 0) {
    throw new InvalidArgumentError(
      `--var must be in key=value format (got "${raw}")`,
    );
  }
  const key = raw.slice(0, eqIdx).trim();
  const value = raw.slice(eqIdx + 1);
  if (!key) {
    throw new InvalidArgumentError(
      `--var key cannot be blank (got "${raw}")`,
    );
  }
  return { ...previous, [key]: value };
}

function formatVars(vars: PromptSnippetVariable[] | undefined): string {
  if (!Array.isArray(vars) || vars.length === 0) return '-';
  return vars.map((v) => (v.required ? `${v.name}*` : v.name)).join(', ');
}

export function snippetsCommand(): Command {
  const cmd = new Command('snippets').description(
    'Browse and render reusable prompt snippets and parameterized playbooks',
  );

  // acf snippets list [--scope all|private|team] [-q <query>]
  cmd
    .command('list')
    .description('List visible prompt snippets (private + team shared; pinned first)')
    .option(
      '--scope <scope>',
      'Visibility scope filter: all | private | team (default: all)',
      parseSnippetScope,
      'all',
    )
    .option('-q, --query <text>', 'Search by title, description, content, slash command, or tag')
    .option('--category <category>', 'Filter by exact category name')
    .option('--slash <command>', 'Filter by slash command prefix (e.g. /weekly or weekly)')
    .option('-p, --page <n>', 'Page number', pageOption('--page'), 1)
    .option('-n, --page-size <n>', 'Page size (max 100)', pageOption('--page-size'), 20)
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(
      async (opts: {
        scope: SnippetQueryScope;
        query?: string;
        category?: string;
        slash?: string;
        page: number;
        pageSize: number;
        json?: boolean;
      }) => {
        const spinner = ora('Fetching prompt snippets…').start();
        try {
          const data = await get<PromptSnippetListResponse>('/prompt-snippets', {
            scope: opts.scope,
            q: opts.query,
            category: opts.category,
            slash: opts.slash,
            page: opts.page,
            pageSize: opts.pageSize,
          });
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(data));
            return;
          }

          const items = data.items ?? [];
          if (items.length === 0) {
            console.log(chalk.gray('No prompt snippets found.'));
            return;
          }

          const table = new Table({
            head: ['ID', 'Scope', 'Slash', 'Title', 'Variables', 'Uses', 'Category'],
            style: { head: ['cyan'] },
          });
          for (const item of items) {
            const titleText = item.isPinned ? `★ ${item.title}` : item.title;
            const scopeLabel =
              item.scope === 'team' ? chalk.cyan('team') : chalk.gray('private');
            table.push([
              item.id,
              scopeLabel,
              item.slashCommand ?? '-',
              titleText,
              formatVars(item.variables),
              String(item.usageCount ?? 0),
              item.category || 'general',
            ]);
          }
          console.log(table.toString());
          console.log(
            chalk.gray(
              `Total: ${data.total ?? items.length}  page ${data.page ?? opts.page}  (* = required variable)`,
            ),
          );
        } catch (e: unknown) {
          emitError('Failed to list prompt snippets', e, { spinner });
        }
      },
    );

  // acf snippets render <id> [--var key=val ...]
  cmd
    .command('render <id>')
    .description(
      'Render a prompt snippet with variable values (prints rendered prompt to stdout; repeatable --var key=val)',
    )
    .option(
      '--var <key=val>',
      'Template variable assignment (repeatable, e.g. --var env=prod --var service=api)',
      collectSnippetVar,
      {} as Record<string, string>,
    )
    .option('--json', 'Emit raw JSON { rendered, missingRequired } (CI-consumable)')
    .action(
      async (
        id: string,
        opts: { var: Record<string, string>; json?: boolean },
      ) => {
        const spinner = ora(`Rendering snippet ${id}…`).start();
        try {
          const encodedId = encodePathParam(id, 'id');
          const result = await post<RenderSnippetResponse>(
            `/prompt-snippets/${encodedId}/render`,
            { values: opts.var ?? {} },
          );
          spinner.stop();
          if (opts.json) {
            console.log(JSON.stringify(result));
            return;
          }
          const rendered = result.rendered ?? '';
          process.stdout.write(rendered);
          if (rendered.length > 0 && !rendered.endsWith('\n')) {
            process.stdout.write('\n');
          }
          if (Array.isArray(result.missingRequired) && result.missingRequired.length > 0) {
            process.stderr.write(
              chalk.yellow(
                `⚠ Missing required variable(s): ${result.missingRequired.join(', ')}\n`,
              ),
            );
          }
        } catch (e: unknown) {
          emitError('Failed to render prompt snippet', e, { spinner });
        }
      },
    );

  return cmd;
}
