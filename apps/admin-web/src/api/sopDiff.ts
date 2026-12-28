/**
 * SOP 版本对比与安全审计 API 客户端。
 *
 * 对接后端：
 * - `GET /api/sops/:sopId/diff?fromVersion=<v1>&toVersion=<v2>`
 * - `POST /api/sops/diff-preview`
 *
 * `client` 的 baseURL 已含 `/api` 且响应拦截器已拆解信封；
 * 类型单一事实源位于 `components/sop/SopRevisionDiffModal.tsx`，本文件仅做
 * `export type` 重导出，遵循 `check-web-type-drift` 守卫。
 */
import { client } from './client';
import type {
  SopDiffPreviewPayload,
  SopDiffRequestOptions,
  SopDiffResult,
  SopRevisionDiffParams,
} from '../components/sop/SopRevisionDiffModal';

export type {
  SopDiffDraftPreview,
  SopDiffHunk,
  SopDiffLine,
  SopDiffLineSummary,
  SopDiffLineType,
  SopDiffPreviewPayload,
  SopDiffRequestOptions,
  SopDiffResult,
  SopDiffRiskAlert,
  SopDiffRiskSeverity,
  SopDiffSideMeta,
  SopDiffVersionOption,
  SopDiffViewMode,
  SopFrontmatterDiffItem,
  SopFrontmatterDiffKind,
  SopRevisionDiffParams,
} from '../components/sop/SopRevisionDiffModal';

/** 对比指定 SOP 的两个已发布版本，并返回 Frontmatter 差异、安全风险告警与行级 diff。 */
export function fetchSopRevisionDiff(
  sopId: string,
  params: SopRevisionDiffParams,
  options?: SopDiffRequestOptions,
): Promise<SopDiffResult> {
  const query: Record<string, string> = {};
  if (params.fromVersion) query.fromVersion = params.fromVersion;
  if (params.toVersion) query.toVersion = params.toVersion;

  return client.get<SopDiffResult>(`/sops/${encodeURIComponent(sopId)}/diff`, {
    params: query,
    ...(options?.signal ? { signal: options.signal } : {}),
    ...(options?.skipGlobalToast ? { skipGlobalToast: true } : {}),
  });
}

/** 对任意两份 SOP Markdown 文本执行只读差异与安全风险预览（不写库）。 */
export function previewSopDiff(
  payload: SopDiffPreviewPayload,
  options?: SopDiffRequestOptions,
): Promise<SopDiffResult> {
  return client.post<SopDiffResult>(
    '/sops/diff-preview',
    {
      baseMarkdown: payload.baseMarkdown,
      targetMarkdown: payload.targetMarkdown,
    },
    {
      ...(options?.signal ? { signal: options.signal } : {}),
      ...(options?.skipGlobalToast ? { skipGlobalToast: true } : {}),
    },
  );
}

export const sopDiffApi = {
  getRevisionDiff: fetchSopRevisionDiff,
  previewDiff: previewSopDiff,
};
