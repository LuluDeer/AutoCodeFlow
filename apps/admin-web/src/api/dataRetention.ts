/**
 * W16-1 数据保留 API 客户端（后端前缀 `/api/retention`，仅 ADMIN）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径；类型定义在
 * `pages/data-retention/types`，避免在 `src/api` 下新增手写类型。
 */
import { client } from './client';
import type {
  CreateLegalHoldPayload,
  LegalHold,
  RetentionPolicy,
  RetentionSweepResult,
  UpsertRetentionPolicyPayload,
} from '../pages/data-retention/types';

/** 列出全部保留策略。 */
export function listRetentionPolicies(signal?: AbortSignal): Promise<RetentionPolicy[]> {
  return client.get<RetentionPolicy[]>('/retention/policies', { signal });
}

/** 新建或更新指定数据类的保留策略。 */
export function upsertRetentionPolicy(
  dataClass: string,
  body: UpsertRetentionPolicyPayload,
): Promise<RetentionPolicy> {
  return client.put<RetentionPolicy>(
    `/retention/policies/${encodeURIComponent(dataClass)}`,
    body,
  );
}

/** 列出全部法律保留单。 */
export function listLegalHolds(signal?: AbortSignal): Promise<LegalHold[]> {
  return client.get<LegalHold[]>('/retention/holds', { signal });
}

/** 新建法律保留单。 */
export function createLegalHold(body: CreateLegalHoldPayload): Promise<LegalHold> {
  return client.post<LegalHold>('/retention/holds', body);
}

/** 解除法律保留单（active → released）。 */
export function releaseLegalHold(id: string): Promise<LegalHold> {
  return client.post<LegalHold>(`/retention/holds/${encodeURIComponent(id)}/release`);
}

/** 立即扫描并按需清理（dryRun=true 只统计不删除）。 */
export function runRetentionSweep(dryRun = false): Promise<RetentionSweepResult> {
  return client.post<RetentionSweepResult>('/retention/sweep', { dryRun });
}
