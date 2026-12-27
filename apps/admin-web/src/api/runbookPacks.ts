/**
 * Enterprise Runbook Pack Catalog & Safe Installer API client (`/api/runbook-packs`).
 *
 * `client` baseURL already includes `/api` and unwraps the standard API envelope.
 * All interface/type definitions live in `pages/runbook-packs/runbookPacksTypes.ts`
 * and are re-exported strictly via `export type` to maintain zero
 * `check-web-type-drift` findings.
 */
import { client } from './client';
import {
  PRIMARY_CATALOG_PILL_KEYS,
  RUNBOOK_PACK_CATEGORIES,
  RUNBOOK_PACK_COLLISION_STRATEGIES,
  RUNBOOK_PACK_INSTALL_STATUSES,
  RUNBOOK_PACK_RISK_LEVELS,
  RUNBOOK_PACK_SCHEMA,
  RUNBOOK_PACK_SOURCES,
  SAMPLE_CUSTOM_PACK_MANIFEST,
  SHA256_HEX_RE,
  type BiFn,
  type CatalogFilterPillKey,
  type CustomManifestPreview,
  type InstallRunbookPackPayload,
  type InstalledRoleSpecResource,
  type InstalledSopResource,
  type InstalledTriggerTemplateResource,
  type ListRunbookPackInstallsQuery,
  type ListRunbookPacksQuery,
  type ParseCustomManifestResult,
  type PlannedRoleSpecResource,
  type PlannedSopResource,
  type PlannedTriggerTemplateResource,
  type PreflightRunbookPackPayload,
  type ProjectOption,
  type RegisterCustomRunbookPackPayload,
  type RunbookPackCategory,
  type RunbookPackCollisionStrategy,
  type RunbookPackCreatedResources,
  type RunbookPackDeclaredSurface,
  type RunbookPackInstallListResponse,
  type RunbookPackInstallResponse,
  type RunbookPackInstallStatus,
  type RunbookPackInstallView,
  type RunbookPackListResponse,
  type RunbookPackParameterSpec,
  type RunbookPackPreflightResponse,
  type RunbookPackRiskLevel,
  type RunbookPackRoleSpec,
  type RunbookPackSopTemplate,
  type RunbookPackSource,
  type RunbookPackTriggerTemplate,
  type RunbookPackView,
} from '../pages/runbook-packs/runbookPacksTypes';

export {
  PRIMARY_CATALOG_PILL_KEYS,
  RUNBOOK_PACK_CATEGORIES,
  RUNBOOK_PACK_COLLISION_STRATEGIES,
  RUNBOOK_PACK_INSTALL_STATUSES,
  RUNBOOK_PACK_RISK_LEVELS,
  RUNBOOK_PACK_SCHEMA,
  RUNBOOK_PACK_SOURCES,
  SAMPLE_CUSTOM_PACK_MANIFEST,
  SHA256_HEX_RE,
};

export type {
  BiFn,
  CatalogFilterPillKey,
  CustomManifestPreview,
  InstallRunbookPackPayload,
  InstalledRoleSpecResource,
  InstalledSopResource,
  InstalledTriggerTemplateResource,
  ListRunbookPackInstallsQuery,
  ListRunbookPacksQuery,
  ParseCustomManifestResult,
  PlannedRoleSpecResource,
  PlannedSopResource,
  PlannedTriggerTemplateResource,
  PreflightRunbookPackPayload,
  ProjectOption,
  RegisterCustomRunbookPackPayload,
  RunbookPackCategory,
  RunbookPackCollisionStrategy,
  RunbookPackCreatedResources,
  RunbookPackDeclaredSurface,
  RunbookPackInstallListResponse,
  RunbookPackInstallResponse,
  RunbookPackInstallStatus,
  RunbookPackInstallView,
  RunbookPackListResponse,
  RunbookPackParameterSpec,
  RunbookPackPreflightResponse,
  RunbookPackRiskLevel,
  RunbookPackRoleSpec,
  RunbookPackSopTemplate,
  RunbookPackSource,
  RunbookPackTriggerTemplate,
  RunbookPackView,
};

