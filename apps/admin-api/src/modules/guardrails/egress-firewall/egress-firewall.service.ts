import { Injectable } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error";
import {
  EgressFirewallPresetsResponseDto,
  InspectEgressPayloadDto,
  InspectEgressPayloadResponseDto,
  TestEgressPolicyDto,
  TestEgressPolicyResponseDto,
  TestEgressPolicyResultItemDto,
} from "./dto/egress-firewall.dto";
import {
  EGRESS_FIREWALL_LIMITS,
  EGRESS_FIREWALL_RULES,
  EGRESS_POLICY_PRESETS,
  EGRESS_POLICY_PRESET_IDS,
  type EgressPolicyPresetId,
} from "./egress-firewall.types";
import {
  evaluateEgressDestination,
  evaluateEgressRequest,
  normalizeDomainList,
} from "./egress-firewall.util";

const MAX_HEADER_NAME_LENGTH = 128;

/**
 * Outbound Egress Allowlist Governance & Tool-Call DLP Firewall Service.
 *
 * Pure zero-DB-migration, zero-side-effect inspection & policy simulation engine.
 */
@Injectable()
export class EgressFirewallService {
  /** Returns the 3 built-in enterprise egress/DLP policy profiles + rule explanations. */
  getPresets(): EgressFirewallPresetsResponseDto {
    const presets = EGRESS_POLICY_PRESET_IDS.map((id) => {
      const preset = EGRESS_POLICY_PRESETS[id];
      return {
        ...preset,
        allowDomains: [...preset.allowDomains],
        denyDomains: [...preset.denyDomains],
        dlpCategoriesEnabled: [...preset.dlpCategoriesEnabled],
        recommendedFor: [...preset.recommendedFor],
      };
    });

    const rules = EGRESS_FIREWALL_RULES.map((rule) => ({ ...rule }));

    return {
      presets,
      rules,
      limits: {
        maxInspectBytes: EGRESS_FIREWALL_LIMITS.maxInspectBytes,
        maxBatchUrls: EGRESS_FIREWALL_LIMITS.maxBatchUrls,
        maxDomainPatterns: EGRESS_FIREWALL_LIMITS.maxDomainPatterns,
        defaultMaxEmailCount: EGRESS_FIREWALL_LIMITS.defaultMaxEmailCount,
        csvRowBurstThreshold: EGRESS_FIREWALL_LIMITS.csvRowBurstThreshold,
        base64BlobMinBytes: EGRESS_FIREWALL_LIMITS.base64BlobMinBytes,
      },
    };
  }

  /**
   * Zero-side-effect inspection of a proposed outbound request (URL + headers + bodyText).
   * Evaluates SSRF/destination allowlist policy and scans payload within a strict 256 KiB cap.
   */
  inspect(dto: InspectEgressPayloadDto): InspectEgressPayloadResponseDto {
    const sanitizedHeaders = this.validateHeaders(dto.headers);

    return evaluateEgressRequest({
      targetUrl: dto.targetUrl,
      method: dto.method ?? "POST",
      headers: sanitizedHeaders,
      bodyText: dto.bodyText,
      policyPreset: dto.policyPreset,
      allowDomains: dto.allowDomains,
      denyDomains: dto.denyDomains,
      allowPrivateNetwork: dto.allowPrivateNetwork,
      maxEmailCount: dto.maxEmailCount,
      blockOnHighRisk: dto.blockOnHighRisk,
    });
  }

