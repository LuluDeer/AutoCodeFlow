import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam, pageOption } from '../args.js';
import { emitError, emitUsageError, statusColor, UsageError } from '../ui.js';

// Field names aligned with the Sop entity
// (apps/admin-api/src/modules/sop/entities/sop.entity.ts);
// sop.service.list returns `{ items, total }`.
interface Sop {
  id: string;
  slug: string;
  title: string;
  currentVersion?: string | null;
  status: string;
  applicationId?: string | null;
  frontMatterJson?: Record<string, unknown> | null;
  frontMatterYaml?: string | null;
  bodyMarkdown?: string | null;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface SopValidationError {
  code: string;
  message: string;
  line?: number;
}

export interface SopValidationWarning {
  code: string;
  message: string;
}

export interface SopValidateParsedMeta {
  target: {
    application?: string;
    runtime?: string;
    manifestEntry?: string;
  } | null;
  capabilities: string[];
  acceptanceCount: number;
  allowedDomains: string[];
  maxDurationSec: number | null;
  clarification: {
    owner?: string;
    maxRounds?: number;
  } | null;
  scanSummary: string;
  scannedLines: number;
}

export interface ValidateSopResponse {
  valid: boolean;
  contentHash: string | null;
  matchesRemoteHash?: boolean;
  errors: SopValidationError[];
  warnings: SopValidationWarning[];
  parsedMeta: SopValidateParsedMeta | null;
}

const MAX_SLUG_LEN = 128;
const MAX_HASH_LEN = 128;
const MAX_VALIDATE_FILE_BYTES = 5 * 1024 * 1024;
const YAML_RESERVED_RE =
  /^(?:true|false|null|yes|no|on|off|~|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+|\.inf|-\.inf|\.nan)$/i;
const YAML_UNSAFE_CHARS_RE = /[:#{}[\],&*!|>'"%@`?\\]|[\r\n\t]/;
const YAML_SAFE_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function formatYamlKey(key: string): string {
  return YAML_SAFE_KEY_RE.test(key) && !YAML_RESERVED_RE.test(key)
    ? key
    : JSON.stringify(key);
}

function formatYamlScalar(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : JSON.stringify(String(value));
  }
  const s = String(value);
  if (
    s.length === 0 ||
    s !== s.trim() ||
    s.startsWith('-') ||
    YAML_RESERVED_RE.test(s) ||
    YAML_UNSAFE_CHARS_RE.test(s)
  ) {
    return JSON.stringify(s);
  }
  return s;
}

function serializeYamlValue(value: unknown, indent: string): string[] {
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${indent}[]`];
    const lines: string[] = [];
    for (const item of value) {
      if (isPlainObject(item)) {
        const entries = Object.entries(item).filter(([, v]) => v !== undefined);
        if (entries.length === 0) {
          lines.push(`${indent}- {}`);
          continue;
        }
        entries.forEach(([k, v], idx) => {
          const prefix = idx === 0 ? `${indent}- ` : `${indent}  `;
          const keyStr = formatYamlKey(k);
          if (Array.isArray(v)) {
            if (v.length === 0) {
              lines.push(`${prefix}${keyStr}: []`);
            } else {
              lines.push(`${prefix}${keyStr}:`);
              lines.push(...serializeYamlValue(v, `${indent}    `));
            }
          } else if (isPlainObject(v)) {
            const subEntries = Object.entries(v).filter(([, sv]) => sv !== undefined);
            if (subEntries.length === 0) {
              lines.push(`${prefix}${keyStr}: {}`);
            } else {
              lines.push(`${prefix}${keyStr}:`);
              lines.push(...serializeYamlValue(v, `${indent}    `));
            }
          } else {
            lines.push(`${prefix}${keyStr}: ${formatYamlScalar(v)}`);
          }
        });
      } else if (Array.isArray(item)) {
        if (item.length === 0) {
          lines.push(`${indent}- []`);
        } else {
          lines.push(`${indent}-`);
          lines.push(...serializeYamlValue(item, `${indent}  `));
        }
      } else {
        lines.push(`${indent}- ${formatYamlScalar(item)}`);
      }
    }
    return lines;
  }

  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return [`${indent}{}`];
    const lines: string[] = [];
    for (const [k, v] of entries) {
      const keyStr = formatYamlKey(k);
      if (Array.isArray(v)) {
        if (v.length === 0) {
          lines.push(`${indent}${keyStr}: []`);
        } else {
          lines.push(`${indent}${keyStr}:`);
          lines.push(...serializeYamlValue(v, `${indent}  `));
        }
      } else if (isPlainObject(v)) {
        const subEntries = Object.entries(v).filter(([, sv]) => sv !== undefined);
        if (subEntries.length === 0) {
          lines.push(`${indent}${keyStr}: {}`);
        } else {
          lines.push(`${indent}${keyStr}:`);
          lines.push(...serializeYamlValue(v, `${indent}  `));
        }
      } else {
        lines.push(`${indent}${keyStr}: ${formatYamlScalar(v)}`);
      }
    }
    return lines;
  }

  return [`${indent}${formatYamlScalar(value)}`];
}

/**
 * Serialize a pulled SOP (`GET /sop/by-slug/:slug`) into declarative Markdown
 * with YAML front-matter so `acf sop pull <slug> && acf sop validate <slug>.sop.md`
 * round-trips with exact body preservation.
 */
export function renderDeclarativeSopMarkdown(sop: Pick<Sop, 'frontMatterYaml' | 'frontMatterJson' | 'bodyMarkdown'>): {
  content: string;
  hasFrontMatter: boolean;
} {
  const body = typeof sop.bodyMarkdown === 'string' ? sop.bodyMarkdown : '';

  if (typeof sop.frontMatterYaml === 'string' && sop.frontMatterYaml.trim().length > 0) {
    const fm = sop.frontMatterYaml.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
    return {
      content: `---\n${fm}\n---\n${body}`,
      hasFrontMatter: true,
    };
  }

  if (isPlainObject(sop.frontMatterJson)) {
    const entries = Object.entries(sop.frontMatterJson).filter(([, v]) => v !== undefined);
    if (entries.length > 0) {
      const fm = serializeYamlValue(sop.frontMatterJson, '').join('\n');
      return {
        content: `---\n${fm}\n---\n${body}`,
        hasFrontMatter: true,
      };
    }
  }

  return {
    content: body,
    hasFrontMatter: false,
  };
}

async function readValidatedSopFile(file: string): Promise<string> {
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(file);
  } catch (err: unknown) {
    emitUsageError(
      `Cannot read SOP file "${file}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!stat.isFile()) {
    emitUsageError(`SOP file "${file}" must be a regular file`);
  }
  if (stat.size > MAX_VALIDATE_FILE_BYTES) {
    emitUsageError(
      `SOP file "${file}" exceeds maximum size of 5 MB (${stat.size} bytes > ${MAX_VALIDATE_FILE_BYTES} bytes)`,
    );
  }
  try {
    return await fs.readFile(file, 'utf-8');
  } catch (err: unknown) {
    emitUsageError(
      `Cannot read SOP file "${file}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function sopCommand(): Command {
  const cmd = new Command('sop').description('Inspect, validate, and sync declarative SOP definitions');

  // acf sop list
  cmd.command('list')
    .description('List SOP definitions (newest update first)')
    .option('--status <status>', 'Filter by SOP status (draft | published | deprecated)')
    .option('-p, --page <n>', 'Page number', pageOption('--page'), 1)
    .option('-n, --page-size <n>', 'Page size (max 100)', pageOption('--page-size'), 20)
    // --json 补面（本轮 UX 统一）：对齐 audit list 的信封直出口径
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(async (opts: { status?: string; page: number; pageSize: number; json?: boolean }) => {
      const spinner = ora('Fetching SOPs…').start();
      try {
        const data = await get<{ items: Sop[]; total: number }>('/sop', {
          page: opts.page,
          pageSize: opts.pageSize,
          status: opts.status,
        });
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(data));
          return;
        }
        const items = data.items ?? [];
        const table = new Table({
          head: ['Title', 'Slug', 'Status', 'Version', 'Updated'],
          colWidths: [32, 24, 12, 12, 24],
          style: { head: ['cyan'] },
        });
        for (const s of items) {
          table.push([
            s.title,
            s.slug,
            statusColor('sop', s.status)(s.status),
            s.currentVersion ?? '-',
            s.updatedAt ? new Date(s.updatedAt).toLocaleString() : '-',
          ]);
        }
        console.log(table.toString());
        console.log(chalk.gray(`Total: ${data.total ?? items.length}  page ${opts.page}`));
      } catch (e: unknown) {
        emitError('Failed to list SOPs', e, { spinner });
      }
    });

  // acf sop show <id>
  cmd.command('show <sopId>')
    .description('Show one SOP: status, current version and markdown body')
    // --json 补面（本轮 UX 统一）：单对象形态 → pretty JSON
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(async (sopId: string, opts: { json?: boolean }) => {
      const spinner = ora('Fetching SOP…').start();
      try {
        const encodedSopId = encodePathParam(sopId, 'sopId');
        const s = await get<Sop>(`/sop/${encodedSopId}`);
        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(s, null, 2));
          return;
        }
        console.log(chalk.bold(s.title));
        console.log(chalk.gray(`slug: ${s.slug}  status: ${s.status}  version: ${s.currentVersion ?? '-'}  updated: ${s.updatedAt ?? '-'}`));
        if (s.bodyMarkdown) {
          console.log('');
          console.log(s.bodyMarkdown);
        } else {
          console.log(chalk.gray('(no body — the SOP has no published version yet)'));
        }
      } catch (e: unknown) {
        emitError('Failed to show SOP', e, { spinner });
      }
    });

  // acf sop validate <file> [--slug <slug>] [--expected-hash <sha256>] [--json]
  cmd.command('validate <file>')
    .description(
      'Dry-run validate a local declarative SOP Markdown file via POST /sop/validate (CI gate: exits 1 when invalid)',
    )
    .option('--slug <slug>', 'Optional SOP slug to compare contentHash against remote state (read-only)')
    .option(
      '--expected-hash <sha256>',
      'Optional expected SHA-256 contentHash for GitOps drift / optimistic concurrency check',
    )
    .option('--json', 'Emit raw JSON validation report (CI-consumable, no table)')
    .action(
      async (
        file: string,
        opts: { slug?: string; expectedHash?: string; json?: boolean },
      ) => {
        let slug: string | undefined;
        if (opts.slug !== undefined) {
          const trimmed = opts.slug.trim();
          if (!trimmed) emitUsageError('--slug cannot be blank');
          if (trimmed.length > MAX_SLUG_LEN) {
            emitUsageError(`--slug exceeds maximum length of ${MAX_SLUG_LEN} characters`);
          }
          slug = trimmed;
        }

        let expectedHash: string | undefined;
        if (opts.expectedHash !== undefined) {
          const trimmed = opts.expectedHash.trim();
          if (!trimmed) emitUsageError('--expected-hash cannot be blank');
          if (trimmed.length > MAX_HASH_LEN) {
            emitUsageError(`--expected-hash exceeds maximum length of ${MAX_HASH_LEN} characters`);
          }
          expectedHash = trimmed;
        }

        const markdownContent = await readValidatedSopFile(file);

        const body: {
          markdownContent: string;
          slug?: string;
          expectedHash?: string;
        } = { markdownContent };
        if (slug !== undefined) body.slug = slug;
        if (expectedHash !== undefined) body.expectedHash = expectedHash;

        const spinner = ora(`Validating SOP file ${file}…`).start();
        try {
          const result = await post<ValidateSopResponse>('/sop/validate', body);
          spinner.stop();

          if (opts.json) {
            console.log(JSON.stringify(result));
            process.exitCode = result.valid ? 0 : 1;
            return;
          }

          const badge = result.valid
            ? chalk.bold(chalk.green('VALID'))
            : chalk.bold(chalk.red('INVALID'));
          console.log(`${chalk.bold('SOP Validation:')} ${badge} ${chalk.gray(`(${file})`)}`);
          console.log(
            chalk.gray(`  Content Hash : ${result.contentHash ?? '-'}`),
          );
          if (result.matchesRemoteHash !== undefined) {
            console.log(
              `  Remote Match : ${result.matchesRemoteHash ? chalk.green('yes') : chalk.yellow('no')}`,
            );
          }
          if (result.parsedMeta) {
            const meta = result.parsedMeta;
            const caps = meta.capabilities?.length ? meta.capabilities.join(', ') : '-';
            const domains = meta.allowedDomains?.length ? meta.allowedDomains.join(', ') : '-';
            console.log(
              chalk.gray(
                `  Metadata     : capabilities=[${caps}]  acceptance=${meta.acceptanceCount}  domains=[${domains}]`,
              ),
            );
            console.log(
              chalk.gray(
                `  Body Scan    : ${meta.scanSummary || '-'} (${meta.scannedLines} lines)`,
              ),
            );
          }

          const errors = result.errors ?? [];
          if (errors.length > 0) {
            console.log('');
            console.log(chalk.bold(chalk.red(`Errors (${errors.length})`)));
            const errTable = new Table({
              head: ['Line', 'Code', 'Message'],
              style: { head: ['cyan'] },
            });
            for (const err of errors) {
              errTable.push([
                err.line !== undefined ? String(err.line) : '-',
                chalk.red(err.code),
                err.message,
              ]);
            }
            console.log(errTable.toString());
          }

          const warnings = result.warnings ?? [];
          if (warnings.length > 0) {
            console.log('');
            console.log(chalk.bold(chalk.yellow(`Warnings (${warnings.length})`)));
            const warnTable = new Table({
              head: ['Code', 'Message'],
              style: { head: ['cyan'] },
            });
            for (const w of warnings) {
              warnTable.push([chalk.yellow(w.code), w.message]);
            }
            console.log(warnTable.toString());
          }

          process.exitCode = result.valid ? 0 : 1;
        } catch (e: unknown) {
          emitError('Failed to validate SOP', e, { spinner, json: opts.json });
        }
      },
    );

  // acf sop pull <slug> [-o <file>] [--json]
  cmd.command('pull <slug>')
    .description(
      'Pull a declarative SOP by slug (GET /sop/by-slug/:slug) and write <slug>.sop.md locally',
    )
    .option('-o, --output <file>', 'Destination file path (default: <slug>.sop.md)')
    .option('--json', 'Emit raw JSON summary (CI-consumable)')
    .action(async (rawSlug: string, opts: { output?: string; json?: boolean }) => {
      const slug = rawSlug.trim();
      if (!slug) {
        emitUsageError('SOP slug cannot be blank');
      }
      if (slug.includes('/') || slug.includes('\\') || slug.includes('..')) {
        emitUsageError(`Invalid SOP slug "${slug}" — path separators and ".." are not allowed`);
      }

      const outPath = opts.output?.trim() || `${slug}.sop.md`;
      const spinner = ora(`Pulling SOP "${slug}"…`).start();
      try {
        const encodedSlug = encodePathParam(slug, 'slug');
        const s = await get<Sop>(`/sop/by-slug/${encodedSlug}`);
        const { content, hasFrontMatter } = renderDeclarativeSopMarkdown(s);

        try {
          await fs.writeFile(outPath, content, 'utf-8');
        } catch (err: unknown) {
          throw new UsageError(
            `Cannot write SOP file "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        const bytes = Buffer.byteLength(content, 'utf-8');
        if (opts.json) {
          spinner.stop();
          console.log(
            JSON.stringify({
              ok: true,
              id: s.id,
              slug: s.slug,
              title: s.title,
              status: s.status,
              currentVersion: s.currentVersion ?? null,
              output: outPath,
              bytes,
              hasFrontMatter,
            }),
          );
          return;
        }

        spinner.succeed(`Pulled SOP "${s.slug}" to ${outPath}`);
        console.log(
          chalk.gray(
            `  title: ${s.title}  status: ${s.status}  version: ${s.currentVersion ?? '-'}  bytes: ${bytes}`,
          ),
        );
        if (!s.bodyMarkdown) {
          console.log(chalk.yellow('  ⚠ SOP currently has an empty markdown body.'));
        }
      } catch (e: unknown) {
        emitError('Failed to pull SOP', e, { spinner, json: opts.json });
      }
    });

  return cmd;
}