function pruneRecord(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = value;
  }
  return out;
}

/** `GET /runbook-packs` — list built-in and registered custom runbook packs. */
export function listRunbookPacks(
  query: ListRunbookPacksQuery = {},
  signal?: AbortSignal,
): Promise<RunbookPackListResponse> {
  const params = pruneRecord({
    category: query.category,
    search: query.search?.trim() || undefined,
    source: query.source,
  });
  return client.get<RunbookPackListResponse>('/runbook-packs', {
    params,
    signal,
  });
}

/** `GET /runbook-packs/installs` — list persisted runbook pack installation records. */
export function listRunbookPackInstalls(
  query: ListRunbookPackInstallsQuery = {},
  signal?: AbortSignal,
): Promise<RunbookPackInstallListResponse> {
  const params = pruneRecord({
    packSlug: query.packSlug,
    projectId: query.projectId,
    status: query.status,
    limit: query.limit,
  });
  return client.get<RunbookPackInstallListResponse>('/runbook-packs/installs', {
    params,
    signal,
  });
}

/** `POST /runbook-packs/custom` — register a custom signed runbook pack (ADMIN). */
export function registerCustomRunbookPack(
  payload: RegisterCustomRunbookPackPayload,
): Promise<RunbookPackView> {
  const body: Record<string, unknown> = {
    manifest: payload.manifest,
  };
  const sha = payload.expectedManifestSha256?.trim();
  if (sha) {
    body.expectedManifestSha256 = sha;
  }
  return client.post<RunbookPackView>('/runbook-packs/custom', body);
}

/** `POST /runbook-packs/:slug/preflight` — dry-run compatibility, surface, env, and collision check. */
export function preflightRunbookPack(
  slug: string,
  payload: PreflightRunbookPackPayload = {},
  signal?: AbortSignal,
): Promise<RunbookPackPreflightResponse> {
  const body: Record<string, unknown> = {};
  if (payload.projectId !== undefined) {
    body.projectId = payload.projectId;
  }
  const slugPrefix = payload.slugPrefix?.trim();
  if (slugPrefix) {
    body.slugPrefix = slugPrefix;
  }
  if (payload.params && Object.keys(payload.params).length > 0) {
    body.params = payload.params;
  }
  if (payload.availableEnvKeys && payload.availableEnvKeys.length > 0) {
    body.availableEnvKeys = payload.availableEnvKeys;
  }
  if (
    payload.availableCapabilities &&
    payload.availableCapabilities.length > 0
  ) {
    body.availableCapabilities = payload.availableCapabilities;
  }
  return client.post<RunbookPackPreflightResponse>(
    `/runbook-packs/${encodeURIComponent(slug)}/preflight`,
    body,
    { signal },
  );
}

/** `POST /runbook-packs/:slug/install` — 1-click safe draft installer (ADMIN). */
export function installRunbookPack(
  slug: string,
  payload: InstallRunbookPackPayload = {},
): Promise<RunbookPackInstallResponse> {
  const body: Record<string, unknown> = {};
  if (payload.projectId !== undefined) {
    body.projectId = payload.projectId;
  }
  const slugPrefix = payload.slugPrefix?.trim();
  if (slugPrefix) {
    body.slugPrefix = slugPrefix;
  }
  if (payload.params && Object.keys(payload.params).length > 0) {
    body.params = payload.params;
  }
  if (payload.collisionStrategy) {
    body.collisionStrategy = payload.collisionStrategy;
  }
  if (payload.acknowledgeRisk !== undefined) {
    body.acknowledgeRisk = payload.acknowledgeRisk;
  }
  return client.post<RunbookPackInstallResponse>(
    `/runbook-packs/${encodeURIComponent(slug)}/install`,
    body,
  );
}

export const runbookPacksApi = {
  listPacks: listRunbookPacks,
  listInstalls: listRunbookPackInstalls,
  registerCustomPack: registerCustomRunbookPack,
  preflightPack: preflightRunbookPack,
  installPack: installRunbookPack,
};
