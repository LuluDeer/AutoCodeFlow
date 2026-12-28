/**
 * Outbound Egress Allowlist & DLP Exfiltration Firewall API client.
 *
 * `client` baseURL already includes `/api`.
 * Routes:
 * - `GET  /guardrails/egress-firewall/presets`
 * - `POST /guardrails/egress-firewall/inspect`
 * - `POST /guardrails/egress-firewall/test-policy`
 *
 * All interface/type definitions live in
 * `pages/sandbox-policies/egressFirewallTypes.ts` and are re-exported strictly
 * via `export type { ... }` to maintain zero drift under `check-web-type-drift`.
 */
import { client } from './client';
import {
  DEFAULT_EGRESS_LIMITS,
  DLP_FINDING_CATEGORIES,
  DLP_FINDING_LOCATIONS,
  DLP_FINDING_SEVERITIES,
  EGRESS_DESTINATION_ACTIONS,
  EGRESS_DESTINATION_REASON_CODES,
  EGRESS_FIREWALL_VERDICTS,
  EGRESS_HTTP_METHODS,
  EGRESS_POLICY_PRESET_IDS,
  INSPECTOR_SAMPLE_SCENARIOS,
  SAMPLE_BATCH_TEST_URLS,
  type BatchMatrixFilter,
  type DlpFindingCategory,
  type DlpFindingItem,
  type DlpFindingLocation,
  type DlpFindingSeverity,
  type EgressDestinationAction,
  type EgressDestinationDecision,
  type EgressDestinationReasonCode,
  type EgressEffectivePolicy,
  type EgressFirewallBiFn,
  type EgressFirewallLimits,
  type EgressFirewallPanelProps,
  type EgressFirewallPresetItem,
  type EgressFirewallPresetsResponse,
  type EgressFirewallRuleItem,
  type EgressFirewallVerdict,
  type EgressHttpMethod,
  type EgressPolicyPresetId,
  type EgressPresetRiskPosture,
  type EgressRuleCatalogCategory,
  type InspectEgressPayloadRequest,
  type InspectEgressPayloadResponse,
  type InspectorSampleScenario,
  type TestEgressPolicyRequest,
  type TestEgressPolicyResponse,
  type TestEgressPolicyResultItem,
  type TestEgressPolicySummary,
} from '../pages/sandbox-policies/egressFirewallTypes';

export {
  DEFAULT_EGRESS_LIMITS,
  DLP_FINDING_CATEGORIES,
  DLP_FINDING_LOCATIONS,
  DLP_FINDING_SEVERITIES,
  EGRESS_DESTINATION_ACTIONS,
  EGRESS_DESTINATION_REASON_CODES,
  EGRESS_FIREWALL_VERDICTS,
  EGRESS_HTTP_METHODS,
  EGRESS_POLICY_PRESET_IDS,
  INSPECTOR_SAMPLE_SCENARIOS,
  SAMPLE_BATCH_TEST_URLS,
};

export type {
  BatchMatrixFilter,
  DlpFindingCategory,
  DlpFindingItem,
  DlpFindingLocation,
  DlpFindingSeverity,
  EgressDestinationAction,
  EgressDestinationDecision,
  EgressDestinationReasonCode,
  EgressEffectivePolicy,
  EgressFirewallBiFn,
  EgressFirewallLimits,
  EgressFirewallPanelProps,
  EgressFirewallPresetItem,
  EgressFirewallPresetsResponse,
  EgressFirewallRuleItem,
  EgressFirewallVerdict,
  EgressHttpMethod,
  EgressPolicyPresetId,
  EgressPresetRiskPosture,
  EgressRuleCatalogCategory,
  InspectEgressPayloadRequest,
  InspectEgressPayloadResponse,
  InspectorSampleScenario,
  TestEgressPolicyRequest,
  TestEgressPolicyResponse,
  TestEgressPolicyResultItem,
  TestEgressPolicySummary,
};

/** GET /guardrails/egress-firewall/presets */
export function getEgressFirewallPresets(
  signal?: AbortSignal,
): Promise<EgressFirewallPresetsResponse> {
  return client.get<EgressFirewallPresetsResponse>(
    '/guardrails/egress-firewall/presets',
    {
      signal,
      skipGlobalToast: true,
    },
  );
}

/** POST /guardrails/egress-firewall/inspect */
export function inspectEgressPayload(
  body: InspectEgressPayloadRequest,
  signal?: AbortSignal,
): Promise<InspectEgressPayloadResponse> {
  return client.post<InspectEgressPayloadResponse>(
    '/guardrails/egress-firewall/inspect',
    body,
    {
      signal,
      skipGlobalToast: true,
    },
  );
}

/** POST /guardrails/egress-firewall/test-policy */
export function testEgressPolicy(
  body: TestEgressPolicyRequest,
  signal?: AbortSignal,
): Promise<TestEgressPolicyResponse> {
  return client.post<TestEgressPolicyResponse>(
    '/guardrails/egress-firewall/test-policy',
    body,
    {
      signal,
      skipGlobalToast: true,
    },
  );
}
