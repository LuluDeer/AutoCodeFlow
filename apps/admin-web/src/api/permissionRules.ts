/**
 * Declarative Permission Rules Studio API client.
 *
 * Backend route prefix `/api/permission-rules` (`client` baseURL already
 * includes `/api`). All interfaces/types are defined in
 * `pages/permission-rules/types.ts` and re-exported exclusively via
 * `export type` so `check-web-type-drift` stays at 0.
 */
import { client } from './client';
import type {
  CreatePermissionRulePayload,
  DeletePermissionRuleResponse,
  ListPermissionRulesQuery,
  PermissionRuleConflict,
  PermissionRuleEffect,
  PermissionRuleItem,
  PermissionRuleListResponse,
  PermissionRuleScope,
  PermissionRuleTraceEntry,
  PermissionTestVerdict,
  ReorderPermissionRulesPayload,
  ReorderPermissionRulesResponse,
  TestPermissionRuleRequest,
  TestPermissionRuleResponse,
  UpdatePermissionRulePayload,
} from '../pages/permission-rules/types';

export const PERMISSION_RULE_SCOPES = ['global', 'project', 'employee'] as const;

export const PERMISSION_RULE_EFFECTS = ['allow', 'ask', 'deny'] as const;

export const PERMISSION_TEST_VERDICTS = [
  'allow',
  'ask',
  'deny',
  'default_fallback',
] as const;

export type {
  CreatePermissionRulePayload,
  DeletePermissionRuleResponse,
  ListPermissionRulesQuery,
  PermissionRuleConflict,
  PermissionRuleEffect,
  PermissionRuleItem,
  PermissionRuleListResponse,
  PermissionRuleScope,
  PermissionRuleTraceEntry,
  PermissionTestVerdict,
  ReorderPermissionRulesPayload,
  ReorderPermissionRulesResponse,
  TestPermissionRuleRequest,
  TestPermissionRuleResponse,
  UpdatePermissionRulePayload,
};

function pruneQueryParams(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = value;
  }
  return out;
}

/** List declarative permission rules with detected shadowing conflicts (`GET /permission-rules`). */
export function listPermissionRules(
  query: ListPermissionRulesQuery = {},
  signal?: AbortSignal,
): Promise<PermissionRuleListResponse> {
  const params = pruneQueryParams({
    scope: query.scope,
    effect: query.effect,
    enabled: query.enabled,
  });
  return client.get<PermissionRuleListResponse>('/permission-rules', {
    params,
    signal,
  });
}

/** Create a declarative permission rule (`POST /permission-rules`). */
export function createPermissionRule(
  payload: CreatePermissionRulePayload,
): Promise<PermissionRuleItem> {
  return client.post<PermissionRuleItem>('/permission-rules', payload);
}

/** Update an existing declarative permission rule (`PATCH /permission-rules/:id`). */
export function updatePermissionRule(
  id: string,
  payload: UpdatePermissionRulePayload,
): Promise<PermissionRuleItem> {
  return client.patch<PermissionRuleItem>(
    `/permission-rules/${encodeURIComponent(id)}`,
    payload,
  );
}

/** Delete a declarative permission rule (`DELETE /permission-rules/:id`). */
export function deletePermissionRule(
  id: string,
): Promise<DeletePermissionRuleResponse | void> {
  return client.delete<DeletePermissionRuleResponse | void>(
    `/permission-rules/${encodeURIComponent(id)}`,
  );
}

/** Persist updated priority ordering across permission rules (`POST /permission-rules/reorder`). */
export function reorderPermissionRules(
  payload: ReorderPermissionRulesPayload,
): Promise<ReorderPermissionRulesResponse | PermissionRuleItem[] | void> {
  return client.post<ReorderPermissionRulesResponse | PermissionRuleItem[] | void>(
    '/permission-rules/reorder',
    payload,
  );
}

/** Dry-run simulate a tool call against active rules (`POST /permission-rules/test`). */
export function testPermissionRules(
  payload: TestPermissionRuleRequest,
  signal?: AbortSignal,
): Promise<TestPermissionRuleResponse> {
  return client.post<TestPermissionRuleResponse>(
    '/permission-rules/test',
    payload,
    { signal },
  );
}

export const permissionRulesApi = {
  list: listPermissionRules,
  create: createPermissionRule,
  update: updatePermissionRule,
  remove: deletePermissionRule,
  reorder: reorderPermissionRules,
  test: testPermissionRules,
};
