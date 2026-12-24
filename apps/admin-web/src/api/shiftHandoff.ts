/**
 * W6-2 班次交接 API 客户端（后端 `shift-handoff.controller.ts`，全局前缀 /api）。
 *
 * 契约类型定义在 `pages/shift-handoff/types`：`check-web-type-drift` 把
 * `src/api/*.ts` 的顶层 interface / type 声明算作手写契约欠账，视图模型放在页面
 * 目录与 meeting-notes / prompt-library 同口径。
 *
 * baseURL 由 `client.ts` 的 axios 实例统一注入（`/api`），这里路径不再带前缀。
 */
import { client } from './client';
import type {
  CreateShiftHandoffRequest,
  ListShiftHandoffsParams,
  ShiftHandoffContext,
  ShiftHandoffCurrentResponse,
  ShiftHandoffListResponse,
  ShiftHandoffView,
  UpdateShiftHandoffRequest,
} from '../pages/shift-handoff/types';

export const shiftHandoffsApi = {
  list(params: ListShiftHandoffsParams = {}): Promise<ShiftHandoffListResponse> {
    return client.get<ShiftHandoffListResponse>('/shift-handoffs', { params });
  },

  current(params: { teamKey?: string } = {}): Promise<ShiftHandoffCurrentResponse> {
    return client.get<ShiftHandoffCurrentResponse>('/shift-handoffs/current', { params });
  },

  get(id: string): Promise<ShiftHandoffView> {
    return client.get<ShiftHandoffView>(`/shift-handoffs/${id}`);
  },

  /** 预览自动采集快照（不落库）。 */
  preview(): Promise<ShiftHandoffContext> {
    return client.get<ShiftHandoffContext>('/shift-handoffs/preview');
  },

  create(payload: CreateShiftHandoffRequest): Promise<ShiftHandoffView> {
    return client.post<ShiftHandoffView>('/shift-handoffs', payload);
  },

  update(id: string, payload: UpdateShiftHandoffRequest): Promise<ShiftHandoffView> {
    return client.patch<ShiftHandoffView>(`/shift-handoffs/${id}`, payload);
  },

  publish(id: string): Promise<ShiftHandoffView> {
    return client.post<ShiftHandoffView>(`/shift-handoffs/${id}/publish`);
  },

  ack(id: string): Promise<ShiftHandoffView> {
    return client.post<ShiftHandoffView>(`/shift-handoffs/${id}/ack`);
  },
};
