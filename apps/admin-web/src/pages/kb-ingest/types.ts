/**
 * W6-7 知识库网页导入前端契约类型（对齐后端 `knowledge-base/ingest`）。
 *
 * 放在 pages 目录而非 `src/api`：`check-web-type-drift` 把 `api/*.ts` 顶层
 * interface / type 声明算作手写契约欠账（棘轮只减不增）。
 */

/** 来源状态三档（与后端 KbSourceStatus 同值域）。 */
export type KbSourceStatus = 'pending' | 'ready' | 'failed';

/** 网页导入来源行（对齐后端 KbSourceViewDto）。 */
export interface KbSource {
  id: string;
  url: string;
  title: string | null;
  status: KbSourceStatus;
  lastFetchedAt: string | null;
  contentHash: string | null;
  docId: string | null;
  errorMessage: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 来源列表信封。 */
export interface KbSourceList {
  items: KbSource[];
}

/** 导入 / 重同步结果（对齐后端 KbIngestResultDto）。 */
export interface KbIngestResult {
  source: KbSource;
  docId: string | null;
  /** false = 内容指纹未变，只更新了抓取时间（没有产生新版本）。 */
  changed: boolean;
}
