/**
 * Blast-Radius Change Impact Simulator API client.
 *
 * Backend prefix is `/api/governance/change-impact` (`client` already
 * configures `/api` as baseURL, so relative `/governance/change-impact/*`
 * paths are passed).
 *
 * Response/request interfaces live in `pages/change-impact/types.ts` and are
 * re-exported via `export type` to stay clean under `check-web-type-drift`.
 */
import { client } from './client';
import type {
  ChangeImpactSimulationResult,
  ChangeImpactTargetsCatalog,
  SimulateChangeImpactPayload,
} from '../pages/change-impact/types';

export {
  CHANGE_IMPACT_PROPOSED_ACTIONS,
  CHANGE_IMPACT_RISK_LEVELS,
  CHANGE_IMPACT_SEVERITIES,
  CHANGE_IMPACT_TARGET_KINDS,
} from '../pages/change-impact/types';

export type {
  ChangeImpactActionCatalogItem,
  ChangeImpactAffectedGroup,
  ChangeImpactAffectedItem,
  ChangeImpactDegradedSource,
  ChangeImpactGroupKey,
  ChangeImpactProposedAction,
  ChangeImpactRemediationPriority,
  ChangeImpactRemediationStep,
  ChangeImpactRiskLevel,
  ChangeImpactSeverity,
  ChangeImpactSimulationResult,
  ChangeImpactSummary,
  ChangeImpactTargetInfo,
  ChangeImpactTargetKind,
  ChangeImpactTargetKindCatalogItem,
  ChangeImpactTargetsCatalog,
  SimulateChangeImpactPayload,
  TargetQuickPickOption,
} from '../pages/change-impact/types';

/**
 * GET /api/governance/change-impact/targets — Fetch supported target kinds,
 * inspected dependency sources, and proposed actions catalog (ADMIN).
 */
export function getChangeImpactTargets(
  signal?: AbortSignal,
): Promise<ChangeImpactTargetsCatalog> {
  return client.get<ChangeImpactTargetsCatalog>(
    '/governance/change-impact/targets',
    signal ? { signal } : undefined,
  );
}

/**
 * POST /api/governance/change-impact/simulate — Run read-only blast-radius
 * impact simulation for a target asset & proposed action (ADMIN).
 */
export function simulateChangeImpact(
  payload: SimulateChangeImpactPayload,
  signal?: AbortSignal,
): Promise<ChangeImpactSimulationResult> {
  const body: SimulateChangeImpactPayload = {
    targetKind: payload.targetKind,
    targetId: payload.targetId.trim(),
    proposedAction: payload.proposedAction,
  };
  return client.post<ChangeImpactSimulationResult>(
    '/governance/change-impact/simulate',
    body,
    signal ? { signal } : undefined,
  );
}
