import { client } from '../../api/client';

export type ExecutorOplogErrorCode =
  | 'OFFLINE'
  | 'PULL_ONLY'
  | 'UNREACHABLE'
  | 'UNAUTHORIZED'
  | 'INVALID_RESPONSE';

export interface ExecutorOplogResponse {
  ok: boolean;
  lines: string[];
  totalBuffered: number;
  logRetentionDays: number | null;
  oldestLogAt: string | null;
  collectedAt: string;
  cached: boolean;
  errorCode?: ExecutorOplogErrorCode;
  errorMessage?: string;
}

export interface ExecutorRetentionMeta {
  logRetentionDays?: number | null;
  oldestLogAt?: string | null;
}

export function fetchExecutorOplog(
  executorId: string,
  options: { tail: number; refresh?: boolean; signal?: AbortSignal },
): Promise<ExecutorOplogResponse> {
  const params: Record<string, string | number> = { tail: options.tail };
  if (options.refresh) {
    params.refresh = '1';
  }
  return client.get<ExecutorOplogResponse>(
    `/executors/${encodeURIComponent(executorId)}/oplog`,
    { params, signal: options.signal },
  );
}
