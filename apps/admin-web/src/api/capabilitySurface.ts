/**
 * Capability Surface Diff, Upgrade Widening Consent Gate, and Static Code-Safety
 * Scanner API client (`/api/capabilities/surface`).
 *
 * `client` baseURL already includes `/api`. All interface/type definitions live in
 * `components/capabilities/capabilitySurfaceTypes.ts` and are re-exported strictly
 * via `export type` so `scripts/check-web-type-drift.mjs` stays at 0.
 */
import { client } from './client';
import {
  CAPABILITY_SURFACE_DIMENSIONS,
  CODE_SAFETY_RULE_IDS,
  CODE_SAFETY_SEVERITIES,
  SURFACE_SCAN_MAX_FILES,
  SURFACE_SCAN_MAX_TOTAL_BYTES,
  SURFACE_WIDENING_RISK_LEVELS,
  type CapabilityCodeSafetyScanResponse,
  type CapabilityDeclaredSurface,
  type CapabilitySurfaceConsentConfirmResult,
  type CapabilitySurfaceDiffResponse,
  type CapabilitySurfaceDimensionKey,
  type CapabilitySurfaceInspectResponse,
  type CodeSafetyFinding,
  type CodeSafetyRuleId,
  type CodeSafetyScanFileInput,
  type CodeSafetySeverity,
  type DiffCapabilitySurfaceRequest,
  type ScanCapabilityCodeRequest,
  type SurfaceWideningRiskLevel,
  type WideningConsentPayload,
} from '../components/capabilities/capabilitySurfaceTypes';

export {
  CAPABILITY_SURFACE_DIMENSIONS,
  CODE_SAFETY_RULE_IDS,
  CODE_SAFETY_SEVERITIES,
  SURFACE_SCAN_MAX_FILES,
  SURFACE_SCAN_MAX_TOTAL_BYTES,
  SURFACE_WIDENING_RISK_LEVELS,
};

export type {
  CapabilityCodeSafetyScanResponse,
  CapabilityDeclaredSurface,
  CapabilitySurfaceConsentConfirmResult,
  CapabilitySurfaceDiffResponse,
  CapabilitySurfaceDimensionKey,
  CapabilitySurfaceInspectResponse,
  CodeSafetyFinding,
  CodeSafetyRuleId,
  CodeSafetyScanFileInput,
  CodeSafetySeverity,
  DiffCapabilitySurfaceRequest,
  ScanCapabilityCodeRequest,
  SurfaceWideningRiskLevel,
  WideningConsentPayload,
};

/** `POST /capabilities/surface/diff` — compute surface diff & widening consent status. */
export function diffCapabilitySurface(
  payload: DiffCapabilitySurfaceRequest,
  signal?: AbortSignal,
): Promise<CapabilitySurfaceDiffResponse> {
  return client.post<CapabilitySurfaceDiffResponse>(
    '/capabilities/surface/diff',
    payload,
    { signal },
  );
}

/** `POST /capabilities/surface/scan` — run static code-safety scanner (ADMIN only). */
export function scanCapabilityCode(
  payload: ScanCapabilityCodeRequest,
  signal?: AbortSignal,
): Promise<CapabilityCodeSafetyScanResponse> {
  return client.post<CapabilityCodeSafetyScanResponse>(
    '/capabilities/surface/scan',
    payload,
    { signal },
  );
}

/** `GET /capabilities/surface/:key/inspect` — inspect declared surface of an installed capability. */
export function inspectCapabilitySurface(
  key: string,
  signal?: AbortSignal,
): Promise<CapabilitySurfaceInspectResponse> {
  return client.get<CapabilitySurfaceInspectResponse>(
    `/capabilities/surface/${encodeURIComponent(key)}/inspect`,
    { signal },
  );
}

export const capabilitySurfaceApi = {
  diff: diffCapabilitySurface,
  scan: scanCapabilityCode,
  inspect: inspectCapabilitySurface,
};
