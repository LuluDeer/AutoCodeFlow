// ALLOW: Wave 44–58 功能与测试集中本文件（orchestrationCommand@L276 函数体 326 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * `acf orch` — multi-employee orchestration graph & run CLI.
 *
 * Routes:
 *   GET  /orchestration-graphs
 *   GET  /orchestration-graphs/:id/export
 *   POST /orchestration-graphs/validate
 *   GET  /orchestration-runs/:id
 */
import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { get, post } from '../client.js';
import { encodePathParam, pageOption } from '../args.js';
import { emitError, emitUsageError, UsageError } from '../ui.js';

export interface OrchestrationGraphListItem {
  id: string;
  name: string;
  version: number;
  status: string;
  dedupeKey: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface OrchestrationGraphPage {
  data?: OrchestrationGraphListItem[];
  items?: OrchestrationGraphListItem[];
  total: number;
  page?: number;
  pageSize?: number;
}

export interface ExportedGraphMeta {
  id: string;
  name: string;
  version: number;
  ownerEmployeeId: string;
  status: string;
  dedupeKey: string;
  spec: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
}

export interface ExportedGraphNode {
  nodeKey: string;
  nodeType: string;
  joinPolicy: string | null;
  config: Record<string, unknown>;
  slaMs: number | null;
  maxAttempts: number;
}

export interface ExportedGraphEdge {
  fromNodeKey: string;
  toNodeKey: string;
  branchKey: string | null;
  condition: Record<string, unknown>;
  inputMapping: Record<string, unknown>;
}

export interface OrchestrationGraphExport {
  schemaVersion: string;
  exportedAt: string;
  graph: ExportedGraphMeta;
  nodes: ExportedGraphNode[];
  edges: ExportedGraphEdge[];
}

export interface GraphValidationIssue {
  code: string;
  path: string;
  message: string;
}

export interface GraphValidationSummary {
  nodeCount: number;
  edgeCount: number;
  rootNodeKeys: string[];
  topologicalOrder: string[];
  hasCycle: boolean;
}

export interface ValidateOrchestrationGraphResult {
  valid: boolean;
  errors: GraphValidationIssue[];
  warnings: GraphValidationIssue[];
  summary: GraphValidationSummary;
}

export interface OrchestrationNodeRun {
  id: string;
  runId: string;
  nodeId: string;
  state: string;
  attempt: number;
  joinPolicy: string | null;
  assignedEmployeeId: string | null;
  assignedCloneId: string | null;
  ownerUserId: number | null;
  checkpointSeq: number;
  slaAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface OrchestrationWaitingNode {
  nodeRunId: string;
  nodeId: string;
  waitingOnKind: string;
  since: string | null;
  slaAt: string | null;
  overdue: boolean;
}

export interface OrchestrationRunWaitingOn extends OrchestrationWaitingNode {
  waitingNodeCount: number;
}

export interface OrchestrationRun {
  id: string;
  graphId: string;
  graphVersion: number;
  rootWorkItemId: string;
  traceId: string;
  state: string;
  idempotencyKey: string;
  contextSnapshot?: Record<string, unknown>;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  nodeRuns?: OrchestrationNodeRun[];
  waitingOn?: OrchestrationRunWaitingOn | null;
  waitingNodes?: OrchestrationWaitingNode[];
}

export interface ValidateOrchestrationGraphPayload {
  name?: string;
  version?: unknown;
  spec?: unknown;
  inputSchema?: unknown;
  nodes: unknown[];
  edges?: unknown[];
}

const MAX_VALIDATE_FILE_BYTES = 5 * 1024 * 1024;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function colorGraphStatus(status: string): string {
  switch (status) {
    case 'active':
    case 'published':
      return chalk.green(status);
    case 'draft':
    case 'paused':
      return chalk.yellow(status);
    case 'archived':
    case 'deprecated':
      return chalk.gray(status);
    default:
      return chalk.gray(status);
  }
}

function colorRunState(state: string): string {
  switch (state) {
    case 'running':
    case 'active':
    case 'claimed':
      return chalk.green(state);
    case 'succeeded':
    case 'completed':
      return chalk.cyan(state);
    case 'created':
    case 'pending':
    case 'paused':
    case 'waiting':
    case 'waiting_approval':
    case 'waiting_join':
    case 'blocked':
      return chalk.yellow(state);
    case 'failed':
    case 'escalated':
    case 'timed_out':
    case 'timeout':
    case 'budget_exceeded':
      return chalk.red(state);
    case 'cancelled':
    case 'aborted':
    case 'skipped':
    default:
      return chalk.gray(state);
  }
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/**
 * Normalize a local JSON object into the exact `ValidateOrchestrationGraphDto`
 * whitelist shape. Supports both flat drafts (`{ name, version, nodes, edges }`)
 * and `acf orch export` envelopes (`{ schemaVersion, exportedAt, graph, nodes, edges }`).
 */
export function normalizeGraphValidatePayload(
  raw: unknown,
): ValidateOrchestrationGraphPayload {
  if (!isPlainObject(raw)) {
    emitUsageError('Orchestration graph JSON must be a top-level JSON object');
  }

  const graphMeta = isPlainObject(raw['graph']) ? raw['graph'] : undefined;
  const nodes = raw['nodes'];
  if (!Array.isArray(nodes)) {
    emitUsageError('Orchestration graph JSON must contain a "nodes" array');
  }

  const payload: ValidateOrchestrationGraphPayload = { nodes };

  const name = raw['name'] ?? graphMeta?.['name'];
  if (typeof name === 'string') payload.name = name;

  const version = raw['version'] ?? graphMeta?.['version'];
  if (version !== undefined) payload.version = version;

  const spec = raw['spec'] ?? graphMeta?.['spec'];
  if (spec !== undefined) payload.spec = spec;

  const inputSchema = raw['inputSchema'] ?? graphMeta?.['inputSchema'];
  if (inputSchema !== undefined) payload.inputSchema = inputSchema;

  if (raw['edges'] !== undefined) {
    if (!Array.isArray(raw['edges'])) {
      emitUsageError('"edges" in orchestration graph JSON must be an array when provided');
    }
    payload.edges = raw['edges'];
  }

  return payload;
}

async function readValidatedGraphFile(file: string): Promise<string> {
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(file);
  } catch (err: unknown) {
    emitUsageError(
      `Cannot read orchestration graph file "${file}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!stat.isFile()) {
    emitUsageError(`Orchestration graph file "${file}" must be a regular file`);
  }
  if (stat.size > MAX_VALIDATE_FILE_BYTES) {
    emitUsageError(
      `Orchestration graph file "${file}" exceeds maximum size of 5 MB (${stat.size} bytes > ${MAX_VALIDATE_FILE_BYTES} bytes)`,
    );
  }
  try {
    return await fs.readFile(file, 'utf-8');
  } catch (err: unknown) {
    emitUsageError(
      `Cannot read orchestration graph file "${file}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export function orchestrationCommand(): Command {
  const cmd = new Command('orch').description(
    'List, export, dry-run validate, and inspect multi-employee orchestration graphs and runs',
  );

  // acf orch list [--json]
  cmd
    .command('list')
    .description('List orchestration graph definitions (newest first)')
    .option('-p, --page <n>', 'Page number', pageOption('--page'), 1)
    .option('-n, --page-size <n>', 'Page size (max 100)', pageOption('--page-size'), 20)
    .option('--json', 'Emit raw JSON (CI-consumable, no table)')
    .action(async (opts: { page: number; pageSize: number; json?: boolean }) => {
      const spinner = ora('Fetching orchestration graphs…').start();
      try {
        const res = await get<OrchestrationGraphPage>('/orchestration-graphs', {
          page: opts.page,
          pageSize: opts.pageSize,
        });
        spinner.stop();

        if (opts.json) {
          console.log(JSON.stringify(res));
          return;
        }

        const items = res.data ?? res.items ?? [];
        if (items.length === 0) {
          console.log(chalk.gray('No orchestration graphs found.'));
          return;
        }

        const table = new Table({
          head: ['ID', 'Name', 'Version', 'Status', 'Dedupe Key', 'Updated'],
          style: { head: ['cyan'] },
        });
        for (const g of items) {
          table.push([
            g.id,
            g.name,
            `v${g.version}`,
            colorGraphStatus(g.status),
            g.dedupeKey || '-',
            formatTimestamp(g.updatedAt ?? g.createdAt),
          ]);
        }
        console.log(table.toString());
        console.log(
          chalk.gray(
            `Total: ${res.total ?? items.length}  page ${res.page ?? opts.page}`,
          ),
        );
      } catch (e: unknown) {
        emitError('Failed to list orchestration graphs', e, {
          spinner,
          json: opts.json,
        });
      }
    });

  // acf orch export <graphId> [-o <file>] [--json]
  cmd
    .command('export <graphId>')
    .description(
      'Export a declarative orchestration graph JSON for GitOps versioning (GET /orchestration-graphs/:id/export)',
    )
    .option('-o, --output <file>', 'Write exported JSON to a local file instead of stdout')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(async (graphId: string, opts: { output?: string; json?: boolean }) => {
      const id = graphId.trim();
      if (!id) {
        emitUsageError('graphId cannot be blank');
      }

      const spinner = ora(`Exporting orchestration graph ${id}…`).start();
      try {
        const encodedId = encodePathParam(id, 'graphId');
        const exported = await get<OrchestrationGraphExport>(
          `/orchestration-graphs/${encodedId}/export`,
        );

        if (opts.output) {
          const outPath = opts.output.trim();
          const serialized = `${JSON.stringify(exported, null, 2)}\n`;
          try {
            await fs.writeFile(outPath, serialized, 'utf-8');
          } catch (err: unknown) {
            throw new UsageError(
              `Cannot write export file "${outPath}": ${err instanceof Error ? err.message : String(err)}`,
            );
          }

          const bytes = Buffer.byteLength(serialized, 'utf-8');
          if (opts.json) {
            spinner.stop();
            console.log(
              JSON.stringify({
                ok: true,
                graphId: exported.graph?.id ?? id,
                name: exported.graph?.name,
                version: exported.graph?.version,
                schemaVersion: exported.schemaVersion,
                nodeCount: exported.nodes?.length ?? 0,
                edgeCount: exported.edges?.length ?? 0,
                output: outPath,
                bytes,
              }),
            );
            return;
          }

          spinner.succeed(
            `Exported orchestration graph "${exported.graph?.name ?? id}" to ${outPath}`,
          );
          console.log(
            chalk.gray(
              `  schemaVersion: ${exported.schemaVersion ?? '-'}  nodes: ${exported.nodes?.length ?? 0}  edges: ${exported.edges?.length ?? 0}  bytes: ${bytes}`,
            ),
          );
          return;
        }

        spinner.stop();
        if (opts.json) {
          console.log(JSON.stringify(exported));
          return;
        }
        console.log(JSON.stringify(exported, null, 2));
      } catch (e: unknown) {
        emitError('Failed to export orchestration graph', e, {
          spinner,
          json: opts.json,
        });
      }
    });

  // acf orch validate <file> [--json]
  cmd
    .command('validate <file>')
    .description(
      'Dry-run validate a local orchestration graph JSON file via POST /orchestration-graphs/validate (CI gate: exits 1 when invalid)',
    )
    .option('--json', 'Emit raw JSON validation report (CI-consumable, no table)')
    .action(async (file: string, opts: { json?: boolean }) => {
      const rawText = await readValidatedGraphFile(file);

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch (err: unknown) {
        emitUsageError(
          `Invalid JSON in "${file}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const payload = normalizeGraphValidatePayload(parsed);
      const spinner = ora(`Validating orchestration graph ${file}…`).start();
      try {
        const result = await post<ValidateOrchestrationGraphResult>(
          '/orchestration-graphs/validate',
          payload,
        );
        spinner.stop();

        if (opts.json) {
          console.log(JSON.stringify(result));
          process.exitCode = result.valid ? 0 : 1;
          return;
        }

        const badge = result.valid
          ? chalk.bold(chalk.green('VALID'))
          : chalk.bold(chalk.red('INVALID'));
        console.log(
          `${chalk.bold('Orchestration Graph Validation:')} ${badge} ${chalk.gray(`(${file})`)}`,
        );

        if (result.summary) {
          const s = result.summary;
          console.log(
            `  Summary    : nodes=${s.nodeCount}  edges=${s.edgeCount}  hasCycle=${s.hasCycle ? chalk.red('yes') : chalk.green('no')}`,
          );
          console.log(
            chalk.gray(
              `  Root Nodes : ${s.rootNodeKeys?.length ? s.rootNodeKeys.join(', ') : '-'}`,
            ),
          );
          if (s.topologicalOrder?.length) {
            console.log(
              chalk.gray(`  Topo Order : ${s.topologicalOrder.join(' → ')}`),
            );
          }
        }

        const errors = result.errors ?? [];
        if (errors.length > 0) {
          console.log('');
          console.log(chalk.bold(chalk.red(`Errors (${errors.length})`)));
          const errTable = new Table({
            head: ['Code', 'Path', 'Message'],
            style: { head: ['cyan'] },
          });
          for (const err of errors) {
            errTable.push([chalk.red(err.code), err.path || '-', err.message]);
          }
          console.log(errTable.toString());
        }

        const warnings = result.warnings ?? [];
        if (warnings.length > 0) {
          console.log('');
          console.log(chalk.bold(chalk.yellow(`Warnings (${warnings.length})`)));
          const warnTable = new Table({
            head: ['Code', 'Path', 'Message'],
            style: { head: ['cyan'] },
          });
          for (const w of warnings) {
            warnTable.push([chalk.yellow(w.code), w.path || '-', w.message]);
          }
          console.log(warnTable.toString());
        }

        process.exitCode = result.valid ? 0 : 1;
      } catch (e: unknown) {
        emitError('Failed to validate orchestration graph', e, {
          spinner,
          json: opts.json,
        });
      }
    });

  // acf orch status <runId> [--json]
  cmd
    .command('status <runId>')
    .description(
      'Inspect an orchestration run status, waiting state, and node runs (GET /orchestration-runs/:id)',
    )
    .option('--json', 'Emit raw JSON run snapshot (CI-consumable, no table)')
    .action(async (runId: string, opts: { json?: boolean }) => {
      const id = runId.trim();
      if (!id) {
        emitUsageError('runId cannot be blank');
      }

      const spinner = ora(`Fetching orchestration run ${id}…`).start();
      try {
        const encodedId = encodePathParam(id, 'runId');
        const run = await get<OrchestrationRun>(
          `/orchestration-runs/${encodedId}`,
        );
        spinner.stop();

        if (opts.json) {
          console.log(JSON.stringify(run));
          return;
        }

        console.log(
          `${chalk.bold('Orchestration Run:')} ${run.id}  ${colorRunState(run.state)}`,
        );
        console.log(
          chalk.gray(
            `  Graph      : ${run.graphId} (v${run.graphVersion})  traceId=${run.traceId || '-'}`,
          ),
        );
        console.log(
          chalk.gray(
            `  Started    : ${formatTimestamp(run.startedAt)}  Finished: ${formatTimestamp(run.finishedAt)}`,
          ),
        );

        if (run.waitingOn) {
          const w = run.waitingOn;
          const overdueTag = w.overdue ? ` ${chalk.bold(chalk.red('[OVERDUE]'))}` : '';
          console.log(
            `  Waiting On : ${chalk.yellow(w.waitingOnKind)} ` +
              chalk.gray(
                `(node=${w.nodeId}, waitingNodes=${w.waitingNodeCount}, since=${formatTimestamp(w.since)}, sla=${formatTimestamp(w.slaAt)})`,
              ) +
              overdueTag,
          );
        }

        const nodeRuns = run.nodeRuns ?? [];
        if (nodeRuns.length > 0) {
          console.log('');
          console.log(chalk.bold(`Node Runs (${nodeRuns.length})`));
          const table = new Table({
            head: [
              'Node Run ID',
              'Node ID',
              'State',
              'Attempt',
              'Employee',
              'Checkpoints',
              'Started',
              'Finished',
            ],
            style: { head: ['cyan'] },
          });
          for (const nr of nodeRuns) {
            table.push([
              nr.id,
              nr.nodeId,
              colorRunState(nr.state),
              String(nr.attempt),
              nr.assignedEmployeeId ?? '-',
              String(nr.checkpointSeq ?? 0),
              formatTimestamp(nr.startedAt),
              formatTimestamp(nr.finishedAt),
            ]);
          }
          console.log(table.toString());
        } else {
          console.log(chalk.gray('\nNo node runs recorded yet.'));
        }
      } catch (e: unknown) {
        emitError('Failed to fetch orchestration run status', e, {
          spinner,
          json: opts.json,
        });
      }
    });

  return cmd;
}
