/**
 * `acf gateway` — LLM gateway zero-cost routing & budget dry-run simulator (ADMIN).
 *
 * Route:
 *   POST /ai/llm-gateway/dry-run
 *
 * Zero side effects: never sends upstream inference requests, never writes call
 * logs, and never deducts rate-limit or concurrency buckets.
 */
import { Command } from 'commander';
import Table from 'cli-table3';
import chalk from 'chalk';
import ora from 'ora';
import { post } from '../client.js';
import { intOption } from '../args.js';
import { emitError, emitUsageError } from '../ui.js';

export type DryRunStepOutcome = 'ok' | 'skipped' | 'denied' | 'warning';

export interface DryRunCandidate {
  target: string;
  kept: boolean;
  reason: string;
}

export interface DryRunStep {
  stage: string;
  outcome: DryRunStepOutcome | string;
  detail: string;
}

export interface DryRunRequestBody {
  model: string;
  apiKeyId?: number;
  estimatedPromptTokens?: number;
  maxTokens?: number;
  hasVision?: boolean;
  hasTools?: boolean;
  stickyKey?: string;
}

export interface DryRunResponse {
  allowed: boolean;
  denialReason?: string | null;
  selectedModel: string | null;
  selectedAlias: string | null;
  strategyUsed: string;
  estimatedCostMicroUsd: number;
  pricingMissing: boolean;
  candidatesEvaluated: DryRunCandidate[];
  steps: DryRunStep[];
}

const MAX_MODEL_LEN = 128;
const MAX_STICKY_KEY_LEN = 128;

function colorOutcome(outcome: string): string {
  switch (outcome) {
    case 'ok':
      return chalk.green(outcome);
    case 'warning':
      return chalk.yellow(outcome);
    case 'denied':
      return chalk.bold(chalk.red(outcome));
    case 'skipped':
    default:
      return chalk.gray(outcome);
  }
}

function formatMicroUsd(microUsd: number | null | undefined, pricingMissing?: boolean): string {
  const n = typeof microUsd === 'number' && Number.isFinite(microUsd) ? microUsd : 0;
  const usd = (n / 1_000_000).toFixed(6);
  const base = `$${usd} (${n.toLocaleString('en-US')} microUsd)`;
  return pricingMissing ? `${base} ${chalk.yellow('[pricing missing]')}` : base;
}

