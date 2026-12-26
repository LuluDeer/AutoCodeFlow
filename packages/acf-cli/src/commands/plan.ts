/**
 * Wave 42 · Slice CLI-1 — `acf plan <sessionId> [enter|show|approve|reject|exit]`
 *
 * Plan mode & plan-card approval surface (routes verified against
 * apps/admin-api/src/modules/agent-plan/agent-plan.controller.ts, global
 * `/api` prefix is applied by client.ts' normalizeApiBase):
 *
 *   POST /agent-plan/sessions/:sessionId/enter     body EnterPlanDto
 *   GET  /agent-plan/sessions/:sessionId/active     → { card, grant }
 *   POST /agent-plan/sessions/:sessionId/exit       → { exited, cardId }
 *   GET  /agent-plan/cards/:id                      → PlanCard
 *   POST /agent-plan/cards/:id/approve              body { digest, allowedScope? }
 *   POST /agent-plan/cards/:id/reject
 *
 * `approve` / `reject` resolve the active card first (GET .../active) because
 * the HTTP contract keys cards by card id, while the CLI is session-scoped.
 * approve sends the card's current `planDigest` (TOCTOU guard) unless
 * `--digest <hex>` overrides it.
 *
 * All exported helpers are reused by `acf chat` slash commands (`/plan ...`).
 */
import { Command } from 'commander';
import chalk from 'chalk';
import { get, post } from '../client.js';
import { emitError, emitUsageError } from '../ui.js';

export interface PlanStep {
  title: string;
  detail?: string;
}

export interface PlanScope {
  tools?: string[];
  pathPrefixes?: string[];
  resourceTypes?: string[];
  maxSideEffects?: number;
}

export type PlanCardStatus = 'proposed' | 'approved' | 'exited' | 'rejected';

