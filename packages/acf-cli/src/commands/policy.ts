/**
 * Wave 51 — `acf policy explain`: Read-only 7-layer governance policy tracer.
 *
 * Route (verified against apps/admin-api/src/modules/policy-explain/):
 *   POST /governance/policy-explain  (PolicyExplainRequestDto -> PolicyExplainResponseDto)
 */
import { Command, InvalidArgumentError } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { post } from '../client.js';
import { redactCredentialText } from '../redact.js';
import { emitError, emitUsageError } from '../ui.js';

export const POLICY_FILE_MODES = ['read', 'write'] as const;
export type PolicyFileMode = (typeof POLICY_FILE_MODES)[number];

export const POLICY_GUARDRAIL_DIRS = ['input', 'output'] as const;
export type PolicyGuardrailDir = (typeof POLICY_GUARDRAIL_DIRS)[number];

export interface PolicyLayerTraceItem {
  layerKey: string;
  precedence: number;
  layerName: string;
  verdict: string;
  applicable: boolean;
  decided: boolean;
  reason: string;
  matchedRule: string | null;
  evidence?: Record<string, unknown>;
  fixItRoute: string | null;
}

export interface PolicyFixItHint {
  label: string;
  route: string;
  detail: string;
  layerKey?: string;
}

export interface PolicyExplainResponse {
  effectiveVerdict: 'allow' | 'require_approval' | 'deny' | string;
  decidingLayer: string;
  summary: string;
  trace: PolicyLayerTraceItem[];
  fixItHints: PolicyFixItHint[];
  resolvedContext?: Record<string, unknown>;
  evaluatedAt: string;
}

