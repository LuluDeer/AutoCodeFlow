/**
 * R16 · 工作台 Composer 附件逐项状态纯函数（Wave 60 交互切片 4）。
 *
 * 三态：uploading（读取/上传中）/ done（就绪）/ error（失败，可就地重试）。
 * 旧夹具缺省 uploadState 时按 done 处理，保持向后兼容。
 */

export type AttachmentUploadState = 'uploading' | 'done' | 'error';

export interface AttachmentStatusFields {
  /** 读取/上传状态；缺省 done。 */
  uploadState?: AttachmentUploadState;
  /** 失败原因（仅 error 态有意义，面向用户的可读短句）。 */
  uploadError?: string | null;
}

export function attachmentUploadState(item: AttachmentStatusFields): AttachmentUploadState {
  return item.uploadState ?? 'done';
}

export function isAttachmentRetryable(item: AttachmentStatusFields): boolean {
  return attachmentUploadState(item) === 'error';
}

export function markAttachmentRetry<T extends AttachmentStatusFields>(list: readonly T[], id: string): T[] {
  return list.map((item) =>
    (item as { id?: string }).id === id ? { ...item, uploadState: 'uploading', uploadError: null } : item,
  );
}

export function markAttachmentDone<T extends AttachmentStatusFields>(
  list: readonly T[],
  id: string,
  patch: Partial<T>,
): T[] {
  return list.map((item) =>
    (item as { id?: string }).id === id ? { ...item, ...patch, uploadState: 'done', uploadError: null } : item,
  );
}

export function markAttachmentError<T extends AttachmentStatusFields>(
  list: readonly T[],
  id: string,
  error: string,
): T[] {
  return list.map((item) =>
    (item as { id?: string }).id === id ? { ...item, uploadState: 'error', uploadError: error } : item,
  );
}

let attachmentSequence = 0;

export function createAttachmentId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `att-${crypto.randomUUID()}`;
    }
  } catch {
    /* fallback */
  }
  attachmentSequence += 1;
  return `att-${Date.now()}-${attachmentSequence}`;
}
