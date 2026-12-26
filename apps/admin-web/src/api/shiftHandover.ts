/**
 * 企业运维「一键值班交接单」API 客户端（INNOV-6，对接并发 `INNOV-5`）。
 *
 * 后端路由：`POST /api/shift-handover/generate`（`client` 的 baseURL 已含 `/api`，
 * 响应拦截器已自动解包统一信封，此处仅传相对路径）。
 *
 * 契约类型声明位于 `components/handover/ShiftHandoverDrawer.tsx` 并在此处以
 * `export type` 形式重导出，严格遵循 `check-web-type-drift` 守卫（不在 `src/api/*.ts`
 * 顶格手写 `interface` / `type` 声明）。
 */
import { client } from './client';
import type {
  ShiftHandoverGenerateRequest,
  ShiftHandoverPacket,
} from '../components/handover/ShiftHandoverDrawer';

export const SHIFT_HANDOVER_WINDOW_PRESETS = [8, 12, 24] as const;
export const SHIFT_HANDOVER_DEFAULT_WINDOW_HOURS = 12;
export const SHIFT_HANDOVER_LANGS = ['zh', 'en'] as const;
/** 与后端 `SHIFT_HANDOVER_MAX_NOTE_LENGTH`（2000）保持一致。 */
export const SHIFT_HANDOVER_NOTE_MAX_LENGTH = 2000;

export type {
  ShiftHandoverActiveSession,
  ShiftHandoverChecklistItem,
  ShiftHandoverCompletedSummary,
  ShiftHandoverDossier,
  ShiftHandoverDrawerProps,
  ShiftHandoverGeneratedBy,
  ShiftHandoverGeneratedByUser,
  ShiftHandoverGenerateRequest,
  ShiftHandoverKillSwitchDetail,
  ShiftHandoverKillSwitchSummary,
  ShiftHandoverLang,
  ShiftHandoverPacket,
  ShiftHandoverPendingApproval,
  ShiftHandoverRecentTrigger,
  ShiftHandoverSeverity,
  ShiftHandoverUnresolvedFailure,
  ShiftHandoverWindowHours,
} from '../components/handover/ShiftHandoverDrawer';

/** 生成当前班次的一键值班交接单快照与防篡改 Markdown 档案。 */
export function generateShiftHandover(
  payload: ShiftHandoverGenerateRequest = {},
  signal?: AbortSignal,
): Promise<ShiftHandoverPacket> {
  const trimmedNote =
    typeof payload.outgoingNote === 'string' ? payload.outgoingNote.trim() : '';
  const body: ShiftHandoverGenerateRequest = {
    ...(typeof payload.windowHours === 'number' ? { windowHours: payload.windowHours } : {}),
    ...(trimmedNote ? { outgoingNote: trimmedNote } : {}),
    ...(payload.lang ? { lang: payload.lang } : {}),
    ...(typeof payload.includeCompletedSummary === 'boolean'
      ? { includeCompletedSummary: payload.includeCompletedSummary }
      : {}),
  };

  return client.post<ShiftHandoverPacket>(
    '/shift-handover/generate',
    body,
    signal ? { signal } : undefined,
  );
}

export const shiftHandoverApi = {
  generate: generateShiftHandover,
};