export function gatewayCommand(): Command {
  const cmd = new Command('gateway').description(
    'Simulate LLM gateway routing, capability filtering, allowlists, and budget preflight (ADMIN)',
  );

  // acf gateway dry-run --model <aliasOrModel> [--key-id <id>] [--tokens <n>] [--max-tokens <n>] [--vision] [--tools] [--sticky-key <key>] [--json]
  cmd
    .command('dry-run')
    .description(
      'Zero-cost routing and admission dry-run (exits 1 when denied; zero upstream calls or billing)',
    )
    .requiredOption(
      '--model <aliasOrModel>',
      'Model name or stable alias (e.g. fast | balanced | reasoning | provider/model)',
    )
    .option(
      '--key-id <id>',
      'API key ID (positive integer) to simulate allowlist and budget cap enforcement',
      intOption('--key-id', 1),
    )
    .option(
      '--tokens <n>',
      'Estimated prompt tokens (>= 0) for context_fit and cost estimation',
      intOption('--tokens', 0),
    )
    .option(
      '--max-tokens <n>',
      'Max output tokens (>= 1) for context_fit and upper-bound cost estimation',
      intOption('--max-tokens', 1),
    )
    .option('--vision', 'Simulate multimodal vision input requirement')
    .option('--tools', 'Simulate tool / function calling payload')
    .option(
      '--sticky-key <key>',
      'Optional sticky routing key for deterministic weighted bucket simulation',
    )
    .option('--json', 'Emit raw JSON decision trace (CI-consumable, no table)')
    .action(
      async (opts: {
        model: string;
        keyId?: number;
        tokens?: number;
        maxTokens?: number;
        vision?: boolean;
        tools?: boolean;
        stickyKey?: string;
        json?: boolean;
      }) => {
        const model = opts.model.trim();
        if (!model) {
          emitUsageError('--model cannot be blank');
        }
        if (model.length > MAX_MODEL_LEN) {
          emitUsageError(
            `--model exceeds maximum length of ${MAX_MODEL_LEN} characters`,
          );
        }

        let stickyKey: string | undefined;
        if (opts.stickyKey !== undefined) {
          const trimmed = opts.stickyKey.trim();
          if (!trimmed) {
            emitUsageError('--sticky-key cannot be blank');
          }
          if (trimmed.length > MAX_STICKY_KEY_LEN) {
            emitUsageError(
              `--sticky-key exceeds maximum length of ${MAX_STICKY_KEY_LEN} characters`,
            );
          }
          stickyKey = trimmed;
        }

        const body: DryRunRequestBody = { model };
        if (opts.keyId !== undefined) body.apiKeyId = opts.keyId;
        if (opts.tokens !== undefined) body.estimatedPromptTokens = opts.tokens;
        if (opts.maxTokens !== undefined) body.maxTokens = opts.maxTokens;
        if (opts.vision) body.hasVision = true;
        if (opts.tools) body.hasTools = true;
        if (stickyKey !== undefined) body.stickyKey = stickyKey;

        const spinner = ora(`Simulating LLM gateway route for "${model}"…`).start();
        try {
          const result = await post<DryRunResponse>('/ai/llm-gateway/dry-run', body);
          spinner.stop();

          if (opts.json) {
            console.log(JSON.stringify(result));
            process.exitCode = result.allowed ? 0 : 1;
            return;
          }

          const decisionText = result.allowed
            ? chalk.bold(chalk.green('ALLOWED'))
            : chalk.bold(chalk.red('DENIED'));
          const targetDisplay = result.selectedModel
            ? result.selectedAlias
              ? `${chalk.bold(result.selectedModel)} ${chalk.gray(`(via alias "${result.selectedAlias}")`)}`
              : chalk.bold(result.selectedModel)
            : chalk.gray('-');

          console.log(`${chalk.bold('LLM Gateway Dry-Run:')} ${decisionText}`);
          console.log(`  Target Model   : ${targetDisplay}`);
          console.log(
            `  Strategy       : ${chalk.cyan(result.strategyUsed || '-')}`,
          );
          console.log(
            `  Estimated Cost : ${formatMicroUsd(result.estimatedCostMicroUsd, result.pricingMissing)}`,
          );
          if (!result.allowed && result.denialReason) {
            console.log(`  Denial Reason  : ${chalk.red(result.denialReason)}`);
          }

          const steps = result.steps ?? [];
          if (steps.length > 0) {
            console.log('');
            console.log(chalk.bold(`Decision Trace (${steps.length} stages)`));
            const stepTable = new Table({
              head: ['#', 'Stage', 'Outcome', 'Detail'],
              style: { head: ['cyan'] },
            });
            steps.forEach((step, idx) => {
              stepTable.push([
                String(idx + 1),
                step.stage,
                colorOutcome(step.outcome),
                step.detail || '-',
              ]);
            });
            console.log(stepTable.toString());
          }

          const candidates = result.candidatesEvaluated ?? [];
          if (candidates.length > 0) {
            console.log('');
            console.log(chalk.bold(`Candidates Evaluated (${candidates.length})`));
            const candTable = new Table({
              head: ['Target', 'Kept', 'Reason'],
              style: { head: ['cyan'] },
            });
            for (const c of candidates) {
              candTable.push([
                c.target,
                c.kept ? chalk.green('yes') : chalk.red('no'),
                c.reason || '-',
              ]);
            }
            console.log(candTable.toString());
          }

          process.exitCode = result.allowed ? 0 : 1;
        } catch (e: unknown) {
          emitError('Failed to run LLM gateway dry-run', e, {
            spinner,
            json: opts.json,
          });
        }
      },
    );

  return cmd;
}