function parseFileMode(raw: string): PolicyFileMode {
  const normalized = raw.trim().toLowerCase();
  if (!(POLICY_FILE_MODES as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--file-mode must be one of: ${POLICY_FILE_MODES.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as PolicyFileMode;
}

function parseGuardrailDir(raw: string): PolicyGuardrailDir {
  const normalized = raw.trim().toLowerCase();
  if (!(POLICY_GUARDRAIL_DIRS as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `--guardrail-dir must be one of: ${POLICY_GUARDRAIL_DIRS.join(' | ')} (got "${raw}")`,
    );
  }
  return normalized as PolicyGuardrailDir;
}

function formatVerdict(verdict: string): string {
  if (verdict === 'allow') return chalk.green(verdict);
  if (verdict === 'require_approval') return chalk.yellow(verdict);
  if (verdict === 'deny') return chalk.red(verdict);
  return chalk.gray(verdict);
}

export function policyCommand(): Command {
  const cmd = new Command('policy').description(
    'Trace and explain multi-layer runtime governance policy decisions (read-only, ADMIN)',
  );

  // acf policy explain [--tool ...] [--command ...] [--path ...] [--host ...] [--employee ...]
  cmd
    .command('explain')
    .description(
      'Evaluate all 7 governance policy layers in strict precedence order to explain why an action is allowed, gated, or denied',
    )
    .option('--tool <name>', 'Tool name to evaluate (built-in agent tool or remote MCP tool, max 120 chars)')
    .option('--command <cmd>', 'Shell command string to evaluate against destructive-command & sandbox rules')
    .option('--path <filePath>', 'File path to evaluate against path-traversal & sandbox allowlists')
    .option('--host <hostOrUrl>', 'Target host or URL to evaluate against sandbox & executor network policy')
    .option('--employee <employeeId>', 'Digital employee ID for approval, tool-permission & sandbox scope')
    .option('--project <projectId>', 'Project ID for kill-switch, sandbox & durable approval scope')
    .option('--session <sessionId>', 'Agent session ID (read-only lookup of session kind/scope/context)')
    .option('--executor <executorId>', 'Executor ID for outbound network policy evaluation')
    .option('--mcp-server <serverId>', 'External MCP server ID for enabled-state & host policy check')
    .option('--file-mode <mode>', 'File access direction: read | write', parseFileMode)
    .option('--capability <capabilityId>', 'Capability ID for sandbox intersection lookup')
    .option('--sample-text <text>', 'Sample text to evaluate against content guardrails (read-only)')
    .option('--guardrail-dir <dir>', 'Guardrail evaluation direction: input | output', parseGuardrailDir)
    .option('--fail-on-deny', 'Exit with code 1 when effectiveVerdict is deny (useful in CI gates)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (opts: {
        tool?: string;
        command?: string;
        path?: string;
        host?: string;
        employee?: string;
        project?: string;
        session?: string;
        executor?: string;
        mcpServer?: string;
        fileMode?: PolicyFileMode;
        capability?: string;
        sampleText?: string;
        guardrailDir?: PolicyGuardrailDir;
        failOnDeny?: boolean;
        json?: boolean;
      }) => {
        const body: Record<string, unknown> = {};
        if (opts.tool !== undefined) body.toolName = opts.tool;
        if (opts.command !== undefined) body.command = opts.command;
        if (opts.path !== undefined) body.filePath = opts.path;
        if (opts.host !== undefined) body.targetHost = opts.host;
        if (opts.employee !== undefined) body.employeeId = opts.employee;
        if (opts.project !== undefined) body.projectId = opts.project;
        if (opts.session !== undefined) body.sessionId = opts.session;
        if (opts.executor !== undefined) body.executorId = opts.executor;
        if (opts.mcpServer !== undefined) body.mcpServerId = opts.mcpServer;
        if (opts.fileMode !== undefined) body.fileAccessMode = opts.fileMode;
        if (opts.capability !== undefined) body.capabilityId = opts.capability;
        if (opts.sampleText !== undefined) body.sampleOutputText = opts.sampleText;
        if (opts.guardrailDir !== undefined) body.guardrailDirection = opts.guardrailDir;

        if (Object.keys(body).length === 0) {
          emitUsageError(
            'Provide at least one input flag (e.g. --tool, --command, --path, --host, --employee, --project, or --session)',
          );
        }

        const spinner = ora('Tracing 7-layer governance policy…').start();
        try {
          const data = await post<PolicyExplainResponse>('/governance/policy-explain', body);
          spinner.stop();
          const denied = data.effectiveVerdict === 'deny';
          if (opts.json) {
            console.log(JSON.stringify(data));
            if (opts.failOnDeny && denied) process.exitCode = 1;
            return;
          }

          console.log(
            `${chalk.bold('Effective Verdict :')} ${formatVerdict(data.effectiveVerdict)}  ` +
              chalk.gray(`(deciding layer: ${data.decidingLayer})`),
          );
          console.log(`  Summary         : ${redactCredentialText(data.summary)}`);

          const trace = data.trace ?? [];
          if (trace.length > 0) {
            const table = new Table({
              head: ['#', 'Layer', 'Verdict', 'Rule', 'Reason'],
              style: { head: ['cyan'] },
            });
            for (const row of trace) {
              const marker = row.decided ? `${row.precedence}*` : String(row.precedence);
              table.push([
                marker,
                row.layerName || row.layerKey,
                formatVerdict(row.verdict),
                row.matchedRule ?? '-',
                redactCredentialText(row.reason || '-'),
              ]);
            }
            console.log(table.toString());
          }

          const hints = data.fixItHints ?? [];
          if (hints.length > 0) {
            console.log(chalk.bold('Fix-It Hints:'));
            for (const h of hints) {
              console.log(
                `  • ${chalk.cyan(h.label)} ${chalk.gray(`[${h.route}]`)} — ${redactCredentialText(h.detail)}`,
              );
            }
          }

          if (opts.failOnDeny && denied) {
            process.exitCode = 1;
          }
        } catch (e: unknown) {
          emitError('Failed to explain governance policy', e, { spinner, json: opts.json });
        }
      },
    );

  return cmd;
}