  /**
   * Batch-evaluates up to 25 candidate URLs against a custom or preset-based
   * `{ allowDomains, denyDomains, allowPrivateNetwork }` egress ruleset,
   * highlighting deny-overrides-allow conflicts and SSRF / cloud-metadata blocks.
   */
  testPolicy(dto: TestEgressPolicyDto): TestEgressPolicyResponseDto {
    if (
      !Array.isArray(dto.urls) ||
      dto.urls.length === 0 ||
      dto.urls.length > EGRESS_FIREWALL_LIMITS.maxBatchUrls
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `urls must contain between 1 and ${EGRESS_FIREWALL_LIMITS.maxBatchUrls} candidate URLs`,
      });
    }

    const presetId: EgressPolicyPresetId | null = dto.policyPreset ?? null;
    const basePreset = presetId ? EGRESS_POLICY_PRESETS[presetId] : null;

    const effectiveAllowDomains =
      dto.allowDomains !== undefined
        ? normalizeDomainList(dto.allowDomains)
        : basePreset
          ? [...basePreset.allowDomains]
          : [];
    const effectiveDenyDomains =
      dto.denyDomains !== undefined
        ? normalizeDomainList(dto.denyDomains)
        : basePreset
          ? [...basePreset.denyDomains]
          : [];
    const allowPrivateNetwork =
      dto.allowPrivateNetwork ?? basePreset?.allowPrivateNetwork ?? false;
    const zeroEgressWhenEmptyAllowlist = presetId === "strict_zero_egress";

    const results: TestEgressPolicyResultItemDto[] = [];
    let allowed = 0;
    let blocked = 0;
    let ssrfBlocked = 0;
    let metadataBlocked = 0;
    let denyOverridesAllowCount = 0;
    let invalidUrlCount = 0;

    for (let i = 0; i < dto.urls.length; i += 1) {
      const decision = evaluateEgressDestination(dto.urls[i], {
        allowDomains: effectiveAllowDomains,
        denyDomains: effectiveDenyDomains,
        allowPrivateNetwork,
        zeroEgressWhenEmptyAllowlist,
      });

      if (decision.allowed) {
        allowed += 1;
      } else {
        blocked += 1;
      }
      if (decision.ssrfBlocked) ssrfBlocked += 1;
      if (decision.isCloudMetadata) metadataBlocked += 1;
      if (decision.denyOverridesAllow) denyOverridesAllowCount += 1;
      if (decision.reasonCode === "invalid_url") invalidUrlCount += 1;

      results.push({
        index: i,
        // Never echo raw credentials or secret query params back to callers.
        inputUrl: decision.sanitizedUrl,
        decision,
      });
    }

    return {
      effectiveAllowDomains,
      effectiveDenyDomains,
      allowPrivateNetwork,
      policyPreset: presetId,
      results,
      summary: {
        total: results.length,
        allowed,
        blocked,
        ssrfBlocked,
        metadataBlocked,
        denyOverridesAllowCount,
        invalidUrlCount,
      },
      evaluatedAt: new Date().toISOString(),
    };
  }

  private validateHeaders(
    headers: Record<string, string> | undefined,
  ): Record<string, string> | undefined {
    if (headers === undefined) return undefined;
    if (
      typeof headers !== "object" ||
      headers === null ||
      Array.isArray(headers)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "headers must be a key-value string map",
      });
    }

    const entries = Object.entries(headers);
    if (entries.length > EGRESS_FIREWALL_LIMITS.maxHeadersCount) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `headers cannot exceed ${EGRESS_FIREWALL_LIMITS.maxHeadersCount} entries`,
      });
    }

    const clean: Record<string, string> = Object.create(null) as Record<
      string,
      string
    >;
    for (const [key, value] of entries) {
      if (
        !key ||
        key.length > MAX_HEADER_NAME_LENGTH ||
        key === "__proto__" ||
        key === "constructor" ||
        key === "prototype"
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "Invalid HTTP header name",
        });
      }
      if (typeof value !== "string") {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Header '${key}' value must be a string`,
        });
      }
      if (value.length > EGRESS_FIREWALL_LIMITS.maxHeaderValueLength) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Header '${key}' exceeds maximum length (${EGRESS_FIREWALL_LIMITS.maxHeaderValueLength})`,
        });
      }
      clean[key] = value;
    }
    return clean;
  }
}