export interface PlanCard {
  id: string;
  sessionId: string;
  planDigest: string;
  version: number;
  status: PlanCardStatus | string;
  baseMode: string;
  steps: PlanStep[];
  resources: string[];
  sideEffects: string[];
  allowedScope: PlanScope;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface PlanGrant {
  cardId: string;
  digest: string;
  version: number;
  allowedScope: PlanScope;
  approvedBy: string | null;
  approvedAt: string | null;
  grantHash?: string;
}

export interface ActivePlan {
  card: PlanCard | null;
  grant: PlanGrant | null;
}

export interface ExitPlanResult {
  exited: boolean;
  cardId: string | null;
}

export const PLAN_ACTIONS = ['enter', 'show', 'approve', 'reject', 'exit'] as const;
export type PlanAction = (typeof PLAN_ACTIONS)[number];

export const PLAN_GOAL_MAX_LENGTH = 200;

// ---------------------------------------------------------------------------
// HTTP helpers (shared with chat.ts)
// ---------------------------------------------------------------------------

export async function getActivePlan(sessionId: string): Promise<ActivePlan> {
  const res = await get<ActivePlan>(
    `/agent-plan/sessions/${encodeURIComponent(sessionId)}/active`,
  );
  return {
    card: res?.card ?? null,
    grant: res?.grant ?? null,
  };
}

export async function enterPlan(
  sessionId: string,
  goal?: string,
): Promise<PlanCard> {
  const body = goal && goal.trim() ? { goal: goal.trim() } : {};
  return post<PlanCard>(
    `/agent-plan/sessions/${encodeURIComponent(sessionId)}/enter`,
    body,
  );
}

export async function exitPlan(sessionId: string): Promise<ExitPlanResult> {
  const res = await post<ExitPlanResult>(
    `/agent-plan/sessions/${encodeURIComponent(sessionId)}/exit`,
  );
  return { exited: Boolean(res?.exited), cardId: res?.cardId ?? null };
}

export async function getPlanCard(cardId: string): Promise<PlanCard> {
  return get<PlanCard>(`/agent-plan/cards/${encodeURIComponent(cardId)}`);
}

/**
 * Approve the active plan card for a session. When `digest` is omitted the
 * card's current `planDigest` is fetched from GET .../active and sent as the
 * TOCTOU fingerprint (server rejects a stale digest).
 */
export async function approvePlan(
  sessionId: string,
  digest?: string,
): Promise<PlanCard> {
  const active = await getActivePlan(sessionId);
  const card = active.card;
  if (!card) {
    throw new Error(
      `No active plan card for session ${sessionId} — run "acf plan ${sessionId} enter" first`,
    );
  }
  const effectiveDigest = digest && digest.trim() ? digest.trim() : card.planDigest;
  if (!effectiveDigest) {
    throw new Error('Active plan card has no digest — pass --digest <hex> to approve');
  }
  return post<PlanCard>(
    `/agent-plan/cards/${encodeURIComponent(card.id)}/approve`,
    { digest: effectiveDigest },
  );
}

export async function rejectPlan(sessionId: string): Promise<PlanCard> {
  const active = await getActivePlan(sessionId);
  const card = active.card;
  if (!card) {
    throw new Error(
      `No active plan card for session ${sessionId} — run "acf plan ${sessionId} enter" first`,
    );
  }
  return post<PlanCard>(
    `/agent-plan/cards/${encodeURIComponent(card.id)}/reject`,
  );
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderScope(scope: PlanScope | undefined): string {
  if (!scope || typeof scope !== 'object') return '(none)';
  const parts: string[] = [];
  if (scope.tools?.length) parts.push(`tools=${scope.tools.join(',')}`);
  if (scope.pathPrefixes?.length) parts.push(`paths=${scope.pathPrefixes.join(',')}`);
  if (scope.resourceTypes?.length) parts.push(`resources=${scope.resourceTypes.join(',')}`);
  if (typeof scope.maxSideEffects === 'number') {
    parts.push(`maxSideEffects=${scope.maxSideEffects}`);
  }
  return parts.length ? parts.join('  ') : '(unrestricted)';
}

export function renderPlanCard(card: PlanCard): string[] {
  const lines: string[] = [];
  const status = String(card.status ?? 'unknown');
  const statusText =
    status === 'approved'
      ? chalk.green(status)
      : status === 'rejected'
        ? chalk.red(status)
        : status === 'proposed'
          ? chalk.yellow(status)
          : chalk.gray(status);
  lines.push(
    `${chalk.bold('Plan card')} ${chalk.cyan(card.id)}  [${statusText}]  v${card.version ?? '?'}`,
  );
  lines.push(chalk.gray(`  session: ${card.sessionId}   base mode: ${card.baseMode ?? '-'}`));
  if (card.planDigest) {
    lines.push(chalk.gray(`  digest:  ${card.planDigest}`));
  }
  const steps = Array.isArray(card.steps) ? card.steps : [];
  if (steps.length === 0) {
    lines.push(chalk.gray('  steps:   (none)'));
  } else {
    lines.push(chalk.gray('  steps:'));
    steps.forEach((step, idx) => {
      const detail = step.detail ? chalk.gray(` — ${step.detail}`) : '';
      lines.push(`    ${idx + 1}. ${step.title}${detail}`);
    });
  }
  if (card.resources?.length) {
    lines.push(chalk.gray(`  resources:  ${card.resources.join(', ')}`));
  }
  if (card.sideEffects?.length) {
    lines.push(chalk.gray(`  sideEffects: ${card.sideEffects.join(', ')}`));
  }
  lines.push(chalk.gray(`  scope:   ${renderScope(card.allowedScope)}`));
  lines.push(
    chalk.gray(
      `  approved: ${card.approvedBy ?? '-'}${card.approvedAt ? ` @ ${card.approvedAt}` : ''}`,
    ),
  );
  return lines;
}

export function renderActivePlan(active: ActivePlan): string[] {
  const lines: string[] = [];
  if (!active.card) {
    lines.push(chalk.gray('No active plan card for this session.'));
  } else {
    lines.push(...renderPlanCard(active.card));
  }
  if (active.grant) {
    const g = active.grant;
    lines.push(
      chalk.gray(
        `  grant:     card=${g.cardId} v${g.version} by ${g.approvedBy ?? '-'}  scope: ${renderScope(g.allowedScope)}`,
      ),
    );
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

function normalizeAction(raw: string | undefined): PlanAction {
  const value = (raw ?? 'show').trim().toLowerCase();
  if (!(PLAN_ACTIONS as readonly string[]).includes(value)) {
    emitUsageError(
      `Unknown plan action "${raw}" — expected one of: ${PLAN_ACTIONS.join(' | ')}`,
    );
  }
  return value as PlanAction;
}

export function planCommand(): Command {
  return new Command('plan')
    .description(
      'Plan mode for an agent session: enter | show (default) | approve | reject | exit a plan card',
    )
    .argument('<sessionId>', 'Agent session ID')
    .argument('[action]', 'enter | show | approve | reject | exit (default: show)')
    .option('--goal <text>', 'Plan goal/title when entering plan mode (max 200 chars)')
    .option('--digest <hex>', 'Plan digest for approve (default: current active card digest)')
    .option('--json', 'Emit raw JSON (CI-consumable)')
    .action(
      async (
        sessionId: string,
        actionArg: string | undefined,
        opts: { goal?: string; digest?: string; json?: boolean },
      ) => {
        const action = normalizeAction(actionArg);
        if (opts.goal && opts.goal.length > PLAN_GOAL_MAX_LENGTH) {
          emitUsageError(
            `--goal is limited to ${PLAN_GOAL_MAX_LENGTH} characters (got ${opts.goal.length})`,
          );
        }
        if (opts.goal && action !== 'enter') {
          emitUsageError('--goal is only valid with "enter"');
        }
        if (opts.digest && action !== 'approve') {
          emitUsageError('--digest is only valid with "approve"');
        }
        try {
          switch (action) {
            case 'enter': {
              const card = await enterPlan(sessionId, opts.goal);
              if (opts.json) {
                console.log(JSON.stringify(card));
                return;
              }
              console.log(chalk.green('✔ Entered plan mode'));
              if (card && typeof card === 'object') {
                for (const line of renderPlanCard(card)) console.log(line);
              } else {
                console.log(JSON.stringify(card));
              }
              return;
            }
            case 'show': {
              const active = await getActivePlan(sessionId);
              if (opts.json) {
                console.log(JSON.stringify(active));
                return;
              }
              for (const line of renderActivePlan(active)) console.log(line);
              return;
            }
            case 'approve': {
              const card = await approvePlan(sessionId, opts.digest);
              if (opts.json) {
                console.log(JSON.stringify(card));
                return;
              }
              console.log(chalk.green('✔ Plan approved'));
              if (card && typeof card === 'object') {
                for (const line of renderPlanCard(card)) console.log(line);
              } else {
                console.log(JSON.stringify(card));
              }
              return;
            }
            case 'reject': {
              const card = await rejectPlan(sessionId);
              if (opts.json) {
                console.log(JSON.stringify(card));
                return;
              }
              console.log(chalk.green('✔ Plan rejected'));
              if (card && typeof card === 'object') {
                for (const line of renderPlanCard(card)) console.log(line);
              } else {
                console.log(JSON.stringify(card));
              }
              return;
            }
            case 'exit': {
              const result = await exitPlan(sessionId);
              if (opts.json) {
                console.log(JSON.stringify(result));
                return;
              }
              console.log(
                chalk.green(
                  result.exited
                    ? `✔ Exited plan mode${result.cardId ? ` (card ${result.cardId})` : ''}`
                    : 'Plan mode was not active — nothing to exit',
                ),
              );
              return;
            }
          }
        } catch (e: unknown) {
          const label =
            action === 'enter'
              ? 'Failed to enter plan mode'
              : action === 'approve'
                ? 'Failed to approve plan card'
                : action === 'reject'
                  ? 'Failed to reject plan card'
                  : action === 'exit'
                    ? 'Failed to exit plan mode'
                    : 'Failed to fetch active plan';
          emitError(label, e, { json: opts.json });
        }
      },
    );
}

/**
 * Lead wiring (index.ts):
 *   import { registerPlanCommand } from './commands/plan.js';
 *   registerPlanCommand(program);
 */
export function registerPlanCommand(program: Command): Command {
  const cmd = planCommand();
  program.addCommand(cmd);
  return cmd;
}