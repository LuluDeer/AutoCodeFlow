/**
 * 知识分块自动维护（W39-2 / r75 P0-2）。
 *
 * ## 为什么需要这个文件
 *
 * 分块表 `kb_doc_chunks` 的唯一写者原本是
 * `KbRetrievalService.rebuildChunks(user, docId)` —— 它先校验 owner/ADMIN 再写，
 * 且只被自己的 controller 调用（`POST /kb-docs/:id/chunks/rebuild` 一类手动动作）。
 * 于是文档写面全线漏维护：`KbDocService.create` 落库后没有分块 ⇒ 新文档在
 * `kb_search` 里永远搜不到；`update` / `restoreVersion` 改了正文但分块还是旧文本
 * ⇒ 检索引用与原文对不上；`archive` 后分块仍在 ⇒ 检索侧靠可见性联查兜住，
 * 但孤儿行会一直累积。
 *
 * ## 装配方向（为什么是 DataSource 而不是注入 KbRetrievalService）
 *
 * `kb-retrieval.module.ts` 刻意**不 imports** `KnowledgeBaseModule`（避免成环），
 * 反向直注则需要改 `knowledge-base.module.ts` 的 imports —— 那两个模块文件不属于
 * 本切片的文件所有权。所以这里只依赖 `DataSource` 与纯函数 `chunkDocument`：
 * 模块依赖方向零变化，DELETE/INSERT 与事务边界与 `rebuildChunks` 逐字同口径
 * （同一份实现，不复制）。
 *
 * ## 失败语义
 *
 * `trySync*` 一律 **fail-open**：分块写失败只 warn，绝不把异常抛回主写入 ——
 * 正文已经提交成功，此时因为派生索引失败而回滚等于「索引拖垮业务」。状态由
 * 调用方记进既有审计 detail（`chunkSync`），排查时按 docId 反查。
 */

import { randomUUID } from "node:crypto";

import type { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";

import {
  chunkDocument,
  type ChunkSpan,
} from "../kb-retrieval/kb-retrieval.util";

/** 单次同步的终态：装配层只看这个值，不解析异常。 */
export type ChunkSyncStatus =
  "synced" | "unchanged" | "cleared" | "skipped" | "failed";

/** 同步结果。`error` 只放错误消息，不含正文原文。 */
export interface ChunkSyncOutcome {
  docId: string;
  status: ChunkSyncStatus;
  chunkCount: number;
  error?: string;
}

/**
 * 单文档写入结果。
 *
 * `written=false` ⇒ 既有分块与原文逐字一致，没产生任何写。这不是优化洁癖：
 * 改标题 / 改标签 / ingest 重抓同内容都会走 `update`，若无条件重写分块，
 * 每次都会换一批 chunk id，引用卡片与审计里的 `p<ordinal>` 所指的行会被无谓替换。
 */
export interface ChunkWriteResult {
  chunkCount: number;
  written: boolean;
  pieces: ChunkSpan[];
}

type ChunkRow = { ordinal: number | string; text: string };

type Exec = (sql: string, params?: unknown[]) => Promise<unknown>;

const SELECT_SQL =
  `SELECT "ordinal", "text" FROM "kb_doc_chunks" ` +
  `WHERE "docId" = $1 ORDER BY "ordinal"`;
const DELETE_SQL = `DELETE FROM "kb_doc_chunks" WHERE "docId" = $1`;

/** 列顺序与 `kb-retrieval.service` 既有的 INSERT 逐字一致。 */
const INSERT_SQL =
  `INSERT INTO "kb_doc_chunks" ` +
  `("id", "docId", "ordinal", "text", "startOffset", "endOffset") ` +
  `VALUES ($1, $2, $3, $4, $5, $6)`;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 事务边界：与 `rebuildChunks` 同口径，含 standalone 单测/裁剪装配里
 * 替身没有 `transaction` 时的降级路径（退化为逐条自动提交）。
 */
async function inTransaction(
  dataSource: DataSource,
  run: (exec: Exec) => Promise<void>,
): Promise<void> {
  if (typeof dataSource.transaction === "function") {
    await dataSource.transaction(async (em) => {
      await run((sql, params) => em.query(sql, params));
    });
    return;
  }
  await run((sql, params) => dataSource.query(sql, params));
}

/** 既有分块是否与待写片段逐字一致（含 ordinal 顺序）。 */
function sameChunkSet(
  existing: unknown,
  pieces: ReadonlyArray<ChunkSpan>,
): boolean {
  if (!Array.isArray(existing) || existing.length !== pieces.length) {
    return false;
  }
  return pieces.every((piece, index) => {
    const row = existing[index] as ChunkRow | undefined;
    return (
      row !== undefined &&
      Number(row.ordinal) === piece.ordinal &&
      row.text === piece.text
    );
  });
}

/**
 * 重写单篇文档的分块（内容未变则不写）。**不做任何用户/可见性校验** ——
 * 调用方要么已过 controller 守卫（`rebuildChunks`），要么是本模块的写面
 * 在落库成功后自调。
 */
export async function writeDocChunks(
  dataSource: DataSource,
  docId: string,
  content: string,
): Promise<ChunkWriteResult> {
  const pieces = chunkDocument(content);
  const existing = await dataSource.query(SELECT_SQL, [docId]);
  if (sameChunkSet(existing, pieces)) {
    return { chunkCount: pieces.length, written: false, pieces };
  }

  await inTransaction(dataSource, async (exec) => {
    await exec(DELETE_SQL, [docId]);
    for (const piece of pieces) {
      await exec(INSERT_SQL, [
        randomUUID(),
        docId,
        piece.ordinal,
        piece.text,
        piece.startOffset,
        piece.endOffset,
      ]);
    }
  });
  return { chunkCount: pieces.length, written: true, pieces };
}

/** 清空单篇文档的分块（归档 / 删除时调用）。 */
export async function clearDocChunks(
  dataSource: DataSource,
  docId: string,
): Promise<void> {
  await inTransaction(dataSource, async (exec) => {
    await exec(DELETE_SQL, [docId]);
  });
}

/**
 * fail-open 重建：异常只 warn，返回 `status=failed`，**不向主写入抛**。
 */
export async function trySyncDocChunks(
  logger: Logger,
  dataSource: DataSource,
  docId: string,
  content: string,
): Promise<ChunkSyncOutcome> {
  try {
    const { chunkCount, written } = await writeDocChunks(
      dataSource,
      docId,
      content,
    );
    return { docId, status: written ? "synced" : "unchanged", chunkCount };
  } catch (err: unknown) {
    const message = errorMessage(err);
    logger.warn(
      `kb chunk autosync failed (fail-open): docId=${docId} err=${message}`,
    );
    return { docId, status: "failed", chunkCount: 0, error: message };
  }
}

/** fail-open 清空：同上，归档成功不因分块清空失败而回滚。 */
export async function tryClearDocChunks(
  logger: Logger,
  dataSource: DataSource,
  docId: string,
): Promise<ChunkSyncOutcome> {
  try {
    await clearDocChunks(dataSource, docId);
    return { docId, status: "cleared", chunkCount: 0 };
  } catch (err: unknown) {
    const message = errorMessage(err);
    logger.warn(
      `kb chunk clear failed (fail-open): docId=${docId} err=${message}`,
    );
    return { docId, status: "failed", chunkCount: 0, error: message };
  }
}
